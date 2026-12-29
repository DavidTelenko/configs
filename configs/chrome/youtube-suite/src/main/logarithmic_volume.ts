((globalScope: typeof globalThis) => {
  const LOCAL_CACHE_KEY = "__yt_suite_config_cache_v1";
  const CONFIG_EVENT = "yt-suite:config";

  const DEFAULT_LOG_VOL: LogarithmicVolumeConfig = {
    enabled: true,
    dynamicRangeDb: 40,
    preserveNormalization: true,
  };

  interface MediaVolumeState {
    logical: number;
    actual: number;
  }

  function clamp01(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
  }

  function linearToLogGain(x: number, dynamicRangeDb = 40): number {
    if (!Number.isFinite(x) || x <= 0) return 0;
    if (x >= 1) return 1;
    const db = Number.isFinite(dynamicRangeDb) && dynamicRangeDb > 0 ? dynamicRangeDb : 40;
    const base = Math.pow(10, db / 20);
    return (Math.pow(base, x) - 1) / (base - 1);
  }

  function computeActualVolume(
    logical: number,
    playerVolumePct: number,
    cfg: LogarithmicVolumeConfig | null | undefined
  ): number {
    const v = clamp01(logical);
    if (!cfg || !cfg.enabled) {
      return v;
    }
    if (v <= 0) return 0;

    const db = cfg.dynamicRangeDb;
    if (
      cfg.preserveNormalization &&
      Number.isFinite(playerVolumePct) &&
      playerVolumePct > 0.1
    ) {
      const u = clamp01(playerVolumePct / 100);
      if (v <= u + 1e-4) {
        const norm = v >= u - 1e-4 ? 1 : clamp01(v / u);
        return clamp01(norm * linearToLogGain(u, db));
      }
    }

    return linearToLogGain(v, db);
  }

  function sanitizeConfig(raw: unknown): LogarithmicVolumeConfig {
    if (!raw || typeof raw !== "object") return { ...DEFAULT_LOG_VOL };
    const src = raw as Record<string, unknown>;
    const db = Number(src.dynamicRangeDb);
    return {
      enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_LOG_VOL.enabled,
      dynamicRangeDb:
        Number.isFinite(db) && db >= 10 && db <= 80 ? db : DEFAULT_LOG_VOL.dynamicRangeDb,
      preserveNormalization:
        src.preserveNormalization !== undefined
          ? Boolean(src.preserveNormalization)
          : DEFAULT_LOG_VOL.preserveNormalization,
    };
  }

  function readCachedConfig(): LogarithmicVolumeConfig {
    if (typeof window === "undefined") return { ...DEFAULT_LOG_VOL };
    try {
      const raw = window.localStorage && window.localStorage.getItem(LOCAL_CACHE_KEY);
      if (!raw) return { ...DEFAULT_LOG_VOL };
      const parsed = JSON.parse(raw) as { logarithmicVolume?: unknown } | null;
      return sanitizeConfig(parsed?.logarithmicVolume);
    } catch {
      return { ...DEFAULT_LOG_VOL };
    }
  }

  function getOwningPlayerVolumePct(mediaEl: MediaVolumeTarget): number {
    try {
      if (!mediaEl || typeof mediaEl.closest !== "function") return NaN;
      const player = mediaEl.closest(".html5-video-player") as
        | { getVolume?: () => number }
        | null
        | undefined;
      if (player && typeof player.getVolume === "function") {
        const vol = Number(player.getVolume());
        if (Number.isFinite(vol)) return vol;
      }
    } catch {
      // Ignore cross-realm or uninitialized player access errors
    }
    return NaN;
  }

  function installHook(
    MediaCtor: MediaCtorLike | undefined,
    doc: DocumentQueryLike | undefined,
    win: EventListenerHostLike | undefined
  ): LogarithmicVolumeHook | null {
    if (!MediaCtor || !MediaCtor.prototype) return null;
    const nativeDesc = Object.getOwnPropertyDescriptor(MediaCtor.prototype, "volume");
    if (!nativeDesc || typeof nativeDesc.get !== "function" || typeof nativeDesc.set !== "function") {
      return null;
    }

    const nativeGet = nativeDesc.get as (this: MediaVolumeTarget) => number;
    const nativeSet = nativeDesc.set as (this: MediaVolumeTarget, value: number) => void;
    const mediaState = new WeakMap<MediaVolumeTarget, MediaVolumeState>();
    const pendingReconcile = new WeakSet<MediaVolumeTarget>();
    let config = readCachedConfig();

    function applyToElement(el: MediaVolumeTarget, logical: number): number {
      const v = clamp01(logical);
      const playerVol = getOwningPlayerVolumePct(el);
      const actual = computeActualVolume(v, playerVol, config);
      mediaState.set(el, { logical: v, actual });
      nativeSet.call(el, actual);
      return actual;
    }

    function scheduleReconcile(el: MediaVolumeTarget): void {
      if (pendingReconcile.has(el)) return;
      pendingReconcile.add(el);
      queueMicrotask(() => {
        pendingReconcile.delete(el);
        const state = mediaState.get(el);
        if (!state) return;
        const playerVol = getOwningPlayerVolumePct(el);
        const desired = computeActualVolume(state.logical, playerVol, config);
        if (Math.abs(desired - state.actual) > 1e-6) {
          state.actual = desired;
          nativeSet.call(el, desired);
        }
      });
    }

    Object.defineProperty(MediaCtor.prototype, "volume", {
      configurable: true,
      enumerable: true,
      get(this: MediaVolumeTarget): number {
        const state = mediaState.get(this);
        const nativeVal = nativeGet.call(this);
        if (state && Math.abs(nativeVal - state.actual) < 1e-5) {
          return state.logical;
        }
        return nativeVal;
      },
      set(this: MediaVolumeTarget, value: number): void {
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0 || num > 1) {
          nativeSet.call(this, value);
          return;
        }
        applyToElement(this, num);
        if (config.enabled && config.preserveNormalization) {
          scheduleReconcile(this);
        }
      },
    });

    function reapplyAll(): void {
      if (!doc || typeof doc.querySelectorAll !== "function") return;
      const elements = doc.querySelectorAll("video, audio");
      for (const el of elements) {
        const state = mediaState.get(el);
        const logical = state ? state.logical : nativeGet.call(el);
        applyToElement(el, logical);
      }
    }

    function applyConfig(nextCfg: unknown): void {
      const sanitized = sanitizeConfig(nextCfg);
      const changed =
        sanitized.enabled !== config.enabled ||
        sanitized.dynamicRangeDb !== config.dynamicRangeDb ||
        sanitized.preserveNormalization !== config.preserveNormalization;
      config = sanitized;
      if (changed) {
        reapplyAll();
      }
    }

    if (win && typeof win.addEventListener === "function") {
      win.addEventListener(CONFIG_EVENT, (event) => {
        const detail = event?.detail;
        if (detail?.logarithmicVolume) {
          applyConfig(detail.logarithmicVolume);
        }
      });
    }

    return {
      getConfig: () => ({ ...config }),
      applyConfig,
      reapplyAll,
      linearToLogGain,
      computeActualVolume,
      getLogicalVolume: (el: MediaVolumeTarget) => {
        const state = mediaState.get(el);
        return state ? state.logical : nativeGet.call(el);
      },
      getActualVolume: (el: MediaVolumeTarget) => nativeGet.call(el),
    };
  }

  if (typeof window !== "undefined" && typeof HTMLMediaElement === "function" && !window.__ytSuiteLogVol) {
    window.__ytSuiteLogVol = installHook(HTMLMediaElement, document, window);
  }

  globalScope.__ytSuiteLogVolApi = {
    linearToLogGain,
    computeActualVolume,
    sanitizeConfig,
    installHook,
  };
})(typeof window !== "undefined" ? window : globalThis);
