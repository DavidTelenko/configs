(() => {
  const EVENT_NAME = "yt-suite:keybinds:execute";
  const OSD_ID = "yt-suite-keybinds-osd";
  let osdTimer: ReturnType<typeof setTimeout> | null = null;

  interface NativeKeyOptions {
    key: string;
    code: string;
    keyCode: number;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  }

  function getActivePlayerAndVideo(): {
    player: YouTubePlayerElement | null;
    video: HTMLVideoElement | null;
  } {
    const path = location.pathname;

    if (path.startsWith("/shorts")) {
      const shortsPlayer = document.querySelector<YouTubePlayerElement>("#shorts-player");
      const activeReelVideo =
        document.querySelector<HTMLVideoElement>("ytd-reel-video-renderer[is-active] video") ||
        (shortsPlayer && shortsPlayer.querySelector<HTMLVideoElement>("video")) ||
        document.querySelector<HTMLVideoElement>("video");
      return { player: shortsPlayer, video: activeReelVideo };
    }

    const miniplayerActive = document.querySelector("ytd-miniplayer[active]");
    if (miniplayerActive && !path.startsWith("/watch") && !path.startsWith("/live")) {
      const miniPlayer = miniplayerActive.querySelector<YouTubePlayerElement>(
        "#movie_player, .html5-video-player"
      );
      const miniVideo = miniplayerActive.querySelector<HTMLVideoElement>("video");
      if (miniPlayer || miniVideo) {
        return { player: miniPlayer, video: miniVideo };
      }
    }

    const player =
      document.querySelector<YouTubePlayerElement>("#movie_player") ||
      document.querySelector<YouTubePlayerElement>(".html5-video-player");
    const video =
      (player && player.querySelector<HTMLVideoElement>("video.html5-main-video")) ||
      (player && player.querySelector<HTMLVideoElement>("video")) ||
      document.querySelector<HTMLVideoElement>("video.html5-main-video") ||
      document.querySelector<HTMLVideoElement>("video");

    return { player, video };
  }

  function showOsd(text: string, enabled: boolean): void {
    if (!enabled || !text) return;

    const host = document.fullscreenElement || document.body;
    if (!host) return;

    let el = document.getElementById(OSD_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = OSD_ID;
      Object.assign(el.style, {
        position: "fixed",
        top: "64px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        padding: "8px 16px",
        borderRadius: "6px",
        background: "rgba(15, 15, 15, 0.85)",
        color: "#ffffff",
        fontFamily: "Roboto, Arial, sans-serif",
        fontSize: "15px",
        fontWeight: "500",
        letterSpacing: "0.2px",
        pointerEvents: "none",
        boxShadow: "0 4px 14px rgba(0, 0, 0, 0.4)",
        transition: "opacity 140ms ease",
        opacity: "0",
      });
    }

    if (el.parentElement !== host) {
      host.appendChild(el);
    }

    el.textContent = text;
    el.style.opacity = "1";

    if (osdTimer) clearTimeout(osdTimer);
    osdTimer = setTimeout(() => {
      el.style.opacity = "0";
    }, 900);
  }

  function dispatchNativePlayerKey(
    player: YouTubePlayerElement | null,
    opts: NativeKeyOptions
  ): void {
    const target = player || document.activeElement || document.body;
    if (!target) return;
    const init: KeyboardEventInit = {
      key: opts.key,
      code: opts.code,
      keyCode: opts.keyCode,
      which: opts.keyCode,
      ctrlKey: Boolean(opts.ctrlKey),
      shiftKey: Boolean(opts.shiftKey),
      altKey: Boolean(opts.altKey),
      bubbles: true,
      cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  function clickButton(player: YouTubePlayerElement | null, selector: string): boolean {
    const btn =
      (player && player.querySelector<HTMLElement>(selector)) ||
      document.querySelector<HTMLElement>(selector);
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }

  function seekTo(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    seconds: number
  ): void {
    const dur =
      player && typeof player.getDuration === "function"
        ? player.getDuration()
        : video
          ? video.duration
          : NaN;
    const max = Number.isFinite(dur) && dur > 0 ? dur : Infinity;
    const clamped = Math.max(0, Math.min(max, seconds));

    if (player && typeof player.seekTo === "function") {
      player.seekTo(clamped, true);
    } else if (video) {
      video.currentTime = clamped;
    }
  }

  function getCurrentTime(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null
  ): number {
    if (player && typeof player.getCurrentTime === "function") {
      return player.getCurrentTime();
    }
    return video ? video.currentTime : 0;
  }

  function getDuration(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null
  ): number {
    if (player && typeof player.getDuration === "function") {
      return player.getDuration();
    }
    return video ? video.duration : NaN;
  }

  function adjustVolume(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    delta: number,
    osdEnabled: boolean
  ): void {
    let nextVol: number;
    if (
      player &&
      typeof player.getVolume === "function" &&
      typeof player.setVolume === "function"
    ) {
      const muted = typeof player.isMuted === "function" ? player.isMuted() : false;
      const cur = player.getVolume();
      if (muted && delta > 0 && typeof player.unMute === "function") {
        player.unMute();
      }
      nextVol = Math.max(0, Math.min(100, Math.round(cur + delta)));
      player.setVolume(nextVol);
    } else if (video) {
      if (video.muted && delta > 0) {
        video.muted = false;
      }
      nextVol = Math.max(0, Math.min(100, Math.round(video.volume * 100 + delta)));
      video.volume = nextVol / 100;
    } else {
      return;
    }

    if (window.__ytSuiteLogVol && typeof window.__ytSuiteLogVol.reapplyAll === "function") {
      window.__ytSuiteLogVol.reapplyAll();
    }

    showOsd(`Volume: ${nextVol}%`, osdEnabled);
  }

  function toggleMute(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    osdEnabled: boolean
  ): void {
    let muted: boolean;
    let vol = 0;

    if (
      player &&
      typeof player.isMuted === "function" &&
      typeof player.mute === "function" &&
      typeof player.unMute === "function"
    ) {
      if (player.isMuted()) {
        player.unMute();
        muted = false;
      } else {
        player.mute();
        muted = true;
      }
      vol = typeof player.getVolume === "function" ? Math.round(player.getVolume()) : 0;
    } else if (video) {
      video.muted = !video.muted;
      muted = video.muted;
      vol = Math.round(video.volume * 100);
    } else {
      return;
    }

    showOsd(muted ? "Muted" : `Volume: ${vol}%`, osdEnabled);
  }

  function togglePlayPause(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    osdEnabled: boolean
  ): void {
    if (
      player &&
      typeof player.getPlayerState === "function" &&
      typeof player.playVideo === "function" &&
      typeof player.pauseVideo === "function"
    ) {
      const state = player.getPlayerState();
      if (state === 1 || state === 3) {
        player.pauseVideo();
        showOsd("Paused", osdEnabled);
      } else {
        player.playVideo();
        showOsd("Playing", osdEnabled);
      }
      return;
    }

    if (video) {
      if (video.paused) {
        void video.play();
        showOsd("Playing", osdEnabled);
      } else {
        video.pause();
        showOsd("Paused", osdEnabled);
      }
    }
  }

  function adjustSpeed(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    mode: "up" | "down" | "reset",
    osdEnabled: boolean
  ): void {
    const defaultRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    let rates = defaultRates;
    if (player && typeof player.getAvailablePlaybackRates === "function") {
      const available = player.getAvailablePlaybackRates();
      if (Array.isArray(available) && available.length > 0) {
        rates = available;
      }
    }

    const cur =
      player && typeof player.getPlaybackRate === "function"
        ? player.getPlaybackRate()
        : video
          ? video.playbackRate
          : 1;

    let next = cur;
    if (mode === "reset") {
      next = 1;
    } else if (mode === "up") {
      const higher = rates.find((r) => r > cur + 0.001);
      next = higher !== undefined ? higher : rates[rates.length - 1];
    } else if (mode === "down") {
      const lower = [...rates].reverse().find((r) => r < cur - 0.001);
      next = lower !== undefined ? lower : rates[0];
    }

    if (player && typeof player.setPlaybackRate === "function") {
      player.setPlaybackRate(next);
    } else if (video) {
      video.playbackRate = next;
    }

    showOsd(`Speed: ${next}x`, osdEnabled);
  }

  function stepFrame(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    direction: 1 | -1,
    osdEnabled: boolean
  ): void {
    if (player && typeof player.pauseVideo === "function") {
      player.pauseVideo();
    } else if (video && !video.paused) {
      video.pause();
    }
    const cur = getCurrentTime(player, video);
    seekTo(player, video, cur + direction * (1 / 30));
    showOsd(direction > 0 ? "+1 frame" : "-1 frame", osdEnabled);
  }

  function seekPercent(
    player: YouTubePlayerElement | null,
    video: HTMLVideoElement | null,
    pct: number,
    osdEnabled: boolean
  ): void {
    const dur = getDuration(player, video);
    if (!Number.isFinite(dur) || dur <= 0) return;
    const target = pct >= 1 ? Math.max(0, dur - 0.1) : dur * pct;
    seekTo(player, video, target);
    const label = pct === 0 ? "0%" : pct >= 1 ? "End" : `${Math.round(pct * 100)}%`;
    showOsd(`Seek: ${label}`, osdEnabled);
  }

  function focusSearchBox(): void {
    const input =
      document.querySelector<HTMLInputElement>("input.ytSearchboxComponentInput") ||
      document.querySelector<HTMLInputElement>("input#search") ||
      document.querySelector<HTMLInputElement>('input[name="search_query"]');
    if (input) {
      input.focus();
      if (typeof input.select === "function") {
        input.select();
      }
    }
  }

  function executeAction(detail: KeybindExecuteDetail | null | undefined): void {
    const { actionId, volumeStep = 5, showOsd: osdEnabled = true } = detail || {
      actionId: "",
    };

    if (actionId === "focusSearch") {
      focusSearchBox();
      return;
    }

    const { player, video } = getActivePlayerAndVideo();
    if (!player && !video) return;

    switch (actionId) {
      case "volumeUp":
        adjustVolume(player, video, Math.abs(volumeStep), osdEnabled);
        break;
      case "volumeDown":
        adjustVolume(player, video, -Math.abs(volumeStep), osdEnabled);
        break;
      case "toggleMute":
        toggleMute(player, video, osdEnabled);
        break;
      case "playPause":
        togglePlayPause(player, video, osdEnabled);
        break;
      case "previousVideo":
        if (!clickButton(player, ".ytp-prev-button") && player?.previousVideo) {
          player.previousVideo();
        }
        break;
      case "nextVideo":
        if (!clickButton(player, ".ytp-next-button") && player?.nextVideo) {
          player.nextVideo();
        }
        break;
      case "seekBackward5":
        seekTo(player, video, getCurrentTime(player, video) - 5);
        showOsd("-5s", osdEnabled);
        break;
      case "seekForward5":
        seekTo(player, video, getCurrentTime(player, video) + 5);
        showOsd("+5s", osdEnabled);
        break;
      case "seekBackward10":
        seekTo(player, video, getCurrentTime(player, video) - 10);
        showOsd("-10s", osdEnabled);
        break;
      case "seekForward10":
        seekTo(player, video, getCurrentTime(player, video) + 10);
        showOsd("+10s", osdEnabled);
        break;
      case "previousFrame":
        stepFrame(player, video, -1, osdEnabled);
        break;
      case "nextFrame":
        stepFrame(player, video, 1, osdEnabled);
        break;
      case "previousChapter":
        dispatchNativePlayerKey(player, {
          key: "ArrowLeft",
          code: "ArrowLeft",
          keyCode: 37,
          ctrlKey: true,
        });
        break;
      case "nextChapter":
        dispatchNativePlayerKey(player, {
          key: "ArrowRight",
          code: "ArrowRight",
          keyCode: 39,
          ctrlKey: true,
        });
        break;
      case "seekStart":
        seekPercent(player, video, 0, osdEnabled);
        break;
      case "seekEnd":
        seekPercent(player, video, 1, osdEnabled);
        break;
      case "seek10":
        seekPercent(player, video, 0.1, osdEnabled);
        break;
      case "seek20":
        seekPercent(player, video, 0.2, osdEnabled);
        break;
      case "seek30":
        seekPercent(player, video, 0.3, osdEnabled);
        break;
      case "seek40":
        seekPercent(player, video, 0.4, osdEnabled);
        break;
      case "seek50":
        seekPercent(player, video, 0.5, osdEnabled);
        break;
      case "seek60":
        seekPercent(player, video, 0.6, osdEnabled);
        break;
      case "seek70":
        seekPercent(player, video, 0.7, osdEnabled);
        break;
      case "seek80":
        seekPercent(player, video, 0.8, osdEnabled);
        break;
      case "seek90":
        seekPercent(player, video, 0.9, osdEnabled);
        break;
      case "speedDown":
        adjustSpeed(player, video, "down", osdEnabled);
        break;
      case "speedUp":
        adjustSpeed(player, video, "up", osdEnabled);
        break;
      case "speedReset":
        adjustSpeed(player, video, "reset", osdEnabled);
        break;
      case "toggleFullscreen":
        if (!clickButton(player, ".ytp-fullscreen-button") && player?.toggleFullscreen) {
          player.toggleFullscreen();
        }
        break;
      case "toggleTheater":
        clickButton(player, ".ytp-size-button");
        break;
      case "toggleMiniplayer":
        clickButton(player, ".ytp-miniplayer-button");
        break;
      case "toggleCaptions":
        if (!clickButton(player, ".ytp-subtitles-button") && player?.toggleSubtitles) {
          player.toggleSubtitles();
        }
        break;
      case "captionSizeUp":
        dispatchNativePlayerKey(player, {
          key: "+",
          code: "Equal",
          keyCode: 187,
          shiftKey: true,
        });
        break;
      case "captionSizeDown":
        dispatchNativePlayerKey(player, {
          key: "-",
          code: "Minus",
          keyCode: 189,
        });
        break;
      case "captionOpacity":
        dispatchNativePlayerKey(player, {
          key: "o",
          code: "KeyO",
          keyCode: 79,
        });
        break;
      case "captionWindowOpacity":
        dispatchNativePlayerKey(player, {
          key: "w",
          code: "KeyW",
          keyCode: 87,
        });
        break;
      default:
        break;
    }
  }

  window.addEventListener(EVENT_NAME, (event: Event) => {
    const customEvent = event as CustomEvent<KeybindExecuteDetail>;
    executeAction(customEvent.detail);
  });
})();
