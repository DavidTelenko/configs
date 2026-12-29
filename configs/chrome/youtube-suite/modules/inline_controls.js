((globalScope) => {
  const ATTR_PLAYER = "ytInlineControls";
  const ATTR_HOST = "ytInlineControlsHost";
  const ATTR_THEATER = "ytInlineControlsTheater";
  const ATTR_VISIBLE = "ytInlineControlsVisible";
  const ATTR_HIDE_SCRUBBER = "ytInlineControlsHideScrubber";

  const VAR_BAR_HEIGHT = "--yt-ic-bar-height";
  const VAR_TOOLTIP_OFFSET = "--yt-ic-tooltip-offset";
  const BAR_TOP_GAP = 2;

  function clamp01(value) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
  }

  function splitTopLevelCommas(str) {
    const parts = [];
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

  function parseColorToken(token) {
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

  function parseLinearGradient(cssValue) {
    if (typeof cssValue !== "string") return null;
    const idx = cssValue.indexOf("linear-gradient(");
    if (idx === -1) return null;

    let depth = 0;
    let bodyStart = idx + "linear-gradient(".length;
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

    const rawStops = [];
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

    // Fill any missing intermediate stop positions linearly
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
      const span = rawStops[nextIdx].pos - rawStops[prevIdx].pos;
      const count = nextIdx - prevIdx;
      for (let k = prevIdx + 1; k < nextIdx; k += 1) {
        rawStops[k].pos = rawStops[prevIdx].pos + (span * (k - prevIdx)) / count;
      }
      i = nextIdx;
    }

    // Ensure non-decreasing stop positions
    for (let k = 1; k < rawStops.length; k += 1) {
      if (rawStops[k].pos < rawStops[k - 1].pos) {
        rawStops[k].pos = rawStops[k - 1].pos;
      }
    }

    return { direction, stops: rawStops };
  }

  function interpolateGradientColor(stops, t) {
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

  function formatColor(c) {
    const r = Math.round(c.r);
    const g = Math.round(c.g);
    const b = Math.round(c.b);
    if (c.a >= 0.999) {
      return `rgb(${r}, ${g}, ${b})`;
    }
    return `rgba(${r}, ${g}, ${b}, ${Number(c.a.toFixed(3))})`;
  }

  function formatPct(value) {
    const pct = clamp01(value) * 100;
    return `${Number(pct.toFixed(2))}%`;
  }

  /**
   * Slices a parsed linear-gradient to the normalized sub-interval [start, end]
   * of [0, 1], returning a CSS linear-gradient(...) string whose 0%..100% stops
   * seamlessly match the global gradient across chapter fragment boundaries.
   */
  function sliceLinearGradient(parsed, start, end) {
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

  function parseScaleX(transformStr) {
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

  const pureExports = {
    parseLinearGradient,
    interpolateGradientColor,
    sliceLinearGradient,
    parseScaleX,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = pureExports;
  }

  if (typeof document === "undefined" || !globalScope.YTSuiteConfig) {
    return;
  }

  const { mergeSubConfig } = globalScope.YTSuiteConfig;

  let config = mergeSubConfig("inlineControls", null);
  let activePlayer = null;
  let activeHost = null;
  let currentVideo = null;
  let resizeObserver = null;
  let playerClassObserver = null;
  let rafId = 0;
  let syncScheduled = false;
  let isHoveringProgress = false;
  let boundProgressEl = null;
  let cachedGradientPlayer = null;
  let cachedParsedGradient = null;
  let gradientSampled = false;

  function isSupportedHost() {
    const host = location.hostname;
    return host === "www.youtube.com" || host === "m.youtube.com";
  }

  function isWatchPage() {
    const path = location.pathname;
    return path.startsWith("/watch") || path.startsWith("/live");
  }

  function isFullscreen(moviePlayer) {
    return (
      Boolean(document.fullscreenElement) ||
      Boolean(moviePlayer && moviePlayer.classList.contains("ytp-fullscreen"))
    );
  }

  function findPlayerAndHost() {
    if (!config.enabled || !isSupportedHost() || !isWatchPage()) return null;

    const moviePlayer = document.querySelector("#movie_player");
    if (
      !moviePlayer ||
      isFullscreen(moviePlayer) ||
      moviePlayer.closest("ytd-miniplayer") ||
      moviePlayer.classList.contains("ytp-player-minimized")
    ) {
      return null;
    }

    const fullBleed = moviePlayer.closest("#full-bleed-container");
    if (fullBleed) {
      if (!config.enableTheaterView) return null;
      const video =
        moviePlayer.querySelector("video.html5-main-video") ||
        moviePlayer.querySelector("video");
      return { moviePlayer, video, host: fullBleed, isTheater: true };
    }

    if (!config.enableDefaultView) return null;
    const host = moviePlayer.closest("#player");
    if (!host) return null;

    const video =
      moviePlayer.querySelector("video.html5-main-video") ||
      moviePlayer.querySelector("video");
    return { moviePlayer, video, host, isTheater: false };
  }

  function clearGradientOverrides(root) {
    if (!root) return;
    const els = root.querySelectorAll('.ytp-play-progress[data-yt-ic-grad="1"]');
    for (const el of els) {
      el.style.removeProperty("background-image");
      delete el.dataset.ytIcGrad;
    }
  }

  function resetGradientCache() {
    cachedGradientPlayer = null;
    cachedParsedGradient = null;
    gradientSampled = false;
  }

  function getNativeProgressGradient(moviePlayer, sampleEl) {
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

  function syncTimelineGradient(moviePlayer, overridePlayedRatio) {
    if (!moviePlayer) return;

    if (
      !config.continuousGradient ||
      moviePlayer.classList.contains("ad-showing") ||
      moviePlayer.classList.contains("ad-interrupting")
    ) {
      clearGradientOverrides(moviePlayer);
      return;
    }

    const progressBar = moviePlayer.querySelector(".ytp-progress-bar");
    if (!progressBar) return;

    const containers = progressBar.querySelectorAll(".ytp-chapters-container");
    for (const container of containers) {
      const chapters = container.querySelectorAll(".ytp-chapter-hover-container");
      if (chapters.length <= 1) {
        clearGradientOverrides(container);
        continue;
      }

      const cw = container.offsetWidth;
      if (cw <= 0) continue;

      const items = [];
      let inferredPlayedRatio = 0;

      for (const ch of chapters) {
        const w = ch.offsetWidth;
        if (w <= 0) continue;
        const playEl = ch.querySelector(".ytp-play-progress");
        if (!playEl) continue;

        const start = ch.offsetLeft / cw;
        const end = (ch.offsetLeft + w) / cw;
        const span = end - start;
        if (span <= 0) continue;

        let playScale;
        if (overridePlayedRatio !== null && overridePlayedRatio !== undefined) {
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
        overridePlayedRatio !== null && overridePlayedRatio !== undefined
          ? clamp01(overridePlayedRatio)
          : clamp01(inferredPlayedRatio);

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

  function clearHost(host) {
    if (!host) return;
    delete host.dataset[ATTR_HOST];
    delete host.dataset[ATTR_THEATER];
    delete host.dataset[ATTR_VISIBLE];
    host.style.removeProperty(VAR_BAR_HEIGHT);
  }

  function clearPlayer(player) {
    if (!player) return;
    clearGradientOverrides(player);
    delete player.dataset[ATTR_PLAYER];
    delete player.dataset[ATTR_THEATER];
    delete player.dataset[ATTR_VISIBLE];
    delete player.dataset[ATTR_HIDE_SCRUBBER];
    player.style.removeProperty(VAR_BAR_HEIGHT);
    player.style.removeProperty(VAR_TOOLTIP_OFFSET);
  }

  function onProgressEnter() {
    isHoveringProgress = true;
  }

  function onProgressLeave() {
    isHoveringProgress = false;
  }

  function onProgressPointer() {
    if (activePlayer) {
      syncTimelineGradient(activePlayer, null);
    }
  }

  function unbindProgressHover() {
    if (!boundProgressEl) return;
    boundProgressEl.removeEventListener("mouseenter", onProgressEnter);
    boundProgressEl.removeEventListener("mouseleave", onProgressLeave);
    boundProgressEl.removeEventListener("pointerdown", onProgressPointer);
    boundProgressEl.removeEventListener("pointermove", onProgressPointer);
    boundProgressEl.removeEventListener("pointerup", onProgressPointer);
    boundProgressEl = null;
    isHoveringProgress = false;
  }

  function bindProgressHover(moviePlayer) {
    const el = moviePlayer
      ? moviePlayer.querySelector(".ytp-progress-bar-container")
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

  function measureBarGeometry(moviePlayer) {
    const mpStyle = getComputedStyle(moviePlayer);
    if (mpStyle.display === "none" || mpStyle.visibility === "hidden") {
      return { visible: false, barHeight: 0, tooltipOffset: 0 };
    }

    const chromeBottom = moviePlayer.querySelector(".ytp-chrome-bottom");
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

    const progressContainer = chromeBottom.querySelector(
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

  function applyGeometry(moviePlayer, host) {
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

  function formatTime(seconds) {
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

  function getBufferedRatio(video, duration) {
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

  function isLiveWithoutDvr(moviePlayer) {
    if (!moviePlayer.classList.contains("ytp-live")) return false;
    const badge = moviePlayer.querySelector(".ytp-live-badge");
    return Boolean(badge && badge.disabled);
  }

  function syncProgressWhileAutohidden() {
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

    const progressBar = activePlayer.querySelector(".ytp-progress-bar");
    if (progressBar) {
      const totalBarWidth = progressBar.offsetWidth;
      if (totalBarWidth > 0) {
        const containers = progressBar.querySelectorAll(
          ".ytp-chapters-container"
        );
        for (const container of containers) {
          const cw = container.offsetWidth;
          if (cw <= 0) continue;
          const chapters = container.querySelectorAll(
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

            const playEl = ch.querySelector(".ytp-play-progress");
            if (playEl) {
              playEl.style.transform = `scaleX(${chPlay})`;
            }
            const loadEl = ch.querySelector(".ytp-load-progress");
            if (loadEl) {
              loadEl.style.transform = `scaleX(${chLoad})`;
            }
          }
        }

        const scrubber = progressBar.querySelector(".ytp-scrubber-container");
        if (scrubber) {
          scrubber.style.transform = `translateX(${playedRatio * totalBarWidth}px)`;
        }
      }
    }

    syncTimelineGradient(activePlayer, playedRatio);

    const timeEl = activePlayer.querySelector(".ytp-time-current");
    if (timeEl) {
      const formatted = formatTime(currentTime);
      if (timeEl.textContent !== formatted) {
        timeEl.textContent = formatted;
      }
    }
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function tick() {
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

  function startLoop() {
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

  function handleVideoState() {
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

  const VIDEO_EVENTS = [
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

  function bindVideo(video) {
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

  function disconnectObservers() {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (playerClassObserver) {
      playerClassObserver.disconnect();
      playerClassObserver = null;
    }
  }

  function attachPlayerObservers(moviePlayer) {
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

  function deactivate() {
    disconnectObservers();
    unbindProgressHover();
    bindVideo(null);
    clearPlayer(activePlayer);
    clearHost(activeHost);
    activePlayer = null;
    activeHost = null;
    resetGradientCache();
  }

  function sync() {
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

  function scheduleSync() {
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
    apply(nextConfig) {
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
