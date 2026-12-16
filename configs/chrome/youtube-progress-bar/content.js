(() => {
  const BAR_ID = "yt-ext-progress-bar";

  let barEl = null;
  let bufferedEl = null;
  let playedEl = null;

  let currentVideo = null;
  let currentPlayer = null;
  let rafId = 0;
  let syncScheduled = false;

  function isWatchPage() {
    const path = location.pathname;
    return path.startsWith("/watch") || path.startsWith("/live");
  }

  function ensureBar() {
    if (barEl) return barEl;

    barEl = document.createElement("div");
    barEl.id = BAR_ID;
    barEl.setAttribute("aria-hidden", "true");
    barEl.hidden = true;

    bufferedEl = document.createElement("div");
    bufferedEl.className = "yt-ext-progress-buffered";

    playedEl = document.createElement("div");
    playedEl.className = "yt-ext-progress-played";

    barEl.append(bufferedEl, playedEl);
    return barEl;
  }

  function findPlayerAndHost() {
    if (!isWatchPage() || document.fullscreenElement) {
      return null;
    }

    const moviePlayer = document.querySelector("#movie_player");
    if (!moviePlayer || moviePlayer.closest("ytd-miniplayer")) {
      return null;
    }

    const video =
      moviePlayer.querySelector("video.html5-main-video") ||
      moviePlayer.querySelector("video");
    if (!video) {
      return null;
    }

    const fullBleed = moviePlayer.closest("#full-bleed-container");
    if (fullBleed) {
      return { moviePlayer, video, host: fullBleed, isTheater: true };
    }

    const host =
      moviePlayer.closest("#player") ||
      moviePlayer.closest(".player-container") ||
      moviePlayer;
    return { moviePlayer, video, host, isTheater: false };
  }

  function clamp01(value) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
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

  function renderProgress() {
    if (!barEl || !currentVideo || !currentPlayer) return;

    const duration = currentVideo.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      barEl.hidden = true;
      return;
    }

    const isAd =
      currentPlayer.classList.contains("ad-showing") ||
      currentPlayer.classList.contains("ad-interrupting");
    barEl.dataset.ad = isAd ? "true" : "false";

    const playedRatio = clamp01(currentVideo.currentTime / duration);
    const bufferedRatio = getBufferedRatio(currentVideo, duration);

    playedEl.style.transform = `scaleX(${playedRatio})`;
    bufferedEl.style.transform = `scaleX(${bufferedRatio})`;
    barEl.hidden = false;
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function tick() {
    rafId = 0;
    if (!currentVideo || currentVideo.paused || currentVideo.ended || document.hidden) {
      return;
    }
    renderProgress();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (rafId || !currentVideo || currentVideo.paused || currentVideo.ended || document.hidden) {
      return;
    }
    rafId = requestAnimationFrame(tick);
  }

  function handleVideoState() {
    renderProgress();
    if (currentVideo && !currentVideo.paused && !currentVideo.ended && !document.hidden) {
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
    "emptied",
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

  function sync() {
    syncScheduled = false;
    const found = findPlayerAndHost();

    if (!found) {
      bindVideo(null);
      currentPlayer = null;
      if (barEl) {
        barEl.hidden = true;
      }
      return;
    }

    const { moviePlayer, video, host, isTheater } = found;
    currentPlayer = moviePlayer;

    const bar = ensureBar();
    bar.dataset.theater = isTheater ? "true" : "false";

    if (bar.previousElementSibling !== host) {
      host.insertAdjacentElement("afterend", bar);
    }

    bindVideo(video);
    handleVideoState();
  }

  function scheduleSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    requestAnimationFrame(sync);
  }

  const observer = new MutationObserver(scheduleSync);
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener("yt-navigate-finish", scheduleSync, { passive: true });
  window.addEventListener("yt-page-data-updated", scheduleSync, { passive: true });
  document.addEventListener("fullscreenchange", scheduleSync, { passive: true });
  document.addEventListener("visibilitychange", handleVideoState, { passive: true });

  sync();
})();
