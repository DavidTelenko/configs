(() => {
  const ATTR_PLAYER = "ytInlineControls";
  const ATTR_HOST = "ytInlineControlsHost";
  const ATTR_THEATER = "ytInlineControlsTheater";
  const ATTR_VISIBLE = "ytInlineControlsVisible";

  const VAR_BAR_HEIGHT = "--yt-ic-bar-height";
  const VAR_TOOLTIP_OFFSET = "--yt-ic-tooltip-offset";
  const BAR_TOP_GAP = 2;

  let activePlayer = null;
  let activeHost = null;
  let currentVideo = null;
  let resizeObserver = null;
  let playerClassObserver = null;
  let rafId = 0;
  let syncScheduled = false;
  let isHoveringProgress = false;
  let boundProgressEl = null;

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
    if (!isWatchPage()) return null;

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
      const video =
        moviePlayer.querySelector("video.html5-main-video") ||
        moviePlayer.querySelector("video");
      return { moviePlayer, video, host: fullBleed, isTheater: true };
    }

    const host = moviePlayer.closest("#player");
    if (!host) return null;

    const video =
      moviePlayer.querySelector("video.html5-main-video") ||
      moviePlayer.querySelector("video");
    return { moviePlayer, video, host, isTheater: false };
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
    delete player.dataset[ATTR_PLAYER];
    delete player.dataset[ATTR_THEATER];
    delete player.dataset[ATTR_VISIBLE];
    player.style.removeProperty(VAR_BAR_HEIGHT);
    player.style.removeProperty(VAR_TOOLTIP_OFFSET);
  }

  function unbindProgressHover() {
    if (!boundProgressEl) return;
    boundProgressEl.removeEventListener("mouseenter", onProgressEnter);
    boundProgressEl.removeEventListener("mouseleave", onProgressLeave);
    boundProgressEl = null;
    isHoveringProgress = false;
  }

  function onProgressEnter() {
    isHoveringProgress = true;
  }

  function onProgressLeave() {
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

  function clamp01(value) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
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

  /* Keep YouTube's native progress bar and current time smoothly updated while
     #movie_player is in ytp-autohide (YouTube throttles DOM updates when it
     believes the bottom chrome is faded out). */
  function syncProgressWhileAutohidden() {
    if (
      !activePlayer ||
      !currentVideo ||
      !activePlayer.classList.contains("ytp-autohide") ||
      activePlayer.classList.contains("ytp-drag") ||
      activePlayer.classList.contains("ytp-progress-bar-hover") ||
      isHoveringProgress ||
      isLiveWithoutDvr(activePlayer)
    ) {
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

    if (activeHost && activeHost !== host) {
      clearHost(activeHost);
    }
    if (activePlayer && activePlayer !== moviePlayer) {
      clearPlayer(activePlayer);
    }

    const playerChanged = activePlayer !== moviePlayer;
    activePlayer = moviePlayer;
    activeHost = host;

    moviePlayer.dataset[ATTR_PLAYER] = "true";
    moviePlayer.dataset[ATTR_THEATER] = theaterVal;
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

  window.addEventListener("yt-navigate-finish", scheduleSync, { passive: true });
  window.addEventListener("yt-page-data-updated", scheduleSync, { passive: true });
  window.addEventListener("resize", scheduleSync, { passive: true });
  document.addEventListener("fullscreenchange", scheduleSync, { passive: true });
  document.addEventListener("visibilitychange", handleVideoState, {
    passive: true,
  });

  sync();
})();
