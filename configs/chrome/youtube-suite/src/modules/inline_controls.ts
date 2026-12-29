((globalScope: typeof globalThis) => {
  const ATTR_PLAYER = "ytInlineControls";
  const ATTR_HOST = "ytInlineControlsHost";
  const ATTR_THEATER = "ytInlineControlsTheater";
  const ATTR_VISIBLE = "ytInlineControlsVisible";
  const ATTR_HIDE_SCRUBBER = "ytInlineControlsHideScrubber";

  const VAR_BAR_HEIGHT = "--yt-ic-bar-height";
  const VAR_TOOLTIP_OFFSET = "--yt-ic-tooltip-offset";
  const BAR_TOP_GAP = 2;

  interface RawStop extends RgbaColor {
    pos: number | null;
  }

  interface PlayerAndHost {
    moviePlayer: HTMLElement;
    video: HTMLVideoElement | null;
    host: HTMLElement;
    isTheater: boolean;
  }

  interface BarGeometry {
    visible: boolean;
    barHeight: number;
    tooltipOffset: number;
  }

  interface ChapterPlayItem {
    playEl: HTMLElement;
    start: number;
    span: number;
    playScale: number;
    playedEnd: number;
  }

  function clamp01(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
  }

  function splitTopLevelCommas(str: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        parts.push(str.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = str.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  }

  function parseColorToken(token: string): RgbaColor | null {
    const rgbMatch = token.match(
      /rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)/i
    );
    if (rgbMatch) {
      return {
        r: Math.max(0, Math.min(255, Number(rgbMatch[1]))),
        g: Math.max(0, Math.min(255, Number(rgbMatch[2]))),
        b: Math.max(0, Math.min(255, Number(rgbMatch[3]))),
        a: rgbMatch[4] !== undefined ? clamp01(Number(rgbMatch[4])) : 1,
      };
    }

    const modernRgbMatch = token.match(
      /rgba?\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+%?))?\s*\)/i
    );
    if (modernRgbMatch) {
      let a = 1;
      if (modernRgbMatch[4] !== undefined) {
        a = modernRgbMatch[4].endsWith("%")
          ? clamp01(parseFloat(modernRgbMatch[4]) / 100)
          : clamp01(Number(modernRgbMatch[4]));
      }
      return {
        r: Math.max(0, Math.min(255, Number(modernRgbMatch[1]))),
        g: Math.max(0, Math.min(255, Number(modernRgbMatch[2]))),
        b: Math.max(0, Math.min(255, Number(modernRgbMatch[3]))),
        a,
      };
    }

    const hexMatch = token.match(/#([0-9a-f]{3,8})\b/i);
    if (hexMatch) {
      const hex = hexMatch[1];
      if (hex.length === 3) {
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: 1,
        };
      }
      if (hex.length === 6 || hex.length === 8) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
      }
    }

    return null;
  }

  function parseLinearGradient(cssValue: string): ParsedLinearGradient | null {
    if (typeof cssValue !== "string") return null;
    const idx = cssValue.indexOf("linear-gradient(");
    if (idx === -1) return null;

    let depth = 0;
    const bodyStart = idx + "linear-gradient(".length;
    let bodyEnd = -1;
    for (let i = bodyStart; i < cssValue.length; i += 1) {
      const ch = cssValue[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        if (depth === 0) {
          bodyEnd = i;
          break;
        }
        depth -= 1;
      }
    }
    if (bodyEnd === -1) return null;

    const args = splitTopLevelCommas(cssValue.slice(bodyStart, bodyEnd));
    if (args.length < 2) return null;

    let direction = "to right";
    let startIdx = 0;
    const first = args[0].trim();
    if (/^(to\s+[a-z\s]+|-?[0-9.]+(deg|rad|grad|turn))$/i.test(first)) {
      direction = first;
      startIdx = 1;
    }

    const rawStops: RawStop[] = [];
    for (let i = startIdx; i < args.length; i += 1) {
      const part = args[i].trim();
      const color = parseColorToken(part);
      if (!color) return null;
      const pctMatches = part.match(/(-?[0-9.]+)%/g);
      if (pctMatches && pctMatches.length > 0) {
        for (const pct of pctMatches) {
          rawStops.push({ ...color, pos: clamp01(parseFloat(pct) / 100) });
        }
      } else {
        rawStops.push({ ...color, pos: null });
      }
    }

    if (rawStops.length < 2) return null;

    if (rawStops[0].pos === null) rawStops[0].pos = 0;
    if (rawStops[rawStops.length - 1].pos === null) rawStops[rawStops.length - 1].pos = 1;

    let i = 0;
    while (i < rawStops.length) {
      if (rawStops[i].pos !== null) {
        i += 1;
        continue;
      }
      const prevIdx = i - 1;
      let nextIdx = i + 1;
      while (nextIdx < rawStops.length && rawStops[nextIdx].pos === null) {
        nextIdx += 1;
      }
      const prevPos = rawStops[prevIdx].pos!;
      const nextPos = rawStops[nextIdx].pos!;
      const span = nextPos - prevPos;
      const count = nextIdx - prevIdx;
      for (let k = prevIdx + 1; k < nextIdx; k += 1) {
        rawStops[k].pos = prevPos + (span * (k - prevIdx)) / count;
      }
      i = nextIdx;
    }

    const stops: GradientStop[] = rawStops.map((s) => ({
      r: s.r,
      g: s.g,
      b: s.b,
      a: s.a,
      pos: s.pos ?? 0,
    }));

    for (let k = 1; k < stops.length; k += 1) {
      if (stops[k].pos < stops[k - 1].pos) {
        stops[k].pos = stops[k - 1].pos;
      }
    }

    return { direction, stops };
  }

  function interpolateGradientColor(stops: readonly GradientStop[], t: number): RgbaColor {
    const pos = clamp01(t);
    if (pos <= stops[0].pos) return stops[0];
    const last = stops[stops.length - 1];
    if (pos >= last.pos) return last;

    for (let i = 0; i < stops.length - 1; i += 1) {
      const s0 = stops[i];
      const s1 = stops[i + 1];
      if (pos >= s0.pos && pos <= s1.pos) {
        const span = s1.pos - s0.pos;
        const frac = span <= 1e-6 ? 0 : (pos - s0.pos) / span;
        return {
          r: s0.r + (s1.r - s0.r) * frac,
          g: s0.g + (s1.g - s0.g) * frac,
          b: s0.b + (s1.b - s0.b) * frac,
          a: s0.a + (s1.a - s0.a) * frac,
        };
      }
    }
    return last;
  }

  function formatColor(c: RgbaColor): string {
    const r = Math.round(c.r);
    const g = Math.round(c.g);
    const b = Math.round(c.b);
    if (c.a >= 0.999) {
      return `rgb(${r}, ${g}, ${b})`;
    }
    return `rgba(${r}, ${g}, ${b}, ${Number(c.a.toFixed(3))})`;
  }

  function formatPct(value: number): string {
    const pct = clamp01(value) * 100;
    return `${Number(pct.toFixed(2))}%`;
  }

  function sliceLinearGradient(
    parsed: ParsedLinearGradient | null,
    start: number,
    end: number
  ): string | null {
    if (!parsed || !Array.isArray(parsed.stops) || parsed.stops.length < 2) {
      return null;
    }
    const a = clamp01(start);
    const b = clamp01(end);
    const startColor = interpolateGradientColor(parsed.stops, a);

    if (b <= a + 1e-6) {
      const c = formatColor(startColor);
      return `linear-gradient(${parsed.direction}, ${c} 0%, ${c} 100%)`;
    }

    const endColor = interpolateGradientColor(parsed.stops, b);
    const span = b - a;
    const outStops = [`${formatColor(startColor)} 0%`];

    for (const stop of parsed.stops) {
      if (stop.pos > a + 1e-5 && stop.pos < b - 1e-5) {
        const localPos = (stop.pos - a) / span;
        outStops.push(`${formatColor(stop)} ${formatPct(localPos)}`);
      }
    }

    outStops.push(`${formatColor(endColor)} 100%`);
    return `linear-gradient(${parsed.direction}, ${outStops.join(", ")})`;
  }

  function parseScaleX(transformStr: string | null | undefined): number {
    if (!transformStr || transformStr === "none") return NaN;
    const scaleMatch = transformStr.match(/scaleX\(\s*([0-9.eE+-]+)\s*\)/);
    if (scaleMatch) {
      const val = Number(scaleMatch[1]);
      return Number.isFinite(val) ? clamp01(val) : NaN;
    }
    const matrixMatch = transformStr.match(/matrix\(\s*([0-9.eE+-]+)\s*,/);
    if (matrixMatch) {
      const val = Number(matrixMatch[1]);
      return Number.isFinite(val) ? clamp01(val) : NaN;
    }
    return NaN;
  }

  const pureExports: InlineControlsPureApi = {
    parseLinearGradient,
    interpolateGradientColor,
    sliceLinearGradient,
    parseScaleX,
  };

  globalScope.__ytSuiteInlineControlsApi = pureExports;

  if (typeof document === "undefined" || !globalScope.YTSuiteConfig) {
    return;
  }

  const { mergeSubConfig } = globalScope.YTSuiteConfig;

  let config: InlineControlsConfig = mergeSubConfig("inlineControls", null);
  let activePlayer: HTMLElement | null = null;
  let activeHost: HTMLElement | null = null;
  let currentVideo: HTMLVideoElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let playerClassObserver: MutationObserver | null = null;
  let rafId = 0;
  let syncScheduled = false;
  let isHoveringProgress = false;
  let boundProgressEl: HTMLElement | null = null;
  let cachedGradientPlayer: HTMLElement | null = null;
  let cachedParsedGradient: ParsedLinearGradient | null = null;
  let gradientSampled = false;

  function isSupportedHost(): boolean {
    const host = location.hostname;
    return host === "www.youtube.com" || host === "m.youtube.com";
  }

  function isWatchPage(): boolean {
    const path = location.pathname;
    return path.startsWith("/watch") || path.startsWith("/live");
  }

  function isFullscreen(moviePlayer: HTMLElement | null): boolean {
    return (
      Boolean(document.fullscreenElement) ||
      Boolean(moviePlayer && moviePlayer.classList.contains("ytp-fullscreen"))
    );
  }

  function findPlayerAndHost(): PlayerAndHost | null {
    if (!config.enabled || !isSupportedHost() || !isWatchPage()) return null;

    const moviePlayer = document.querySelector<HTMLElement>("#movie_player");
    if (
      !moviePlayer ||
      isFullscreen(moviePlayer) ||
      moviePlayer.closest("ytd-miniplayer") ||
      moviePlayer.classList.contains("ytp-player-minimized")
    ) {
      return null;
    }

    const fullBleed = moviePlayer.closest<HTMLElement>("#full-bleed-container");
    if (fullBleed) {
      if (!config.enableTheaterView) return null;
      const video =
        moviePlayer.querySelector<HTMLVideoElement>("video.html5-main-video") ||
        moviePlayer.querySelector<HTMLVideoElement>("video");
      return { moviePlayer, video, host: fullBleed, isTheater: true };
    }

    if (!config.enableDefaultView) return null;
    const host = moviePlayer.closest<HTMLElement>("#player");
    if (!host) return null;

    const video =
      moviePlayer.querySelector<HTMLVideoElement>("video.html5-main-video") ||
      moviePlayer.querySelector<HTMLVideoElement>("video");
    return { moviePlayer, video, host, isTheater: false };
  }

  function clearGradientOverrides(root: Element | null): void {
    if (!root) return;
    const els = root.querySelectorAll<HTMLElement>('.ytp-play-progress[data-yt-ic-grad="1"]');
    for (const el of els) {
      el.style.removeProperty("background-image");
      delete el.dataset.ytIcGrad;
    }
  }

  function resetGradientCache(): void {
    cachedGradientPlayer = null;
    cachedParsedGradient = null;
    gradientSampled = false;
  }

  function getNativeProgressGradient(
    moviePlayer: HTMLElement,
    sampleEl: HTMLElement | null
  ): ParsedLinearGradient | null {
    if (cachedGradientPlayer === moviePlayer && gradientSampled) {
      return cachedParsedGradient;
    }
    if (!sampleEl) return null;

    const hadOverride = sampleEl.dataset.ytIcGrad === "1";
    const prevValue = hadOverride ? sampleEl.style.getPropertyValue("background-image") : "";
    if (hadOverride) {
      sampleEl.style.removeProperty("background-image");
    }

    const bgImg = getComputedStyle(sampleEl).backgroundImage;

    if (hadOverride && prevValue) {
      sampleEl.style.setProperty("background-image", prevValue, "important");
    }

    cachedGradientPlayer = moviePlayer;
    cachedParsedGradient = parseLinearGradient(bgImg);
    gradientSampled = true;
    return cachedParsedGradient;
  }

  function syncTimelineGradient(
    moviePlayer: HTMLElement | null,
    overridePlayedRatio: number | null
  ): void {
    if (!moviePlayer) return;

    if (
      !config.continuousGradient ||
      moviePlayer.classList.contains("ad-showing") ||
      moviePlayer.classList.contains("ad-interrupting")
    ) {
      clearGradientOverrides(moviePlayer);
      return;
    }

    const progressBar = moviePlayer.querySelector<HTMLElement>(".ytp-progress-bar");
    if (!progressBar) return;

    const containers = progressBar.querySelectorAll<HTMLElement>(".ytp-chapters-container");
    for (const container of containers) {
      const chapters = container.querySelectorAll<HTMLElement>(".ytp-chapter-hover-container");
      if (chapters.length <= 1) {
        clearGradientOverrides(container);
        continue;
      }

      const cw = container.offsetWidth;
      if (cw <= 0) continue;

      const items: ChapterPlayItem[] = [];
      let inferredPlayedRatio = 0;

      for (const ch of chapters) {
        const w = ch.offsetWidth;
        if (w <= 0) continue;
        const playEl = ch.querySelector<HTMLElement>(".ytp-play-progress");
        if (!playEl) continue;

        const start = ch.offsetLeft / cw;
        const end = (ch.offsetLeft + w) / cw;
        const span = end - start;
        if (span <= 0) continue;

        let playScale: number;
        if (overridePlayedRatio !== null) {
          playScale = clamp01((overridePlayedRatio - start) / span);
        } else {
          playScale = parseScaleX(playEl.style.transform);
          if (!Number.isFinite(playScale)) {
            playScale = parseScaleX(getComputedStyle(playEl).transform);
          }
          if (!Number.isFinite(playScale)) {
            playScale = 0;
          }
        }

        const playedEnd = start + playScale * span;
        if (playScale > 0 && playedEnd > inferredPlayedRatio) {
          inferredPlayedRatio = playedEnd;
        }

        items.push({ playEl, start, span, playScale, playedEnd });
      }

      if (items.length <= 1) {
        clearGradientOverrides(container);
        continue;
      }

      const parsedGradient = getNativeProgressGradient(moviePlayer, items[0].playEl);
      if (!parsedGradient) {
        clearGradientOverrides(container);
        continue;
      }

      const effectivePlayed =
        overridePlayedRatio !== null ? clamp01(overridePlayedRatio) : clamp01(inferredPlayedRatio);

      for (const item of items) {
        if (effectivePlayed <= 1e-6 || item.playScale <= 1e-6) {
          if (item.playEl.dataset.ytIcGrad === "1") {
            item.playEl.style.removeProperty("background-image");
            delete item.playEl.dataset.ytIcGrad;
          }
          continue;
        }

        const gradStart = clamp01(item.start / effectivePlayed);
        const gradEnd = clamp01(item.playedEnd / effectivePlayed);
        const sliced = sliceLinearGradient(parsedGradient, gradStart, gradEnd);
        if (!sliced) continue;

        if (
          item.playEl.dataset.ytIcGrad !== "1" ||
          item.playEl.style.getPropertyValue("background-image") !== sliced
        ) {
          item.playEl.style.setProperty("background-image", sliced, "important");
          item.playEl.dataset.ytIcGrad = "1";
        }
      }
    }
  }

  function clearHost(host: HTMLElement | null): void {
    if (!host) return;
    delete host.dataset[ATTR_HOST];
    delete host.dataset[ATTR_THEATER];
    delete host.dataset[ATTR_VISIBLE];
    host.style.removeProperty(VAR_BAR_HEIGHT);
  }

  function clearPlayer(player: HTMLElement | null): void {
    if (!player) return;
    clearGradientOverrides(player);
    delete player.dataset[ATTR_PLAYER];
    delete player.dataset[ATTR_THEATER];
    delete player.dataset[ATTR_VISIBLE];
    delete player.dataset[ATTR_HIDE_SCRUBBER];
    player.style.removeProperty(VAR_BAR_HEIGHT);
    player.style.removeProperty(VAR_TOOLTIP_OFFSET);
  }

  function onProgressEnter(): void {
    isHoveringProgress = true;
  }

  function onProgressLeave(): void {
    isHoveringProgress = false;
  }

  function onProgressPointer(): void {
    if (activePlayer) {
      syncTimelineGradient(activePlayer, null);
    }
  }

  function unbindProgressHover(): void {
    if (!boundProgressEl) return;
    boundProgressEl.removeEventListener("mouseenter", onProgressEnter);
    boundProgressEl.removeEventListener("mouseleave", onProgressLeave);
    boundProgressEl.removeEventListener("pointerdown", onProgressPointer);
    boundProgressEl.removeEventListener("pointermove", onProgressPointer);
    boundProgressEl.removeEventListener("pointerup", onProgressPointer);
    boundProgressEl = null;
    isHoveringProgress = false;
  }

  function bindProgressHover(moviePlayer: HTMLElement | null): void {
    const el = moviePlayer
      ? moviePlayer.querySelector<HTMLElement>(".ytp-progress-bar-container")
      : null;
    if (el === boundProgressEl) return;
    unbindProgressHover();
    if (!el) return;
    boundProgressEl = el;
    el.addEventListener("mouseenter", onProgressEnter, { passive: true });
    el.addEventListener("mouseleave", onProgressLeave, { passive: true });
    el.addEventListener("pointerdown", onProgressPointer, { passive: true });
    el.addEventListener("pointermove", onProgressPointer, { passive: true });
    el.addEventListener("pointerup", onProgressPointer, { passive: true });
  }

  function measureBarGeometry(moviePlayer: HTMLElement): BarGeometry {
    const mpStyle = getComputedStyle(moviePlayer);
    if (mpStyle.display === "none" || mpStyle.visibility === "hidden") {
      return { visible: false, barHeight: 0, tooltipOffset: 0 };
    }

    const chromeBottom = moviePlayer.querySelector<HTMLElement>(".ytp-chrome-bottom");
    if (!chromeBottom) {
      return { visible: false, barHeight: 0, tooltipOffset: 0 };
    }

    const cbStyle = getComputedStyle(chromeBottom);
    if (
      cbStyle.display === "none" ||
      moviePlayer.classList.contains("ytp-hide-controls")
    ) {
      return { visible: false, barHeight: 0, tooltipOffset: 0 };
    }

    const cbRect = chromeBottom.getBoundingClientRect();
    if (cbRect.height <= 0) {
      return { visible: false, barHeight: 0, tooltipOffset: 0 };
    }

    const progressContainer = chromeBottom.querySelector<HTMLElement>(
      ".ytp-progress-bar-container"
    );
    let totalHeight = cbRect.height;
    let controlsSpan = cbRect.height;

    if (progressContainer) {
      const pbRect = progressContainer.getBoundingClientRect();
      if (pbRect.height > 0 && cbRect.bottom > pbRect.top) {
        totalHeight = cbRect.bottom - pbRect.top;
        controlsSpan = cbRect.bottom - pbRect.bottom;
      }
    }

    const barHeight = Math.ceil(totalHeight) + BAR_TOP_GAP;
    const tooltipOffset = Math.max(0, Math.round(controlsSpan));
    return { visible: true, barHeight, tooltipOffset };
  }

  function applyGeometry(moviePlayer: HTMLElement, host: HTMLElement): void {
    const { visible, barHeight, tooltipOffset } = measureBarGeometry(moviePlayer);
    const vis = visible ? "true" : "false";
    const heightPx = `${barHeight}px`;
    const offsetPx = `${tooltipOffset}px`;

    if (moviePlayer.dataset[ATTR_VISIBLE] !== vis) {
      moviePlayer.dataset[ATTR_VISIBLE] = vis;
    }
    if (host.dataset[ATTR_VISIBLE] !== vis) {
      host.dataset[ATTR_VISIBLE] = vis;
    }
    if (moviePlayer.style.getPropertyValue(VAR_BAR_HEIGHT) !== heightPx) {
      moviePlayer.style.setProperty(VAR_BAR_HEIGHT, heightPx);
    }
    if (host.style.getPropertyValue(VAR_BAR_HEIGHT) !== heightPx) {
      host.style.setProperty(VAR_BAR_HEIGHT, heightPx);
    }
    if (moviePlayer.style.getPropertyValue(VAR_TOOLTIP_OFFSET) !== offsetPx) {
      moviePlayer.style.setProperty(VAR_TOOLTIP_OFFSET, offsetPx);
    }
  }

  function formatTime(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = s < 10 ? `0${s}` : `${s}`;
    if (h > 0) {
      const mm = m < 10 ? `0${m}` : `${m}`;
      return `${h}:${mm}:${ss}`;
    }
    return `${m}:${ss}`;
  }

  function getBufferedRatio(video: HTMLVideoElement, duration: number): number {
    const { buffered, currentTime } = video;
    if (!buffered || buffered.length === 0 || duration <= 0) return 0;
    for (let i = buffered.length - 1; i >= 0; i -= 1) {
      const start = buffered.start(i);
      const end = buffered.end(i);
      if (currentTime >= start - 0.5 && currentTime <= end + 0.5) {
        return clamp01(end / duration);
      }
    }
    return clamp01(buffered.end(buffered.length - 1) / duration);
  }

  function isLiveWithoutDvr(moviePlayer: HTMLElement): boolean {
    if (!moviePlayer.classList.contains("ytp-live")) return false;
    const badge = moviePlayer.querySelector<HTMLButtonElement>(".ytp-live-badge");
    return Boolean(badge && badge.disabled);
  }

  function syncProgressWhileAutohidden(): void {
    if (!activePlayer || !currentVideo) return;

    const shouldManuallySync =
      activePlayer.classList.contains("ytp-autohide") &&
      !activePlayer.classList.contains("ytp-drag") &&
      !activePlayer.classList.contains("ytp-progress-bar-hover") &&
      !isHoveringProgress &&
      !isLiveWithoutDvr(activePlayer);

    if (!shouldManuallySync) {
      syncTimelineGradient(activePlayer, null);
      return;
    }

    const duration = currentVideo.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;

    const currentTime = currentVideo.currentTime;
    const playedRatio = clamp01(currentTime / duration);
    const bufferedRatio = getBufferedRatio(currentVideo, duration);

    const progressBar = activePlayer.querySelector<HTMLElement>(".ytp-progress-bar");
    if (progressBar) {
      const totalBarWidth = progressBar.offsetWidth;
      if (totalBarWidth > 0) {
        const containers = progressBar.querySelectorAll<HTMLElement>(
          ".ytp-chapters-container"
        );
        for (const container of containers) {
          const cw = container.offsetWidth;
          if (cw <= 0) continue;
          const chapters = container.querySelectorAll<HTMLElement>(
            ".ytp-chapter-hover-container"
          );
          for (const ch of chapters) {
            const w = ch.offsetWidth;
            if (w <= 0) continue;
            const start = ch.offsetLeft / cw;
            const end = (ch.offsetLeft + w) / cw;
            const span = end - start;
            if (span <= 0) continue;

            const chPlay = clamp01((playedRatio - start) / span);
            const chLoad = clamp01((bufferedRatio - start) / span);

            const playEl = ch.querySelector<HTMLElement>(".ytp-play-progress");
            if (playEl) {
              playEl.style.transform = `scaleX(${chPlay})`;
            }
            const loadEl = ch.querySelector<HTMLElement>(".ytp-load-progress");
            if (loadEl) {
              loadEl.style.transform = `scaleX(${chLoad})`;
            }
          }
        }

        const scrubber = progressBar.querySelector<HTMLElement>(".ytp-scrubber-container");
        if (scrubber) {
          scrubber.style.transform = `translateX(${playedRatio * totalBarWidth}px)`;
        }
      }
    }

    syncTimelineGradient(activePlayer, playedRatio);

    const timeEl = activePlayer.querySelector<HTMLElement>(".ytp-time-current");
    if (timeEl) {
      const formatted = formatTime(currentTime);
      if (timeEl.textContent !== formatted) {
        timeEl.textContent = formatted;
      }
    }
  }

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function tick(): void {
    rafId = 0;
    if (
      !activePlayer ||
      !currentVideo ||
      currentVideo.paused ||
      currentVideo.ended ||
      document.hidden
    ) {
      return;
    }
    syncProgressWhileAutohidden();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop(): void {
    if (
      rafId ||
      !activePlayer ||
      !currentVideo ||
      currentVideo.paused ||
      currentVideo.ended ||
      document.hidden
    ) {
      return;
    }
    rafId = requestAnimationFrame(tick);
  }

  function handleVideoState(): void {
    syncProgressWhileAutohidden();
    if (
      activePlayer &&
      currentVideo &&
      !currentVideo.paused &&
      !currentVideo.ended &&
      !document.hidden
    ) {
      startLoop();
    } else {
      stopLoop();
    }
  }

  const VIDEO_EVENTS: readonly string[] = [
    "timeupdate",
    "progress",
    "durationchange",
    "loadedmetadata",
    "seeking",
    "seeked",
    "ended",
    "play",
    "playing",
    "pause",
  ];

  function bindVideo(video: HTMLVideoElement | null): void {
    if (currentVideo === video) return;

    if (currentVideo) {
      for (const evt of VIDEO_EVENTS) {
        currentVideo.removeEventListener(evt, handleVideoState);
      }
      stopLoop();
    }

    currentVideo = video;

    if (currentVideo) {
      for (const evt of VIDEO_EVENTS) {
        currentVideo.addEventListener(evt, handleVideoState, { passive: true });
      }
    }
  }

  function disconnectObservers(): void {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (playerClassObserver) {
      playerClassObserver.disconnect();
      playerClassObserver = null;
    }
  }

  function attachPlayerObservers(moviePlayer: HTMLElement): void {
    disconnectObservers();

    resizeObserver = new ResizeObserver(scheduleSync);
    resizeObserver.observe(moviePlayer);
    const chromeBottom = moviePlayer.querySelector(".ytp-chrome-bottom");
    if (chromeBottom) {
      resizeObserver.observe(chromeBottom);
    }

    playerClassObserver = new MutationObserver(scheduleSync);
    playerClassObserver.observe(moviePlayer, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    const ytdPlayer = moviePlayer.closest("ytd-player");
    if (ytdPlayer) {
      playerClassObserver.observe(ytdPlayer, {
        attributes: true,
        attributeFilter: ["class", "style", "hidden"],
      });
    }
    if (chromeBottom) {
      playerClassObserver.observe(chromeBottom, {
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }
  }

  function deactivate(): void {
    disconnectObservers();
    unbindProgressHover();
    bindVideo(null);
    clearPlayer(activePlayer);
    clearHost(activeHost);
    activePlayer = null;
    activeHost = null;
    resetGradientCache();
  }

  function sync(): void {
    syncScheduled = false;
    const found = findPlayerAndHost();

    if (!found) {
      deactivate();
      return;
    }

    const { moviePlayer, video, host, isTheater } = found;
    const theaterVal = isTheater ? "true" : "false";
    const hideScrubberVal = config.hideIdleScrubber ? "true" : "false";

    if (activeHost && activeHost !== host) {
      clearHost(activeHost);
    }
    if (activePlayer && activePlayer !== moviePlayer) {
      clearPlayer(activePlayer);
      resetGradientCache();
    }

    const playerChanged = activePlayer !== moviePlayer;
    activePlayer = moviePlayer;
    activeHost = host;

    moviePlayer.dataset[ATTR_PLAYER] = "true";
    moviePlayer.dataset[ATTR_THEATER] = theaterVal;
    moviePlayer.dataset[ATTR_HIDE_SCRUBBER] = hideScrubberVal;
    host.dataset[ATTR_HOST] = "true";
    host.dataset[ATTR_THEATER] = theaterVal;

    applyGeometry(moviePlayer, host);
    bindProgressHover(moviePlayer);

    if (playerChanged) {
      attachPlayerObservers(moviePlayer);
    }

    bindVideo(video);
    handleVideoState();
  }

  function scheduleSync(): void {
    if (syncScheduled) return;
    syncScheduled = true;
    requestAnimationFrame(sync);
  }

  const domObserver = new MutationObserver(scheduleSync);
  if (document.documentElement) {
    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener(
    "yt-navigate-finish",
    () => {
      resetGradientCache();
      scheduleSync();
    },
    { passive: true }
  );
  window.addEventListener("yt-page-data-updated", scheduleSync, { passive: true });
  window.addEventListener("resize", scheduleSync, { passive: true });
  document.addEventListener("fullscreenchange", scheduleSync, { passive: true });
  document.addEventListener("visibilitychange", handleVideoState, {
    passive: true,
  });

  globalScope.YTSuiteModules = globalScope.YTSuiteModules || {};
  globalScope.YTSuiteModules.inlineControls = {
    apply(nextConfig: InlineControlsConfig): void {
      config = mergeSubConfig("inlineControls", nextConfig);
      if (!config.enabled) {
        deactivate();
        return;
      }
      if (!config.continuousGradient && activePlayer) {
        clearGradientOverrides(activePlayer);
      }
      scheduleSync();
    },
    ...pureExports,
  };
})(typeof window !== "undefined" ? window : globalThis);
