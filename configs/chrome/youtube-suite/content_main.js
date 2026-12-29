((globalScope) => {
  const { STORAGE_KEYS, LOCAL_CACHE_KEY, mergeConfig, mergeSubConfig } =
    globalScope.YTSuiteConfig;
  const CONFIG_EVENT = "yt-suite:config";

  let currentConfig = mergeConfig(null);

  function readCachedConfig() {
    try {
      const raw = localStorage.getItem(LOCAL_CACHE_KEY);
      if (!raw) return mergeConfig(null);
      return mergeConfig(JSON.parse(raw));
    } catch {
      return mergeConfig(null);
    }
  }

  function writeCachedConfig(cfg) {
    try {
      localStorage.setItem(
        LOCAL_CACHE_KEY,
        JSON.stringify({
          classicFont: cfg.classicFont,
          inlineControls: cfg.inlineControls,
          contentBlocker: cfg.contentBlocker,
          logarithmicVolume: cfg.logarithmicVolume,
        })
      );
    } catch {
      // Ignore storage quota or third-party iframe restrictions
    }
  }

  function broadcastToMainWorld(cfg) {
    window.dispatchEvent(
      new CustomEvent(CONFIG_EVENT, {
        detail: {
          logarithmicVolume: cfg.logarithmicVolume,
        },
      })
    );
  }

  function applyModule(key, subConfig) {
    const modules = globalScope.YTSuiteModules || {};
    const mod = modules[key];
    if (mod && typeof mod.apply === "function") {
      mod.apply(subConfig);
    }
  }

  function applyAll(cfg) {
    currentConfig = cfg;
    for (const key of STORAGE_KEYS) {
      applyModule(key, cfg[key]);
    }
    broadcastToMainWorld(cfg);
  }

  // 1. Apply cached config synchronously at document_start to eliminate flicker & volume pops
  applyAll(readCachedConfig());

  // 2. Reconcile with authoritative chrome.storage.sync
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get(STORAGE_KEYS, (data) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      const merged = mergeConfig(data);
      writeCachedConfig(merged);
      applyAll(merged);
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "sync") return;
      let mainNeedsUpdate = false;
      let cacheNeedsUpdate = false;

      for (const key of STORAGE_KEYS) {
        if (!changes[key]) continue;
        const nextSub = mergeSubConfig(key, changes[key].newValue);
        currentConfig[key] = nextSub;
        applyModule(key, nextSub);
        if (key === "logarithmicVolume") {
          mainNeedsUpdate = true;
        }
        if (key !== "keybindings") {
          cacheNeedsUpdate = true;
        }
      }

      if (cacheNeedsUpdate) {
        writeCachedConfig(currentConfig);
      }
      if (mainNeedsUpdate) {
        broadcastToMainWorld(currentConfig);
      }
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
