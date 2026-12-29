((globalScope: typeof globalThis) => {
  const { STORAGE_KEYS, LOCAL_CACHE_KEY, mergeConfig, mergeSubConfig } =
    globalScope.YTSuiteConfig;
  const CONFIG_EVENT = "yt-suite:config";

  let currentConfig: YTSuiteConfig = mergeConfig(null);

  function readCachedConfig(): YTSuiteConfig {
    try {
      const raw = localStorage.getItem(LOCAL_CACHE_KEY);
      if (!raw) return mergeConfig(null);
      return mergeConfig(JSON.parse(raw));
    } catch {
      return mergeConfig(null);
    }
  }

  function writeCachedConfig(cfg: YTSuiteConfig): void {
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

  function broadcastToMainWorld(cfg: YTSuiteConfig): void {
    const detail: SuiteConfigBroadcastDetail = {
      logarithmicVolume: cfg.logarithmicVolume,
    };
    window.dispatchEvent(new CustomEvent<SuiteConfigBroadcastDetail>(CONFIG_EVENT, { detail }));
  }

  function applyModule(key: SubExtensionId, cfg: YTSuiteConfig): void {
    const modules = globalScope.YTSuiteModules;
    if (!modules) return;
    switch (key) {
      case "classicFont":
        modules.classicFont?.apply(cfg.classicFont);
        break;
      case "inlineControls":
        modules.inlineControls?.apply(cfg.inlineControls);
        break;
      case "keybindings":
        modules.keybindings?.apply(cfg.keybindings);
        break;
      case "contentBlocker":
        modules.contentBlocker?.apply(cfg.contentBlocker);
        break;
      case "logarithmicVolume":
        break;
    }
  }

  function applyAll(cfg: YTSuiteConfig): void {
    currentConfig = cfg;
    for (const key of STORAGE_KEYS) {
      applyModule(key, cfg);
    }
    broadcastToMainWorld(cfg);
  }

  applyAll(readCachedConfig());

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get([...STORAGE_KEYS], (data) => {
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
        const change = changes[key];
        if (!change) continue;

        switch (key) {
          case "classicFont":
            currentConfig.classicFont = mergeSubConfig("classicFont", change.newValue);
            break;
          case "inlineControls":
            currentConfig.inlineControls = mergeSubConfig("inlineControls", change.newValue);
            break;
          case "keybindings":
            currentConfig.keybindings = mergeSubConfig("keybindings", change.newValue);
            break;
          case "contentBlocker":
            currentConfig.contentBlocker = mergeSubConfig("contentBlocker", change.newValue);
            break;
          case "logarithmicVolume":
            currentConfig.logarithmicVolume = mergeSubConfig(
              "logarithmicVolume",
              change.newValue
            );
            break;
        }

        applyModule(key, currentConfig);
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
