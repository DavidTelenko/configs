((globalScope: typeof globalThis) => {
  const { ACTIONS, mergeSubConfig, serializeKeyEvent } = globalScope.YTSuiteConfig;

  const EVENT_NAME = "yt-suite:keybinds:execute";
  const ACTION_MAP = new Map<string, KeybindingAction>(ACTIONS.map((a) => [a.id, a]));

  let config: KeybindingsConfig = mergeSubConfig("keybindings", null);
  let keyToAction = new Map<string, KeybindingAction>();
  const suppressedCodes = new Map<string, ReturnType<typeof setTimeout>>();

  function rebuildKeyMap(): void {
    const map = new Map<string, KeybindingAction>();
    const bindings = config.bindings || {};
    for (const [actionId, keys] of Object.entries(bindings)) {
      const action = ACTION_MAP.get(actionId);
      if (!action || !Array.isArray(keys)) continue;
      for (const key of keys) {
        if (!map.has(key)) {
          map.set(key, action);
        }
      }
    }
    keyToAction = map;
  }

  function isEditableElement(el: EventTarget | null): boolean {
    if (!el || !(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
    if (el.isContentEditable) return true;
    const role = el.getAttribute("role");
    if (role === "textbox" || role === "searchbox" || role === "combobox") {
      return true;
    }
    return false;
  }

  function isEditableTarget(event: KeyboardEvent): boolean {
    if (typeof event.composedPath === "function") {
      for (const node of event.composedPath()) {
        if (isEditableElement(node)) return true;
      }
    }
    if (isEditableElement(event.target)) return true;
    if (isEditableElement(document.activeElement)) return true;
    return false;
  }

  function hasActivePlayer(): boolean {
    const path = location.pathname;
    if (
      path.startsWith("/watch") ||
      path.startsWith("/shorts") ||
      path.startsWith("/live") ||
      path.startsWith("/embed")
    ) {
      return true;
    }
    if (document.querySelector("ytd-miniplayer[active]")) {
      return true;
    }
    const video = document.querySelector<HTMLVideoElement>("#movie_player video");
    if (video && !video.paused && video.readyState > 0) {
      return true;
    }
    return false;
  }

  function markSuppressed(code: string): void {
    if (!code) return;
    const prevTimer = suppressedCodes.get(code);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => suppressedCodes.delete(code), 1500);
    suppressedCodes.set(code, timer);
  }

  function clearSuppressed(code: string): void {
    const timer = suppressedCodes.get(code);
    if (timer) clearTimeout(timer);
    suppressedCodes.delete(code);
  }

  function blockEvent(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (!config.enabled) return;
    if (!event.isTrusted || event.isComposing) return;
    if (isEditableTarget(event)) return;

    const key = serializeKeyEvent(event);
    if (!key) return;

    const action = keyToAction.get(key);
    if (!action) return;

    if (!action.globalPage && !hasActivePlayer()) {
      return;
    }

    blockEvent(event);
    markSuppressed(event.code);

    if (action.noRepeat && event.repeat) {
      return;
    }

    const detail: KeybindExecuteDetail = {
      actionId: action.id,
      volumeStep: config.volumeStep,
      showOsd: config.showOsd,
    };
    window.dispatchEvent(new CustomEvent<KeybindExecuteDetail>(EVENT_NAME, { detail }));
  }

  function handleKeyPress(event: KeyboardEvent): void {
    if (!config.enabled || !event.isTrusted) return;
    if (suppressedCodes.has(event.code)) {
      blockEvent(event);
    }
  }

  function handleKeyUp(event: KeyboardEvent): void {
    if (!config.enabled || !event.isTrusted) return;
    if (suppressedCodes.has(event.code)) {
      blockEvent(event);
      clearSuppressed(event.code);
    }
  }

  window.addEventListener("keydown", handleKeyDown, { capture: true });
  window.addEventListener("keypress", handleKeyPress, { capture: true });
  window.addEventListener("keyup", handleKeyUp, { capture: true });

  rebuildKeyMap();

  globalScope.YTSuiteModules = globalScope.YTSuiteModules || {};
  globalScope.YTSuiteModules.keybindings = {
    apply(nextConfig: KeybindingsConfig): void {
      config = mergeSubConfig("keybindings", nextConfig);
      rebuildKeyMap();
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
