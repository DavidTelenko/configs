((globalScope: typeof globalThis) => {
  const STORAGE_KEYS: readonly SubExtensionId[] = [
    "classicFont",
    "inlineControls",
    "keybindings",
    "contentBlocker",
    "logarithmicVolume",
  ];

  const LOCAL_CACHE_KEY = "__yt_suite_config_cache_v1";

  const SUB_EXTENSIONS: readonly SubExtensionMeta[] = [
    {
      id: "classicFont",
      name: "Classic Roboto Font",
      shortDescription: "Restore pre-2026 Roboto typography",
      subtitle: "Override YouTube's Marquee font with classic typography",
      icon: "icons/classic-font.svg",
    },
    {
      id: "inlineControls",
      name: "Inline Controls",
      shortDescription: "Move progress bar & controls below video",
      subtitle: "Clean video canvas with continuous timeline below player",
      icon: "icons/inline-controls.svg",
    },
    {
      id: "keybindings",
      name: "Custom Keybindings",
      shortDescription: "Rebind player shortcuts without focusing",
      subtitle: "Works anywhere on the page without focusing the player",
      icon: "icons/keybindings.svg",
    },
    {
      id: "contentBlocker",
      name: "Block Shorts & Playables",
      shortDescription: "Hide and block Shorts & Playables entirely",
      subtitle: "Remove Shorts and Playables across feeds, navigation & URLs",
      icon: "icons/content-blocker.svg",
    },
    {
      id: "logarithmicVolume",
      name: "Logarithmic Volume",
      shortDescription: "Perceptually uniform volume curve",
      subtitle: "Smooth exponential volume scaling integrated with all controls",
      icon: "icons/logarithmic-volume.svg",
    },
  ];

  const FONT_PRESETS: Record<FontPresetId, string> = {
    roboto: '"Roboto", "Arial", sans-serif',
    system: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    inter: '"Inter", "Roboto", "Arial", sans-serif',
  };

  const CATEGORIES: readonly KeybindingCategory[] = [
    { id: "volume", label: "Volume" },
    { id: "playback", label: "Playback" },
    { id: "seeking", label: "Seeking & Navigation" },
    { id: "speed", label: "Playback Speed" },
    { id: "display", label: "View & Captions" },
    { id: "general", label: "General" },
  ];

  const ACTIONS: readonly KeybindingAction[] = [
    // Volume
    { id: "volumeUp", category: "volume", label: "Volume up", defaults: ["ArrowUp"] },
    { id: "volumeDown", category: "volume", label: "Volume down", defaults: ["ArrowDown"] },
    { id: "toggleMute", category: "volume", label: "Mute / Unmute", defaults: ["m"], noRepeat: true },

    // Playback
    { id: "playPause", category: "playback", label: "Play / Pause", defaults: ["Space", "k"], noRepeat: true },
    { id: "previousVideo", category: "playback", label: "Previous video", defaults: ["Shift+P"], noRepeat: true },
    { id: "nextVideo", category: "playback", label: "Next video", defaults: ["Shift+N"], noRepeat: true },

    // Seeking & Navigation
    { id: "seekBackward5", category: "seeking", label: "Seek backward 5s", defaults: ["ArrowLeft"] },
    { id: "seekForward5", category: "seeking", label: "Seek forward 5s", defaults: ["ArrowRight"] },
    { id: "seekBackward10", category: "seeking", label: "Seek backward 10s", defaults: ["j"] },
    { id: "seekForward10", category: "seeking", label: "Seek forward 10s", defaults: ["l"] },
    { id: "previousFrame", category: "seeking", label: "Previous frame", defaults: [","] },
    { id: "nextFrame", category: "seeking", label: "Next frame", defaults: ["."] },
    { id: "previousChapter", category: "seeking", label: "Previous chapter", defaults: ["Ctrl+ArrowLeft"] },
    { id: "nextChapter", category: "seeking", label: "Next chapter", defaults: ["Ctrl+ArrowRight"] },
    { id: "seekStart", category: "seeking", label: "Jump to start (0%)", defaults: ["Home", "0"] },
    { id: "seekEnd", category: "seeking", label: "Jump to end", defaults: ["End"] },
    { id: "seek10", category: "seeking", label: "Jump to 10%", defaults: ["1"] },
    { id: "seek20", category: "seeking", label: "Jump to 20%", defaults: ["2"] },
    { id: "seek30", category: "seeking", label: "Jump to 30%", defaults: ["3"] },
    { id: "seek40", category: "seeking", label: "Jump to 40%", defaults: ["4"] },
    { id: "seek50", category: "seeking", label: "Jump to 50%", defaults: ["5"] },
    { id: "seek60", category: "seeking", label: "Jump to 60%", defaults: ["6"] },
    { id: "seek70", category: "seeking", label: "Jump to 70%", defaults: ["7"] },
    { id: "seek80", category: "seeking", label: "Jump to 80%", defaults: ["8"] },
    { id: "seek90", category: "seeking", label: "Jump to 90%", defaults: ["9"] },

    // Playback Speed
    { id: "speedDown", category: "speed", label: "Decrease speed (-0.25x)", defaults: ["<"] },
    { id: "speedUp", category: "speed", label: "Increase speed (+0.25x)", defaults: [">"] },
    { id: "speedReset", category: "speed", label: "Reset speed (1x)", defaults: [] },

    // View & Captions
    { id: "toggleFullscreen", category: "display", label: "Fullscreen", defaults: ["f"], noRepeat: true },
    { id: "toggleTheater", category: "display", label: "Theater mode", defaults: ["t"], noRepeat: true },
    { id: "toggleMiniplayer", category: "display", label: "Miniplayer", defaults: ["i"], noRepeat: true },
    { id: "toggleCaptions", category: "display", label: "Subtitles / Captions", defaults: ["c"], noRepeat: true },
    { id: "captionSizeUp", category: "display", label: "Increase caption size", defaults: ["+"] },
    { id: "captionSizeDown", category: "display", label: "Decrease caption size", defaults: ["-"] },
    { id: "captionOpacity", category: "display", label: "Cycle caption text opacity", defaults: ["o"] },
    { id: "captionWindowOpacity", category: "display", label: "Cycle caption window opacity", defaults: ["w"] },

    // General
    { id: "focusSearch", category: "general", label: "Focus search box", defaults: ["/"], globalPage: true },
  ];

  const MODIFIER_KEYS = new Set<string>([
    "Control",
    "Shift",
    "Alt",
    "Meta",
    "AltGraph",
    "CapsLock",
    "NumLock",
    "ScrollLock",
  ]);

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  function getDefaultBindings(): Record<string, string[]> {
    const bindings: Record<string, string[]> = {};
    for (const action of ACTIONS) {
      bindings[action.id] = [...action.defaults];
    }
    return bindings;
  }

  function getDefaultSubConfig<K extends SubExtensionId>(id: K): SubConfigMap[K] {
    switch (id) {
      case "classicFont":
        return {
          enabled: true,
          fontPreset: "roboto",
          excludeCaptions: true,
          excludeCode: true,
        } as SubConfigMap[K];
      case "inlineControls":
        return {
          enabled: true,
          enableDefaultView: true,
          enableTheaterView: true,
          hideIdleScrubber: true,
          continuousGradient: true,
        } as SubConfigMap[K];
      case "keybindings":
        return {
          enabled: true,
          volumeStep: 5,
          showOsd: true,
          bindings: getDefaultBindings(),
        } as SubConfigMap[K];
      case "contentBlocker":
        return {
          enabled: true,
          blockShorts: true,
          shortsRedirect: "home",
          blockPlayables: true,
        } as SubConfigMap[K];
      case "logarithmicVolume":
        return {
          enabled: true,
          dynamicRangeDb: 40,
          preserveNormalization: true,
        } as SubConfigMap[K];
    }
  }

  function getDefaultConfig(): YTSuiteConfig {
    return {
      classicFont: getDefaultSubConfig("classicFont"),
      inlineControls: getDefaultSubConfig("inlineControls"),
      keybindings: getDefaultSubConfig("keybindings"),
      contentBlocker: getDefaultSubConfig("contentBlocker"),
      logarithmicVolume: getDefaultSubConfig("logarithmicVolume"),
    };
  }

  function mergeBindings(saved: unknown): Record<string, string[]> {
    const defaults = getDefaultBindings();
    if (!isRecord(saved)) {
      return defaults;
    }
    const merged: Record<string, string[]> = {};
    for (const action of ACTIONS) {
      const entry = saved[action.id];
      if (Array.isArray(entry)) {
        merged[action.id] = entry.filter(
          (k): k is string => typeof k === "string" && k.length > 0
        );
      } else {
        merged[action.id] = defaults[action.id];
      }
    }
    return merged;
  }

  function mergeSubConfig<K extends SubExtensionId>(id: K, saved: unknown): SubConfigMap[K] {
    if (!isRecord(saved)) {
      return getDefaultSubConfig(id);
    }

    switch (id) {
      case "classicFont": {
        const d = getDefaultSubConfig("classicFont");
        const preset =
          typeof saved.fontPreset === "string" &&
          Object.prototype.hasOwnProperty.call(FONT_PRESETS, saved.fontPreset)
            ? (saved.fontPreset as FontPresetId)
            : d.fontPreset;
        return {
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : d.enabled,
          fontPreset: preset,
          excludeCaptions:
            saved.excludeCaptions !== undefined
              ? Boolean(saved.excludeCaptions)
              : d.excludeCaptions,
          excludeCode:
            saved.excludeCode !== undefined ? Boolean(saved.excludeCode) : d.excludeCode,
        } as SubConfigMap[K];
      }
      case "inlineControls": {
        const d = getDefaultSubConfig("inlineControls");
        return {
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : d.enabled,
          enableDefaultView:
            saved.enableDefaultView !== undefined
              ? Boolean(saved.enableDefaultView)
              : d.enableDefaultView,
          enableTheaterView:
            saved.enableTheaterView !== undefined
              ? Boolean(saved.enableTheaterView)
              : d.enableTheaterView,
          hideIdleScrubber:
            saved.hideIdleScrubber !== undefined
              ? Boolean(saved.hideIdleScrubber)
              : d.hideIdleScrubber,
          continuousGradient:
            saved.continuousGradient !== undefined
              ? Boolean(saved.continuousGradient)
              : d.continuousGradient,
        } as SubConfigMap[K];
      }
      case "keybindings": {
        const d = getDefaultSubConfig("keybindings");
        const step = Number(saved.volumeStep);
        return {
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : d.enabled,
          volumeStep:
            Number.isFinite(step) && step >= 1 && step <= 25 ? Math.round(step) : d.volumeStep,
          showOsd: saved.showOsd !== undefined ? Boolean(saved.showOsd) : d.showOsd,
          bindings: mergeBindings(saved.bindings),
        } as SubConfigMap[K];
      }
      case "contentBlocker": {
        const d = getDefaultSubConfig("contentBlocker");
        return {
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : d.enabled,
          blockShorts:
            saved.blockShorts !== undefined ? Boolean(saved.blockShorts) : d.blockShorts,
          shortsRedirect: saved.shortsRedirect === "watch" ? "watch" : "home",
          blockPlayables:
            saved.blockPlayables !== undefined ? Boolean(saved.blockPlayables) : d.blockPlayables,
        } as SubConfigMap[K];
      }
      case "logarithmicVolume": {
        const d = getDefaultSubConfig("logarithmicVolume");
        const db = Number(saved.dynamicRangeDb);
        return {
          enabled: saved.enabled !== undefined ? Boolean(saved.enabled) : d.enabled,
          dynamicRangeDb: Number.isFinite(db) && db >= 10 && db <= 80 ? db : d.dynamicRangeDb,
          preserveNormalization:
            saved.preserveNormalization !== undefined
              ? Boolean(saved.preserveNormalization)
              : d.preserveNormalization,
        } as SubConfigMap[K];
      }
    }
  }

  function mergeConfig(saved: unknown): YTSuiteConfig {
    const src = isRecord(saved) ? saved : {};
    return {
      classicFont: mergeSubConfig("classicFont", src.classicFont),
      inlineControls: mergeSubConfig("inlineControls", src.inlineControls),
      keybindings: mergeSubConfig("keybindings", src.keybindings),
      contentBlocker: mergeSubConfig("contentBlocker", src.contentBlocker),
      logarithmicVolume: mergeSubConfig("logarithmicVolume", src.logarithmicVolume),
    };
  }

  function serializeKeyEvent(event: KeyEventLike | null | undefined): string | null {
    if (!event || !event.key || MODIFIER_KEYS.has(event.key)) {
      return null;
    }

    const parts: string[] = [];
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Alt");
    if (event.metaKey) parts.push("Meta");

    let key = event.key;
    if (key === " ") {
      key = "Space";
    }

    const isSingleLetter = /^[a-zA-Z]$/.test(key);
    const isSingleChar = key.length === 1;

    if (isSingleLetter) {
      if (event.shiftKey) {
        parts.push("Shift");
        key = key.toUpperCase();
      } else {
        key = key.toLowerCase();
      }
    } else if (!isSingleChar) {
      if (event.shiftKey) {
        parts.push("Shift");
      }
    }

    parts.push(key);
    return parts.join("+");
  }

  function formatBinding(binding: string): string {
    return binding
      .replace("ArrowUp", "↑")
      .replace("ArrowDown", "↓")
      .replace("ArrowLeft", "←")
      .replace("ArrowRight", "→");
  }

  /**
   * Maps a linear slider value x in [0, 1] to linear audio gain in [0, 1]
   * using a zero-anchored exponential curve spanning dynamicRangeDb decibels:
   *   g(x) = (10^((D / 20) * x) - 1) / (10^(D / 20) - 1)
   */
  function linearToLogGain(x: number, dynamicRangeDb = 40): number {
    if (!Number.isFinite(x) || x <= 0) return 0;
    if (x >= 1) return 1;
    const db = Number.isFinite(dynamicRangeDb) && dynamicRangeDb > 0 ? dynamicRangeDb : 40;
    const base = Math.pow(10, db / 20);
    return (Math.pow(base, x) - 1) / (base - 1);
  }

  function logGainToLinear(gain: number, dynamicRangeDb = 40): number {
    if (!Number.isFinite(gain) || gain <= 0) return 0;
    if (gain >= 1) return 1;
    const db = Number.isFinite(dynamicRangeDb) && dynamicRangeDb > 0 ? dynamicRangeDb : 40;
    const base = Math.pow(10, db / 20);
    return Math.log(1 + gain * (base - 1)) / Math.log(base);
  }

  function gainToDb(gain: number): number {
    if (!Number.isFinite(gain) || gain <= 0) return -Infinity;
    return 20 * Math.log10(gain);
  }

  /**
   * Determines if a YouTube URL should be redirected by the Content Blocker.
   * Returns a target path string (e.g. "/" or "/watch?v=...") or null if allowed.
   */
  function resolveBlockedUrl(
    pathname: string,
    search: string,
    blockerConfig: ContentBlockerConfig | null | undefined
  ): string | null {
    if (!blockerConfig || !blockerConfig.enabled || typeof pathname !== "string") {
      return null;
    }

    if (blockerConfig.blockShorts) {
      if (pathname === "/shorts" || pathname === "/shorts/") {
        return "/";
      }
      const match = pathname.match(/^\/shorts\/([a-zA-Z0-9_-]+)/);
      if (match) {
        if (blockerConfig.shortsRedirect === "watch") {
          const params = new URLSearchParams(search || "");
          params.set("v", match[1]);
          return `/watch?${params.toString()}`;
        }
        return "/";
      }
    }

    if (blockerConfig.blockPlayables) {
      if (pathname === "/playables" || pathname.startsWith("/playables/")) {
        return "/";
      }
    }

    return null;
  }

  const api: YTSuiteConfigApi = {
    STORAGE_KEYS,
    LOCAL_CACHE_KEY,
    SUB_EXTENSIONS,
    FONT_PRESETS,
    CATEGORIES,
    ACTIONS,
    getDefaultBindings,
    getDefaultSubConfig,
    getDefaultConfig,
    mergeBindings,
    mergeSubConfig,
    mergeConfig,
    serializeKeyEvent,
    formatBinding,
    linearToLogGain,
    logGainToLinear,
    gainToDb,
    resolveBlockedUrl,
  };

  globalScope.YTSuiteConfig = api;
})(typeof window !== "undefined" ? window : globalThis);
