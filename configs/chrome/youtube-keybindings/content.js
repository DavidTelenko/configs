(() => {
  const { ACTIONS, mergeBindings, mergeSettings, serializeKeyEvent } =
    window.YTKeybinds;

  const EVENT_NAME = "yt-custom-keybinds:execute";
  const ACTION_MAP = new Map(ACTIONS.map((a) => [a.id, a]));

  let settings = mergeSettings(null);
  let bindings = mergeBindings(null);
  let keyToAction = new Map();

  // Track suppressed key codes so matching keypress/keyup are also blocked
  const suppressedCodes = new Map();

  function rebuildKeyMap() {
    const map = new Map();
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

  function loadConfig() {
    chrome.storage.sync.get(["bindings", "settings"], (data) => {
      if (chrome.runtime.lastError) return;
      bindings = mergeBindings(data.bindings);
      settings = mergeSettings(data.settings);
      rebuildKeyMap();
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync") return;
    if (changes.bindings) {
      bindings = mergeBindings(changes.bindings.newValue);
      rebuildKeyMap();
    }
    if (changes.settings) {
      settings = mergeSettings(changes.settings.newValue);
    }
  });

  function isEditableElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
    if (el.isContentEditable) return true;
    const role = el.getAttribute && el.getAttribute("role");
    if (role === "textbox" || role === "searchbox" || role === "combobox") {
      return true;
    }
    return false;
  }

  function isEditableTarget(event) {
    if (typeof event.composedPath === "function") {
      for (const node of event.composedPath()) {
        if (isEditableElement(node)) return true;
      }
    }
    if (isEditableElement(event.target)) return true;
    if (isEditableElement(document.activeElement)) return true;
    return false;
  }

  function hasActivePlayer() {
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
    const video = document.querySelector("#movie_player video");
    if (video && !video.paused && video.readyState > 0) {
      return true;
    }
    return false;
  }

  function markSuppressed(code) {
    if (!code) return;
    const prevTimer = suppressedCodes.get(code);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => suppressedCodes.delete(code), 1500);
    suppressedCodes.set(code, timer);
  }

  function clearSuppressed(code) {
    const timer = suppressedCodes.get(code);
    if (timer) clearTimeout(timer);
    suppressedCodes.delete(code);
  }

  function blockEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function handleKeyDown(event) {
    if (!settings.enabled) return;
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

    window.dispatchEvent(
      new CustomEvent(EVENT_NAME, {
        detail: {
          actionId: action.id,
          volumeStep: settings.volumeStep,
          showOsd: settings.showOsd
        }
      })
    );
  }

  function handleKeyPress(event) {
    if (!settings.enabled || !event.isTrusted) return;
    if (suppressedCodes.has(event.code)) {
      blockEvent(event);
    }
  }

  function handleKeyUp(event) {
    if (!settings.enabled || !event.isTrusted) return;
    if (suppressedCodes.has(event.code)) {
      blockEvent(event);
      clearSuppressed(event.code);
    }
  }

  window.addEventListener("keydown", handleKeyDown, { capture: true });
  window.addEventListener("keypress", handleKeyPress, { capture: true });
  window.addEventListener("keyup", handleKeyUp, { capture: true });

  rebuildKeyMap();
  loadConfig();
})();
