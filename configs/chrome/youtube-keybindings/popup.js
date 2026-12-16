(() => {
  const {
    CATEGORIES,
    ACTIONS,
    getDefaultBindings,
    mergeBindings,
    mergeSettings,
    serializeKeyEvent,
    formatBinding
  } = window.YTKeybinds;

  const ACTION_MAP = new Map(ACTIONS.map((a) => [a.id, a]));

  const enabledToggle = document.getElementById("enabled-toggle");
  const searchInput = document.getElementById("search-input");
  const volumeStepSelect = document.getElementById("volume-step");
  const osdToggle = document.getElementById("osd-toggle");
  const actionsList = document.getElementById("actions-list");
  const statusText = document.getElementById("status-text");
  const resetBtn = document.getElementById("reset-btn");

  let bindings = getDefaultBindings();
  let settings = mergeSettings(null);
  let recording = null; // { actionId, index } (index === -1 means add new)
  let resetConfirmTimer = null;
  let statusTimer = null;

  function setStatus(message, highlight = false) {
    statusText.textContent = message;
    statusText.classList.toggle("highlight", highlight);
    if (statusTimer) clearTimeout(statusTimer);
    if (highlight) {
      statusTimer = setTimeout(() => {
        statusText.textContent = "Click a key to rebind, Esc to cancel";
        statusText.classList.remove("highlight");
      }, 2500);
    }
  }

  function saveState() {
    chrome.storage.sync.set({ bindings, settings });
  }

  function startRecording(actionId, index) {
    recording = { actionId, index };
    setStatus("Press any key combination (Esc to cancel)...");
    render();
  }

  function stopRecording() {
    if (!recording) return;
    recording = null;
    setStatus("Click a key to rebind, Esc to cancel");
    render();
  }

  function assignKey(actionId, index, key) {
    let movedFrom = null;

    // Remove conflicting key from any other action
    for (const [otherId, keys] of Object.entries(bindings)) {
      if (otherId === actionId) continue;
      const pos = keys.indexOf(key);
      if (pos !== -1) {
        keys.splice(pos, 1);
        movedFrom = ACTION_MAP.get(otherId)?.label || otherId;
      }
    }

    const current = [...(bindings[actionId] || [])];
    if (index === -1) {
      if (!current.includes(key)) {
        current.push(key);
      }
      bindings[actionId] = current;
    } else {
      current[index] = key;
      bindings[actionId] = Array.from(new Set(current));
    }
    recording = null;
    saveState();
    render();

    const targetLabel = ACTION_MAP.get(actionId)?.label || actionId;
    if (movedFrom) {
      setStatus(
        `Moved ${formatBinding(key)} from "${movedFrom}" to "${targetLabel}"`,
        true
      );
    } else {
      setStatus(`Bound ${formatBinding(key)} to "${targetLabel}"`, true);
    }
  }

  function removeKey(actionId, index) {
    const current = [...(bindings[actionId] || [])];
    current.splice(index, 1);
    bindings[actionId] = current;
    saveState();
    render();
    setStatus("Key removed", true);
  }

  function render() {
    actionsList.classList.toggle("disabled", !settings.enabled);
    const query = searchInput.value.trim().toLowerCase();
    actionsList.innerHTML = "";

    let totalShown = 0;

    for (const category of CATEGORIES) {
      const catActions = ACTIONS.filter((action) => {
        if (action.category !== category.id) return false;
        if (!query) return true;
        const keys = bindings[action.id] || [];
        return (
          action.label.toLowerCase().includes(query) ||
          category.label.toLowerCase().includes(query) ||
          keys.some((k) => k.toLowerCase().includes(query))
        );
      });

      if (catActions.length === 0) continue;
      totalShown += catActions.length;

      const section = document.createElement("section");
      section.className = "category";

      const title = document.createElement("div");
      title.className = "category-title";
      title.textContent = category.label;
      section.appendChild(title);

      for (const action of catActions) {
        const row = document.createElement("div");
        row.className = "action-row";

        const label = document.createElement("span");
        label.className = "action-label";
        label.textContent = action.label;
        row.appendChild(label);

        const keysContainer = document.createElement("div");
        keysContainer.className = "keys-container";

        const keys = bindings[action.id] || [];

        keys.forEach((key, idx) => {
          const isRec =
            recording &&
            recording.actionId === action.id &&
            recording.index === idx;

          if (isRec) {
            const recBtn = document.createElement("button");
            recBtn.type = "button";
            recBtn.className = "recording-btn";
            recBtn.textContent = "Press key...";
            recBtn.addEventListener("click", stopRecording);
            keysContainer.appendChild(recBtn);
            return;
          }

          const chip = document.createElement("span");
          chip.className = "key-chip";

          const keyBtn = document.createElement("button");
          keyBtn.type = "button";
          keyBtn.className = "key-btn";
          keyBtn.textContent = formatBinding(key);
          keyBtn.title = `Click to replace "${key}"`;
          keyBtn.addEventListener("click", () => startRecording(action.id, idx));

          const rmBtn = document.createElement("button");
          rmBtn.type = "button";
          rmBtn.className = "remove-btn";
          rmBtn.textContent = "×";
          rmBtn.title = "Remove keybinding";
          rmBtn.addEventListener("click", () => removeKey(action.id, idx));

          chip.appendChild(keyBtn);
          chip.appendChild(rmBtn);
          keysContainer.appendChild(chip);
        });

        const isAdding =
          recording &&
          recording.actionId === action.id &&
          recording.index === -1;

        if (isAdding) {
          const recBtn = document.createElement("button");
          recBtn.type = "button";
          recBtn.className = "recording-btn";
          recBtn.textContent = "Press key...";
          recBtn.addEventListener("click", stopRecording);
          keysContainer.appendChild(recBtn);
        } else {
          const addBtn = document.createElement("button");
          addBtn.type = "button";
          addBtn.className = "add-btn";
          addBtn.textContent = keys.length === 0 ? "Bind" : "+";
          addBtn.title =
            keys.length === 0 ? "Assign a key" : "Add another key";
          addBtn.addEventListener("click", () => startRecording(action.id, -1));
          keysContainer.appendChild(addBtn);
        }

        row.appendChild(keysContainer);
        section.appendChild(row);
      }

      actionsList.appendChild(section);
    }

    if (totalShown === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No matching actions found.";
      actionsList.appendChild(empty);
    }
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (!recording) return;

      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        stopRecording();
        return;
      }

      const serialized = serializeKeyEvent(event);
      if (!serialized) return;

      assignKey(recording.actionId, recording.index, serialized);
    },
    { capture: true }
  );

  enabledToggle.addEventListener("change", () => {
    settings.enabled = enabledToggle.checked;
    saveState();
    render();
    setStatus(settings.enabled ? "Enabled" : "Disabled", true);
  });

  volumeStepSelect.addEventListener("change", () => {
    settings.volumeStep = Number(volumeStepSelect.value) || 5;
    saveState();
    setStatus(`Volume step set to ${settings.volumeStep}%`, true);
  });

  osdToggle.addEventListener("change", () => {
    settings.showOsd = osdToggle.checked;
    saveState();
    setStatus(
      settings.showOsd ? "On-screen indicator on" : "On-screen indicator off",
      true
    );
  });

  searchInput.addEventListener("input", () => {
    render();
  });

  resetBtn.addEventListener("click", () => {
    if (!resetBtn.classList.contains("confirm")) {
      resetBtn.classList.add("confirm");
      resetBtn.textContent = "Confirm reset?";
      resetConfirmTimer = setTimeout(() => {
        resetBtn.classList.remove("confirm");
        resetBtn.textContent = "Reset defaults";
      }, 3000);
      return;
    }

    if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
    resetBtn.classList.remove("confirm");
    resetBtn.textContent = "Reset defaults";

    bindings = getDefaultBindings();
    settings = mergeSettings(null);
    recording = null;

    enabledToggle.checked = settings.enabled;
    volumeStepSelect.value = String(settings.volumeStep);
    osdToggle.checked = settings.showOsd;

    saveState();
    render();
    setStatus("Reset to defaults", true);
  });

  chrome.storage.sync.get(["bindings", "settings"], (data) => {
    bindings = mergeBindings(data.bindings);
    settings = mergeSettings(data.settings);

    enabledToggle.checked = settings.enabled;
    volumeStepSelect.value = String(settings.volumeStep);
    osdToggle.checked = settings.showOsd;

    render();
  });
})();
