import { imageSrcset, type MediaMap } from "./media";

/** Transform in an inert template BEFORE mounting: parsing must not start video requests. */
export function prepareDetailMedia(html: string, media: MediaMap = {}): string {
  if (!html) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll<HTMLImageElement>("img").forEach((img, index) => {
    const original = img.getAttribute("src") || "";
    const asset = media[original];
    img.dataset.original = original;
    img.loading = index === 0 ? "eager" : "lazy";
    img.decoding = "async";
    img.setAttribute("fetchpriority", index === 0 ? "high" : "auto");
    if (asset?.width && asset.height) {
      img.width = asset.width;
      img.height = asset.height;
    }
    const srcset = imageSrcset(asset);
    if (srcset && !img.closest("picture")) {
      const picture = document.createElement("picture");
      const source = document.createElement("source");
      source.type = "image/webp";
      source.srcset = srcset;
      source.sizes = "(min-width: 1280px) 680px, (min-width: 1024px) 620px, calc(100vw - 58px)";
      img.removeAttribute("srcset");
      img.replaceWith(picture);
      picture.append(source, img);
    }
  });
  template.content.querySelectorAll<HTMLVideoElement>("video").forEach((video) => {
    const original = video.getAttribute("src") || video.querySelector("source")?.getAttribute("src") || "";
    const asset = media[original];
    for (const element of [video, ...video.querySelectorAll("source")]) {
      const src = element.getAttribute("src");
      if (src) element.setAttribute("data-src", src);
      element.removeAttribute("src");
    }
    video.removeAttribute("autoplay");
    video.controls = false;
    video.setAttribute("playsinline", "");
    if (asset?.poster) video.poster = asset.poster;
    video.preload = video.getAttribute("poster") ? "metadata" : "auto";
    // The editor supplies inline sizing. The preview frame owns the mobile layout.
    for (const property of ["width", "height", "max-width", "max-height", "aspect-ratio"]) {
      video.style.removeProperty(property);
    }

    const frame = document.createElement("div");
    frame.className = "detail-video__frame";
    if (asset?.width && asset.height) {
      video.width = asset.width;
      video.height = asset.height;
    }
    if (video.width && video.height) frame.style.setProperty("--video-ratio", `${video.width} / ${video.height}`);

    const wrapper = document.createElement("div");
    wrapper.className = "detail-video";
    if (video.parentElement?.matches("figure")) video.parentElement.classList.add("detail-video-figure");
    video.replaceWith(wrapper);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "detail-video__play";
    button.setAttribute("aria-label", "播放视频");
    frame.append(video, button);
    wrapper.append(frame);

    const toolbar = document.createElement("div");
    toolbar.className = "detail-video__toolbar";
    const status = document.createElement("span");
    status.className = "detail-video__status";
    status.setAttribute("role", "status");
    toolbar.append(status);
    if (asset?.videos?.length) {
      const select = document.createElement("select");
      select.className = "detail-video__quality";
      select.setAttribute("aria-label", "视频清晰度");
      asset.videos.forEach((variant, index) => {
        const option = document.createElement("option");
        option.value = variant.url;
        option.textContent = index === 0 ? "流畅" : "高清";
        select.append(option);
      });
      // A single derivative needs no selector, but still supplies the initial playback URL.
      select.hidden = asset.videos.length < 2;
      toolbar.append(select);
    }
    wrapper.append(toolbar);
  });
  return template.innerHTML;
}

/** One lifecycle owner per rich-text root; teardown aborts downloads on navigation. */
export function attachDetailMedia(root: HTMLElement): () => void {
  const cleanups: (() => void)[] = [];
  const pendingPreloads = new Map<Element, () => void>();
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      pendingPreloads.get(entry.target)?.();
    }
  }, { rootMargin: "320px 0px" });

  root.querySelectorAll<HTMLElement>(".detail-video").forEach((wrapper, index) => {
    const video = wrapper.querySelector("video")!;
    const sources = [...video.querySelectorAll<HTMLSourceElement>("source[data-src]")];
    const button = wrapper.querySelector<HTMLButtonElement>(".detail-video__play")!;
    const select = wrapper.querySelector<HTMLSelectElement>("select");
    const status = wrapper.querySelector<HTMLElement>("[role=status]")!;
    let disposed = false;
    let loaded = false;
    let wantsPlayback = false;
    let failed = false;
    let original = false;
    let generation = 0;
    let seekTo = 0;
    const sourceErrors = new Set<HTMLSourceElement>();
    let startTimer: ReturnType<typeof setTimeout> | undefined;

    const fail = () => {
      if (disposed) return;
      failed = true;
      wantsPlayback = false;
      clearTimeout(startTimer);
      video.pause();
      const hadFocus = document.activeElement === video;
      video.controls = false;
      button.hidden = false;
      button.removeAttribute("aria-disabled");
      button.setAttribute("aria-label", "重试播放");
      if (hadFocus) button.focus({ preventScroll: true });
      status.textContent = "视频加载失败";
    };
    const play = () => {
      wantsPlayback = true;
      const attempt = ++generation;
      clearTimeout(startTimer);
      startTimer = setTimeout(fail, 20_000);
      status.textContent = "正在加载";
      button.setAttribute("aria-disabled", "true");
      void video.play().catch((error: unknown) => {
        if (disposed || attempt !== generation) return;
        // A native pause (including exclusive playback of another video) cancels play().
        if (error instanceof DOMException && error.name === "AbortError" && video.paused) {
          pause();
          return;
        }
        if (error instanceof DOMException && error.name === "NotSupportedError") recover();
        else fail();
      });
    };
    const load = () => {
      observer?.unobserve(wrapper);
      pendingPreloads.delete(wrapper);
      loaded = true;
      generation++;
      clearTimeout(startTimer);
      sourceErrors.clear();
      video.removeAttribute("src");
      sources.forEach((source) => source.removeAttribute("src"));
      if (select?.value && !original) video.src = select.value;
      else {
        if (video.dataset.src) video.src = video.dataset.src;
        sources.forEach((source) => {
          source.src = source.dataset.src!;
        });
      }
      video.load();
    };
    const start = () => {
      if (wantsPlayback) return;
      if (!loaded || failed) load();
      failed = false;
      play();
    };
    const changeQuality = () => {
      const resume = wantsPlayback;
      seekTo = video.currentTime || seekTo;
      original = false;
      failed = false;
      button.setAttribute("aria-label", "播放视频");
      status.textContent = "";
      load();
      if (resume) play();
    };
    const metadata = () => {
      if (seekTo > 0 && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(seekTo, Math.max(0, video.duration - 0.1));
      }
      seekTo = 0;
    };
    const playing = () => {
      failed = false;
      clearTimeout(startTimer);
      video.controls = true;
      if (document.activeElement === button) video.focus({ preventScroll: true });
      button.hidden = true;
      button.removeAttribute("aria-disabled");
      status.textContent = "";
    };
    const waiting = () => { if (wantsPlayback) status.textContent = "缓冲中"; };
    const onPlay = () => { wantsPlayback = true; };
    const pause = () => {
      if (!video.paused || video.error || failed) return;
      wantsPlayback = false;
      clearTimeout(startTimer);
      status.textContent = "";
      button.removeAttribute("aria-disabled");
    };
    const recover = () => {
      if (select?.value && !original) {
        const resume = wantsPlayback;
        original = true;
        seekTo = video.currentTime || seekTo;
        load();
        if (resume) play();
      } else fail();
    };
    const error = (event: Event) => {
      if (!loaded || disposed) return;
      if (event.target instanceof HTMLSourceElement) {
        if (video.getAttribute("src")) return;
        sourceErrors.add(event.target);
        // Source errors do not bubble. Wait for every alternative before exposing retry.
        if (sources.some((source) => !sourceErrors.has(source))) return;
      }
      recover();
    };
    button.addEventListener("click", start);
    select?.addEventListener("change", changeQuality);
    video.addEventListener("loadedmetadata", metadata);
    video.addEventListener("play", onPlay);
    video.addEventListener("playing", playing);
    video.addEventListener("waiting", waiting);
    video.addEventListener("pause", pause);
    video.addEventListener("ended", pause);
    video.addEventListener("error", error, true);

    // Start the first preview immediately without downloading every off-screen video.
    if (index === 0 || !observer) load();
    else {
      pendingPreloads.set(wrapper, load);
      observer.observe(wrapper);
    }
    cleanups.push(() => {
      disposed = true;
      clearTimeout(startTimer);
      generation++;
      button.removeEventListener("click", start);
      select?.removeEventListener("change", changeQuality);
      video.removeEventListener("loadedmetadata", metadata);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", playing);
      video.removeEventListener("waiting", waiting);
      video.removeEventListener("pause", pause);
      video.removeEventListener("ended", pause);
      video.removeEventListener("error", error, true);
      video.pause();
      video.removeAttribute("src");
      sources.forEach((source) => source.removeAttribute("src"));
      video.load();
    });
  });

  const retries = new Map<HTMLImageElement, HTMLButtonElement>();
  const onImageError = (event: Event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    const picture = img.closest("picture");
    if (picture?.querySelector("source") || img.hasAttribute("srcset")) {
      picture?.querySelectorAll("source").forEach((source) => source.remove());
      img.removeAttribute("srcset");
      img.src = img.dataset.original || img.src;
      return;
    }
    if (retries.has(img)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "detail-image__retry";
    button.textContent = "重新加载图片";
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      button.remove();
      retries.delete(img);
      const src = img.dataset.original || img.src;
      img.removeAttribute("src");
      img.src = src;
    };
    (picture || img).after(button);
    retries.set(img, button);
  };
  root.addEventListener("error", onImageError, true);
  // Cached failures may occur before this root's mounted hook.
  root.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
    if (img.complete && !img.naturalWidth && img.getAttribute("src")) {
      img.dispatchEvent(new Event("error"));
    }
  });
  return () => {
    observer?.disconnect();
    pendingPreloads.clear();
    root.removeEventListener("error", onImageError, true);
    retries.forEach((button) => { button.onclick = null; button.remove(); });
    cleanups.forEach((cleanup) => cleanup());
  };
}
