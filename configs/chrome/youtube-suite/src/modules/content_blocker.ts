((globalScope: typeof globalThis) => {
  const { mergeSubConfig, resolveBlockedUrl } = globalScope.YTSuiteConfig;

  const ATTR_SHORTS = "ytSuiteBlockShorts";
  const ATTR_PLAYABLES = "ytSuiteBlockPlayables";
  const ATTR_HIDDEN = "ytSuiteHidden";

  let config: ContentBlockerConfig = mergeSubConfig("contentBlocker", null);
  let sweepScheduled = false;

  function isSupportedHost(): boolean {
    const host = location.hostname;
    return host === "www.youtube.com" || host === "m.youtube.com";
  }

  function applyRootFlags(): void {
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

  function enforceUrlBlock(): boolean {
    if (!isSupportedHost()) return false;
    const redirect = resolveBlockedUrl(location.pathname, location.search, config);
    if (redirect && redirect !== location.pathname + location.search) {
      location.replace(redirect);
      return true;
    }
    return false;
  }

  function sweepDynamicNodes(): void {
    sweepScheduled = false;
    if (!config.enabled || !isSupportedHost()) return;

    if (config.blockPlayables) {
      const shelves = document.querySelectorAll<HTMLElement>(
        "ytd-rich-shelf-renderer, grid-shelf-view-model, ytd-shelf-renderer"
      );
      for (const shelf of shelves) {
        if (shelf.dataset[ATTR_HIDDEN] === "playables") continue;
        const titleEl = shelf.querySelector(
          "#title, .shelf-header-layout-wiz__title, h2, yt-formatted-string"
        );
        const text =
          titleEl && titleEl.textContent ? titleEl.textContent.trim().toLowerCase() : "";
        if (text === "youtube playables" || text === "playables") {
          const section =
            shelf.closest<HTMLElement>("ytd-rich-section-renderer") || shelf;
          section.dataset[ATTR_HIDDEN] = "playables";
        }
      }
    }

    if (config.blockShorts) {
      const tabs = document.querySelectorAll<HTMLElement>("yt-tab-shape, tp-yt-paper-tab");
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

  function scheduleSweep(): void {
    if (sweepScheduled || !config.enabled || !isSupportedHost()) return;
    sweepScheduled = true;
    requestAnimationFrame(sweepDynamicNodes);
  }

  function handleClick(event: MouseEvent): void {
    if (!config.enabled || !isSupportedHost()) return;
    const rawTarget = event.target as Element | null;
    const anchor =
      rawTarget && typeof rawTarget.closest === "function"
        ? rawTarget.closest<HTMLAnchorElement>("a[href]")
        : null;
    if (!anchor) return;

    let url: URL;
    try {
      url = new URL(anchor.href, location.origin);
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
    apply(nextConfig: ContentBlockerConfig): void {
      config = mergeSubConfig("contentBlocker", nextConfig);
      applyRootFlags();
      if (!enforceUrlBlock()) {
        scheduleSweep();
      }
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
