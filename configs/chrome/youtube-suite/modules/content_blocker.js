((globalScope) => {
  const { mergeSubConfig, resolveBlockedUrl } = globalScope.YTSuiteConfig;

  const ATTR_SHORTS = "ytSuiteBlockShorts";
  const ATTR_PLAYABLES = "ytSuiteBlockPlayables";
  const ATTR_HIDDEN = "ytSuiteHidden";

  let config = mergeSubConfig("contentBlocker", null);
  let sweepScheduled = false;

  function isSupportedHost() {
    const host = location.hostname;
    return host === "www.youtube.com" || host === "m.youtube.com";
  }

  function applyRootFlags() {
    const root = document.documentElement;
    if (!root) return;

    const active = config.enabled && isSupportedHost();
    if (active && config.blockShorts) {
      root.dataset[ATTR_SHORTS] = "true";
    } else {
      delete root.dataset[ATTR_SHORTS];
    }

    if (active && config.blockPlayables) {
      root.dataset[ATTR_PLAYABLES] = "true";
    } else {
      delete root.dataset[ATTR_PLAYABLES];
    }
  }

  function enforceUrlBlock() {
    if (!isSupportedHost()) return false;
    const redirect = resolveBlockedUrl(location.pathname, location.search, config);
    if (redirect && redirect !== location.pathname + location.search) {
      location.replace(redirect);
      return true;
    }
    return false;
  }

  function sweepDynamicNodes() {
    sweepScheduled = false;
    if (!config.enabled || !isSupportedHost()) return;

    // Catch Playables shelves whose title is "YouTube Playables" / "Playables"
    // even when YouTube renders them without a direct /playables anchor.
    if (config.blockPlayables) {
      const shelves = document.querySelectorAll(
        "ytd-rich-shelf-renderer, grid-shelf-view-model, ytd-shelf-renderer"
      );
      for (const shelf of shelves) {
        if (shelf.dataset[ATTR_HIDDEN] === "playables") continue;
        const titleEl = shelf.querySelector(
          "#title, .shelf-header-layout-wiz__title, h2, yt-formatted-string"
        );
        const text = titleEl && titleEl.textContent ? titleEl.textContent.trim().toLowerCase() : "";
        if (text === "youtube playables" || text === "playables") {
          const section = shelf.closest("ytd-rich-section-renderer") || shelf;
          section.dataset[ATTR_HIDDEN] = "playables";
        }
      }
    }

    // Catch localized or custom-rendered Shorts filter chips & channel tabs
    if (config.blockShorts) {
      const tabs = document.querySelectorAll("yt-tab-shape, tp-yt-paper-tab");
      for (const tab of tabs) {
        if (tab.dataset[ATTR_HIDDEN] === "shorts") continue;
        const titleAttr = (tab.getAttribute("tab-title") || "").trim().toLowerCase();
        const text = (tab.textContent || "").trim().toLowerCase();
        if (titleAttr === "shorts" || text === "shorts") {
          tab.dataset[ATTR_HIDDEN] = "shorts";
        }
      }
    }
  }

  function scheduleSweep() {
    if (sweepScheduled || !config.enabled || !isSupportedHost()) return;
    sweepScheduled = true;
    requestAnimationFrame(sweepDynamicNodes);
  }

  function handleClick(event) {
    if (!config.enabled || !isSupportedHost()) return;
    const target = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!target) return;

    let url;
    try {
      url = new URL(target.href, location.origin);
    } catch {
      return;
    }

    if (url.origin !== location.origin) return;
    const redirect = resolveBlockedUrl(url.pathname, url.search, config);
    if (!redirect) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    location.assign(redirect);
  }

  const observer = new MutationObserver(scheduleSweep);
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener("yt-navigate-start", enforceUrlBlock, { passive: true });
  window.addEventListener(
    "yt-navigate-finish",
    () => {
      if (!enforceUrlBlock()) {
        scheduleSweep();
      }
    },
    { passive: true }
  );
  window.addEventListener("popstate", enforceUrlBlock, { passive: true });
  document.addEventListener("click", handleClick, { capture: true });

  globalScope.YTSuiteModules = globalScope.YTSuiteModules || {};
  globalScope.YTSuiteModules.contentBlocker = {
    apply(nextConfig) {
      config = mergeSubConfig("contentBlocker", nextConfig);
      applyRootFlags();
      if (!enforceUrlBlock()) {
        scheduleSweep();
      }
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
