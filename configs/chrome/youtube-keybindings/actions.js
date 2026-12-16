(() => {
  const CATEGORIES = [
    { id: "volume", label: "Volume" },
    { id: "playback", label: "Playback" },
    { id: "seeking", label: "Seeking & Navigation" },
    { id: "speed", label: "Playback Speed" },
    { id: "display", label: "View & Captions" },
    { id: "general", label: "General" }
  ];

  const ACTIONS = [
    // Volume
    {
      id: "volumeUp",
      category: "volume",
      label: "Volume up",
      defaults: ["ArrowUp"]
    },
    {
      id: "volumeDown",
      category: "volume",
      label: "Volume down",
      defaults: ["ArrowDown"]
    },
    {
      id: "toggleMute",
      category: "volume",
      label: "Mute / Unmute",
      defaults: ["m"],
      noRepeat: true
    },

    // Playback
    {
      id: "playPause",
      category: "playback",
      label: "Play / Pause",
      defaults: ["Space", "k"],
      noRepeat: true
    },
    {
      id: "previousVideo",
      category: "playback",
      label: "Previous video",
      defaults: ["Shift+P"],
      noRepeat: true
    },
    {
      id: "nextVideo",
      category: "playback",
      label: "Next video",
      defaults: ["Shift+N"],
      noRepeat: true
    },

    // Seeking & Navigation
    {
      id: "seekBackward5",
      category: "seeking",
      label: "Seek backward 5s",
      defaults: ["ArrowLeft"]
    },
    {
      id: "seekForward5",
      category: "seeking",
      label: "Seek forward 5s",
      defaults: ["ArrowRight"]
    },
    {
      id: "seekBackward10",
      category: "seeking",
      label: "Seek backward 10s",
      defaults: ["j"]
    },
    {
      id: "seekForward10",
      category: "seeking",
      label: "Seek forward 10s",
      defaults: ["l"]
    },
    {
      id: "previousFrame",
      category: "seeking",
      label: "Previous frame",
      defaults: [","]
    },
    {
      id: "nextFrame",
      category: "seeking",
      label: "Next frame",
      defaults: ["."]
    },
    {
      id: "previousChapter",
      category: "seeking",
      label: "Previous chapter",
      defaults: ["Ctrl+ArrowLeft"]
    },
    {
      id: "nextChapter",
      category: "seeking",
      label: "Next chapter",
      defaults: ["Ctrl+ArrowRight"]
    },
    {
      id: "seekStart",
      category: "seeking",
      label: "Jump to start (0%)",
      defaults: ["Home", "0"]
    },
    {
      id: "seekEnd",
      category: "seeking",
      label: "Jump to end",
      defaults: ["End"]
    },
    {
      id: "seek10",
      category: "seeking",
      label: "Jump to 10%",
      defaults: ["1"]
    },
    {
      id: "seek20",
      category: "seeking",
      label: "Jump to 20%",
      defaults: ["2"]
    },
    {
      id: "seek30",
      category: "seeking",
      label: "Jump to 30%",
      defaults: ["3"]
    },
    {
      id: "seek40",
      category: "seeking",
      label: "Jump to 40%",
      defaults: ["4"]
    },
    {
      id: "seek50",
      category: "seeking",
      label: "Jump to 50%",
      defaults: ["5"]
    },
    {
      id: "seek60",
      category: "seeking",
      label: "Jump to 60%",
      defaults: ["6"]
    },
    {
      id: "seek70",
      category: "seeking",
      label: "Jump to 70%",
      defaults: ["7"]
    },
    {
      id: "seek80",
      category: "seeking",
      label: "Jump to 80%",
      defaults: ["8"]
    },
    {
      id: "seek90",
      category: "seeking",
      label: "Jump to 90%",
      defaults: ["9"]
    },

    // Playback Speed
    {
      id: "speedDown",
      category: "speed",
      label: "Decrease speed (-0.25x)",
      defaults: ["<"]
    },
    {
      id: "speedUp",
      category: "speed",
      label: "Increase speed (+0.25x)",
      defaults: [">"]
    },
    {
      id: "speedReset",
      category: "speed",
      label: "Reset speed (1x)",
      defaults: []
    },

    // View & Captions
    {
      id: "toggleFullscreen",
      category: "display",
      label: "Fullscreen",
      defaults: ["f"],
      noRepeat: true
    },
    {
      id: "toggleTheater",
      category: "display",
      label: "Theater mode",
      defaults: ["t"],
      noRepeat: true
    },
    {
      id: "toggleMiniplayer",
      category: "display",
      label: "Miniplayer",
      defaults: ["i"],
      noRepeat: true
    },
    {
      id: "toggleCaptions",
      category: "display",
      label: "Subtitles / Captions",
      defaults: ["c"],
      noRepeat: true
    },
    {
      id: "captionSizeUp",
      category: "display",
      label: "Increase caption size",
      defaults: ["+"]
    },
    {
      id: "captionSizeDown",
      category: "display",
      label: "Decrease caption size",
      defaults: ["-"]
    },
    {
      id: "captionOpacity",
      category: "display",
      label: "Cycle caption text opacity",
      defaults: ["o"]
    },
    {
      id: "captionWindowOpacity",
      category: "display",
      label: "Cycle caption window opacity",
      defaults: ["w"]
    },

    // General
    {
      id: "focusSearch",
      category: "general",
      label: "Focus search box",
      defaults: ["/"],
      globalPage: true
    }
  ];

  const DEFAULT_SETTINGS = {
    enabled: true,
    volumeStep: 5,
    showOsd: true
  };

  const MODIFIER_KEYS = new Set([
    "Control",
    "Shift",
    "Alt",
    "Meta",
    "AltGraph",
    "CapsLock",
    "NumLock",
    "ScrollLock"
  ]);

  function getDefaultBindings() {
    const bindings = {};
    for (const action of ACTIONS) {
      bindings[action.id] = [...action.defaults];
    }
    return bindings;
  }

  function mergeBindings(saved) {
    const defaults = getDefaultBindings();
    if (!saved || typeof saved !== "object") {
      return defaults;
    }
    const merged = {};
    for (const action of ACTIONS) {
      if (Array.isArray(saved[action.id])) {
        merged[action.id] = saved[action.id].filter(
          (k) => typeof k === "string" && k.length > 0
        );
      } else {
        merged[action.id] = defaults[action.id];
      }
    }
    return merged;
  }

  function mergeSettings(saved) {
    return {
      ...DEFAULT_SETTINGS,
      ...(saved && typeof saved === "object" ? saved : {})
    };
  }

  function serializeKeyEvent(event) {
    if (!event || !event.key || MODIFIER_KEYS.has(event.key)) {
      return null;
    }

    const parts = [];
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

  function formatBinding(binding) {
    return binding
      .replace("ArrowUp", "↑")
      .replace("ArrowDown", "↓")
      .replace("ArrowLeft", "←")
      .replace("ArrowRight", "→");
  }

  window.YTKeybinds = {
    CATEGORIES,
    ACTIONS,
    DEFAULT_SETTINGS,
    getDefaultBindings,
    mergeBindings,
    mergeSettings,
    serializeKeyEvent,
    formatBinding
  };
})();
