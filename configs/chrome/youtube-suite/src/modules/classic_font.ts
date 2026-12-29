((globalScope: typeof globalThis) => {
  const { FONT_PRESETS, mergeSubConfig } = globalScope.YTSuiteConfig;
  const STYLE_ID = "yt-suite-classic-font-style";

  function isSupportedHost(): boolean {
    const host = location.hostname;
    return host === "www.youtube.com" || host === "m.youtube.com";
  }

  function buildFontCss(cfg: ClassicFontConfig): string {
    const family = FONT_PRESETS[cfg.fontPreset] || FONT_PRESETS.roboto;
    const exclusions: string[] = [];
    if (cfg.excludeCaptions) {
      exclusions.push(
        ":not(.ytp-caption-segment)",
        ":not(.caption-window)",
        ":not(.caption-window *)"
      );
    }
    if (cfg.excludeCode) {
      exclusions.push(
        ":not(code)",
        ":not(pre)",
        ":not(kbd)",
        ":not(samp)",
        ":not(tt)"
      );
    }
    const universalSelector = `*${exclusions.join("")}`;

    return `
:root,
html,
body,
ytd-app,
ytm-app {
  --yt-spec-font-family: ${family} !important;
  --ytd-font-family: ${family} !important;
}

${universalSelector} {
  font-family: ${family} !important;
  font-stretch: normal !important;
}
`.trim();
  }

  function ensureStyleElement(): HTMLStyleElement | null {
    let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
      const parent = document.head || document.documentElement;
      if (parent) {
        parent.appendChild(el);
      }
    }
    return el;
  }

  function removeStyleElement(): void {
    const el = document.getElementById(STYLE_ID);
    if (el) {
      el.remove();
    }
  }

  globalScope.YTSuiteModules = globalScope.YTSuiteModules || {};
  globalScope.YTSuiteModules.classicFont = {
    apply(nextConfig: ClassicFontConfig): void {
      if (!isSupportedHost()) {
        removeStyleElement();
        return;
      }
      const cfg = mergeSubConfig("classicFont", nextConfig);
      if (!cfg.enabled) {
        removeStyleElement();
        return;
      }
      const css = buildFontCss(cfg);
      const styleEl = ensureStyleElement();
      if (styleEl && styleEl.textContent !== css) {
        styleEl.textContent = css;
      }
    },
    buildFontCss,
  };
})(typeof window !== "undefined" ? window : globalThis);
