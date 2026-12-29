(() => {
  const {
    STORAGE_KEYS,
    SUB_EXTENSIONS,
    CATEGORIES,
    ACTIONS,
    getDefaultSubConfig,
    getDefaultConfig,
    mergeConfig,
    serializeKeyEvent,
    formatBinding,
    linearToLogGain,
    gainToDb,
  } = window.YTSuiteConfig;

  interface RecordingState {
    actionId: string;
    index: number;
  }

  interface ToggleRowOptions {
    label: string;
    description?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
  }

  interface SelectOption {
    value: string | number;
    label: string;
  }

  interface SelectRowOptions {
    label: string;
    description?: string;
    value: string | number;
    options: readonly SelectOption[];
    onChange: (value: string) => void;
  }

  const ACTION_MAP = new Map<string, KeybindingAction>(ACTIONS.map((a) => [a.id, a]));
  const SUB_MAP = new Map<SubExtensionId, SubExtensionMeta>(
    SUB_EXTENSIONS.map((s) => [s.id, s])
  );

  const headerEl = document.getElementById("app-header") as HTMLElement;
  const quickNavEl = document.getElementById("quick-nav") as HTMLElement;
  const mainEl = document.getElementById("app-main") as HTMLElement;
  const statusTextEl = document.getElementById("status-text") as HTMLElement;
  const resetBtnEl = document.getElementById("reset-btn") as HTMLButtonElement;

  let config: YTSuiteConfig = getDefaultConfig();
  let activeView: SubExtensionId | null = null;
  let keybindSearch = "";
  let recording: RecordingState | null = null;
  let resetConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;

  function resolveIconUrl(relPath: string): string {
    if (
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      typeof chrome.runtime.getURL === "function"
    ) {
      return chrome.runtime.getURL(relPath);
    }
    return `../${relPath}`;
  }

  function defaultStatusMessage(): string {
    if (!activeView) {
      return "Click a sub-extension to configure its settings";
    }
    if (activeView === "keybindings") {
      return "Click a key to rebind, Esc to cancel";
    }
    return "Changes apply immediately to open YouTube tabs";
  }

  function setStatus(message: string, highlight = false): void {
    statusTextEl.textContent = message;
    statusTextEl.classList.toggle("highlight", highlight);
    if (statusTimer) clearTimeout(statusTimer);
    if (highlight) {
      statusTimer = setTimeout(() => {
        statusTextEl.textContent = defaultStatusMessage();
        statusTextEl.classList.remove("highlight");
      }, 2400);
    }
  }

  function clearResetConfirm(): void {
    if (resetConfirmTimer) {
      clearTimeout(resetConfirmTimer);
      resetConfirmTimer = null;
    }
    resetBtnEl.classList.remove("confirm");
    resetBtnEl.textContent = activeView ? "Reset defaults" : "Reset all";
  }

  function saveSubConfig(subId: SubExtensionId): void {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
      chrome.storage.sync.set({ [subId]: config[subId] });
    }
  }

  function saveAllConfig(): void {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
      chrome.storage.sync.set(config);
    }
  }

  function createSwitch(
    checked: boolean,
    title: string,
    onChange: (checked: boolean) => void
  ): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "switch";
    if (title) label.title = title;

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.addEventListener("change", () => onChange(input.checked));

    const slider = document.createElement("span");
    slider.className = "slider";

    label.appendChild(input);
    label.appendChild(slider);
    return label;
  }

  function createSection(titleText?: string): HTMLElement {
    const section = document.createElement("section");
    section.className = "settings-section";
    if (titleText) {
      const title = document.createElement("div");
      title.className = "section-title";
      title.textContent = titleText;
      section.appendChild(title);
    }
    return section;
  }

  function createToggleRow({
    label,
    description,
    checked,
    onChange,
  }: ToggleRowOptions): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "setting-row";

    const info = document.createElement("div");
    info.className = "setting-info";

    const lbl = document.createElement("span");
    lbl.className = "setting-label";
    lbl.textContent = label;
    info.appendChild(lbl);

    if (description) {
      const desc = document.createElement("span");
      desc.className = "setting-desc";
      desc.textContent = description;
      info.appendChild(desc);
    }

    row.appendChild(info);
    row.appendChild(createSwitch(checked, label, onChange));
    return row;
  }

  function createSelectRow({
    label,
    description,
    value,
    options,
    onChange,
  }: SelectRowOptions): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "setting-row";

    const info = document.createElement("div");
    info.className = "setting-info";

    const lbl = document.createElement("span");
    lbl.className = "setting-label";
    lbl.textContent = label;
    info.appendChild(lbl);

    if (description) {
      const desc = document.createElement("span");
      desc.className = "setting-desc";
      desc.textContent = description;
      info.appendChild(desc);
    }

    const select = document.createElement("select");
    select.className = "select-input";
    for (const opt of options) {
      const el = document.createElement("option");
      el.value = String(opt.value);
      el.textContent = opt.label;
      if (String(opt.value) === String(value)) {
        el.selected = true;
      }
      select.appendChild(el);
    }
    select.addEventListener("change", () => onChange(select.value));

    row.appendChild(info);
    row.appendChild(select);
    return row;
  }

  function navigateTo(viewId: SubExtensionId | null): void {
    recording = null;
    activeView = viewId;
    clearResetConfirm();
    setStatus(defaultStatusMessage());
    render();
    mainEl.scrollTop = 0;
  }

  function renderHeader(): void {
    headerEl.innerHTML = "";

    if (!activeView) {
      const left = document.createElement("div");
      left.className = "header-left";

      const icon = document.createElement("img");
      icon.className = "header-icon";
      icon.src = resolveIconUrl("icons/icon.svg");
      icon.alt = "YouTube Suite";

      const titleGroup = document.createElement("div");
      titleGroup.className = "title-group";

      const h1 = document.createElement("h1");
      h1.textContent = "YouTube Suite";

      const sub = document.createElement("span");
      sub.className = "subtitle";
      sub.textContent = "Modular YouTube sub-extensions";

      titleGroup.appendChild(h1);
      titleGroup.appendChild(sub);
      left.appendChild(icon);
      left.appendChild(titleGroup);

      const enabledCount = SUB_EXTENSIONS.filter((s) => config[s.id].enabled).length;
      const pill = document.createElement("span");
      pill.className = "active-pill";
      pill.textContent = `${enabledCount}/${SUB_EXTENSIONS.length} active`;

      headerEl.appendChild(left);
      headerEl.appendChild(pill);
      return;
    }

    const viewId = activeView;
    const meta = SUB_MAP.get(viewId)!;
    const subCfg = config[viewId];

    const left = document.createElement("div");
    left.className = "header-left";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "back-btn";
    backBtn.title = "Back to sub-extensions";
    backBtn.setAttribute("aria-label", "Back to sub-extensions");
    backBtn.textContent = "←";
    backBtn.addEventListener("click", () => navigateTo(null));

    const icon = document.createElement("img");
    icon.className = "header-icon";
    icon.src = resolveIconUrl(meta.icon);
    icon.alt = meta.name;

    const titleGroup = document.createElement("div");
    titleGroup.className = "title-group";

    const h1 = document.createElement("h1");
    h1.textContent = meta.name;

    const sub = document.createElement("span");
    sub.className = "subtitle";
    sub.textContent = meta.subtitle;

    titleGroup.appendChild(h1);
    titleGroup.appendChild(sub);
    left.appendChild(backBtn);
    left.appendChild(icon);
    left.appendChild(titleGroup);

    const toggle = createSwitch(
      subCfg.enabled,
      `Enable or disable ${meta.name}`,
      (checked) => {
        subCfg.enabled = checked;
        saveSubConfig(viewId);
        render();
        setStatus(`${meta.name} ${checked ? "enabled" : "disabled"}`, true);
      }
    );

    headerEl.appendChild(left);
    headerEl.appendChild(toggle);
  }

  function renderQuickNav(): void {
    if (!activeView) {
      quickNavEl.classList.add("hidden");
      quickNavEl.innerHTML = "";
      return;
    }

    quickNavEl.classList.remove("hidden");
    quickNavEl.innerHTML = "";

    for (const meta of SUB_EXTENSIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-nav-btn";
      if (meta.id === activeView) btn.classList.add("active");
      if (!config[meta.id].enabled) btn.classList.add("off");
      btn.title = meta.name;
      btn.setAttribute("aria-label", meta.name);

      const img = document.createElement("img");
      img.src = resolveIconUrl(meta.icon);
      img.alt = meta.name;

      const dot = document.createElement("span");
      dot.className = "quick-nav-dot";

      btn.appendChild(img);
      btn.appendChild(dot);
      btn.addEventListener("click", () => {
        if (activeView !== meta.id) {
          navigateTo(meta.id);
        }
      });

      quickNavEl.appendChild(btn);
    }
  }

  function renderOverview(): void {
    const list = document.createElement("div");
    list.className = "toolbar-list";

    for (const meta of SUB_EXTENSIONS) {
      const subCfg = config[meta.id];
      const card = document.createElement("div");
      card.className = "subext-card";
      if (!subCfg.enabled) card.classList.add("off");
      card.setAttribute("role", "button");
      card.tabIndex = 0;

      const icon = document.createElement("img");
      icon.className = "subext-icon";
      icon.src = resolveIconUrl(meta.icon);
      icon.alt = meta.name;

      const info = document.createElement("div");
      info.className = "subext-info";

      const title = document.createElement("div");
      title.className = "subext-title";
      title.textContent = meta.name;

      const desc = document.createElement("div");
      desc.className = "subext-desc";
      desc.textContent = meta.shortDescription;

      info.appendChild(title);
      info.appendChild(desc);

      const actions = document.createElement("div");
      actions.className = "subext-actions";

      const toggle = createSwitch(
        subCfg.enabled,
        `Enable or disable ${meta.name}`,
        (checked) => {
          subCfg.enabled = checked;
          saveSubConfig(meta.id);
          render();
          setStatus(`${meta.name} ${checked ? "enabled" : "disabled"}`, true);
        }
      );
      toggle.addEventListener("click", (e) => e.stopPropagation());

      const chevron = document.createElement("span");
      chevron.className = "chevron";
      chevron.textContent = "›";
      chevron.setAttribute("aria-hidden", "true");

      actions.appendChild(toggle);
      actions.appendChild(chevron);

      card.appendChild(icon);
      card.appendChild(info);
      card.appendChild(actions);

      card.addEventListener("click", () => navigateTo(meta.id));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          navigateTo(meta.id);
        }
      });

      list.appendChild(card);
    }

    mainEl.appendChild(list);
  }

  function renderClassicFontPanel(panel: HTMLElement): void {
    const cfg = config.classicFont;

    const typoSec = createSection("Typography");
    typoSec.appendChild(
      createSelectRow({
        label: "Font family",
        description: "Font applied across YouTube UI elements",
        value: cfg.fontPreset,
        options: [
          { value: "roboto", label: "Classic Roboto" },
          { value: "system", label: "System UI" },
          { value: "inter", label: "Inter" },
        ],
        onChange: (val) => {
          cfg.fontPreset = val as FontPresetId;
          saveSubConfig("classicFont");
          setStatus("Font family updated", true);
        },
      })
    );
    panel.appendChild(typoSec);

    const exSec = createSection("Exclusions");
    exSec.appendChild(
      createToggleRow({
        label: "Exclude video captions",
        description: "Preserve custom subtitle & closed caption fonts",
        checked: cfg.excludeCaptions,
        onChange: (checked) => {
          cfg.excludeCaptions = checked;
          saveSubConfig("classicFont");
          setStatus("Caption exclusion updated", true);
        },
      })
    );
    exSec.appendChild(
      createToggleRow({
        label: "Exclude code blocks",
        description: "Keep monospace font inside code & pre elements",
        checked: cfg.excludeCode,
        onChange: (checked) => {
          cfg.excludeCode = checked;
          saveSubConfig("classicFont");
          setStatus("Code exclusion updated", true);
        },
      })
    );
    panel.appendChild(exSec);
  }

  function renderInlineControlsPanel(panel: HTMLElement): void {
    const cfg = config.inlineControls;

    const layoutSec = createSection("Player Modes");
    layoutSec.appendChild(
      createToggleRow({
        label: "Default watch view",
        description: "Place controls below the video in standard view",
        checked: cfg.enableDefaultView,
        onChange: (checked) => {
          cfg.enableDefaultView = checked;
          saveSubConfig("inlineControls");
          setStatus("Default view setting updated", true);
        },
      })
    );
    layoutSec.appendChild(
      createToggleRow({
        label: "Theater mode",
        description: "Place controls below the video in theater mode",
        checked: cfg.enableTheaterView,
        onChange: (checked) => {
          cfg.enableTheaterView = checked;
          saveSubConfig("inlineControls");
          setStatus("Theater mode setting updated", true);
        },
      })
    );
    panel.appendChild(layoutSec);

    const timelineSec = createSection("Timeline & Progress Bar");
    timelineSec.appendChild(
      createToggleRow({
        label: "Continuous timeline gradient",
        description: "Span gradient across the whole timeline instead of per chapter",
        checked: cfg.continuousGradient,
        onChange: (checked) => {
          cfg.continuousGradient = checked;
          saveSubConfig("inlineControls");
          setStatus("Timeline gradient mode updated", true);
        },
      })
    );
    timelineSec.appendChild(
      createToggleRow({
        label: "Hide scrubber dot when idle",
        description: "Keep progress bar slim until hovered or dragged",
        checked: cfg.hideIdleScrubber,
        onChange: (checked) => {
          cfg.hideIdleScrubber = checked;
          saveSubConfig("inlineControls");
          setStatus("Idle scrubber setting updated", true);
        },
      })
    );
    panel.appendChild(timelineSec);
  }

  function renderContentBlockerPanel(panel: HTMLElement): void {
    const cfg = config.contentBlocker;

    const shortsSec = createSection("YouTube Shorts");
    shortsSec.appendChild(
      createToggleRow({
        label: "Block YouTube Shorts",
        description: "Hide Shorts shelves, feed items, search results, tabs & sidebar",
        checked: cfg.blockShorts,
        onChange: (checked) => {
          cfg.blockShorts = checked;
          saveSubConfig("contentBlocker");
          setStatus(`Shorts blocking ${checked ? "enabled" : "disabled"}`, true);
        },
      })
    );
    shortsSec.appendChild(
      createSelectRow({
        label: "When opening a Short URL",
        description: "Behavior when navigating directly to /shorts/...",
        value: cfg.shortsRedirect,
        options: [
          { value: "home", label: "Redirect to Home" },
          { value: "watch", label: "Open in normal player" },
        ],
        onChange: (val) => {
          cfg.shortsRedirect = val === "watch" ? "watch" : "home";
          saveSubConfig("contentBlocker");
          setStatus("Shorts URL redirect updated", true);
        },
      })
    );
    panel.appendChild(shortsSec);

    const playablesSec = createSection("YouTube Playables");
    playablesSec.appendChild(
      createToggleRow({
        label: "Block YouTube Playables",
        description: "Hide Playables shelves, game cards, sidebar & block /playables",
        checked: cfg.blockPlayables,
        onChange: (checked) => {
          cfg.blockPlayables = checked;
          saveSubConfig("contentBlocker");
          setStatus(`Playables blocking ${checked ? "enabled" : "disabled"}`, true);
        },
      })
    );
    panel.appendChild(playablesSec);
  }

  function buildCurveSvg(dynamicRangeDb: number): SVGSVGElement {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 320 92");
    svg.setAttribute("class", "curve-svg");

    const padL = 10;
    const padR = 10;
    const padT = 8;
    const padB = 12;
    const w = 320 - padL - padR;
    const h = 92 - padT - padB;

    for (const frac of [0.25, 0.5, 0.75, 1]) {
      const y = padT + h * (1 - frac);
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", String(padL));
      line.setAttribute("x2", String(padL + w));
      line.setAttribute("y1", y.toFixed(1));
      line.setAttribute("y2", y.toFixed(1));
      line.setAttribute("stroke", "#2e2e36");
      line.setAttribute("stroke-width", "1");
      svg.appendChild(line);
    }

    const linear = document.createElementNS(svgNS, "line");
    linear.setAttribute("x1", String(padL));
    linear.setAttribute("y1", String(padT + h));
    linear.setAttribute("x2", String(padL + w));
    linear.setAttribute("y2", String(padT));
    linear.setAttribute("stroke", "#5a5a68");
    linear.setAttribute("stroke-width", "1.2");
    linear.setAttribute("stroke-dasharray", "4 4");
    svg.appendChild(linear);

    const points: string[] = [];
    const steps = 40;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const g = linearToLogGain(t, dynamicRangeDb);
      const x = padL + t * w;
      const y = padT + (1 - g) * h;
      points.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`);
    }

    const pathEl = document.createElementNS(svgNS, "path");
    pathEl.setAttribute("d", points.join(" "));
    pathEl.setAttribute("fill", "none");
    pathEl.setAttribute("stroke", "#ff4e45");
    pathEl.setAttribute("stroke-width", "2.4");
    pathEl.setAttribute("stroke-linecap", "round");
    svg.appendChild(pathEl);

    for (const sample of [0.25, 0.5, 0.75]) {
      const g = linearToLogGain(sample, dynamicRangeDb);
      const dot = document.createElementNS(svgNS, "circle");
      dot.setAttribute("cx", (padL + sample * w).toFixed(1));
      dot.setAttribute("cy", (padT + (1 - g) * h).toFixed(1));
      dot.setAttribute("r", "3.2");
      dot.setAttribute("fill", "#ffffff");
      dot.setAttribute("stroke", "#ff4e45");
      dot.setAttribute("stroke-width", "1.6");
      svg.appendChild(dot);
    }

    return svg;
  }

  function renderLogarithmicVolumePanel(panel: HTMLElement): void {
    const cfg = config.logarithmicVolume;

    const curveSec = createSection("Response Curve");
    curveSec.appendChild(
      createSelectRow({
        label: "Dynamic range",
        description: "Controls curve steepness across the volume slider",
        value: cfg.dynamicRangeDb,
        options: [
          { value: 30, label: "30 dB (Gentle)" },
          { value: 40, label: "40 dB (Balanced)" },
          { value: 50, label: "50 dB (Deep)" },
          { value: 60, label: "60 dB (Wide)" },
        ],
        onChange: (val) => {
          cfg.dynamicRangeDb = Number(val) || 40;
          saveSubConfig("logarithmicVolume");
          render();
          setStatus(`Dynamic range set to ${cfg.dynamicRangeDb} dB`, true);
        },
      })
    );
    curveSec.appendChild(
      createToggleRow({
        label: "Preserve loudness normalization",
        description: "Respect YouTube's per-video Stable Volume / loudness scaling",
        checked: cfg.preserveNormalization,
        onChange: (checked) => {
          cfg.preserveNormalization = checked;
          saveSubConfig("logarithmicVolume");
          setStatus("Loudness normalization setting updated", true);
        },
      })
    );
    panel.appendChild(curveSec);

    const previewSec = createSection("Curve Preview (Log vs Linear)");
    const card = document.createElement("div");
    card.className = "curve-card";
    card.appendChild(buildCurveSvg(cfg.dynamicRangeDb));

    const samples = document.createElement("div");
    samples.className = "curve-samples";
    for (const sliderPct of [25, 50, 75]) {
      const gain = linearToLogGain(sliderPct / 100, cfg.dynamicRangeDb);
      const db = gainToDb(gain);
      const box = document.createElement("div");
      box.className = "curve-sample";

      const top = document.createElement("span");
      top.className = "curve-sample-slider";
      top.textContent = `Slider ${sliderPct}%`;

      const val = document.createElement("span");
      val.className = "curve-sample-val";
      val.textContent = `${db.toFixed(1)} dB`;

      box.appendChild(top);
      box.appendChild(val);
      samples.appendChild(box);
    }

    card.appendChild(samples);
    previewSec.appendChild(card);
    panel.appendChild(previewSec);
  }

  function startRecording(actionId: string, index: number): void {
    recording = { actionId, index };
    setStatus("Press any key combination (Esc to cancel)...");
    render();
  }

  function stopRecording(): void {
    if (!recording) return;
    recording = null;
    setStatus(defaultStatusMessage());
    render();
  }

  function assignKey(actionId: string, index: number, key: string): void {
    const bindings = config.keybindings.bindings;
    let movedFrom: string | null = null;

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
    saveSubConfig("keybindings");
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

  function removeKey(actionId: string, index: number): void {
    const bindings = config.keybindings.bindings;
    const current = [...(bindings[actionId] || [])];
    current.splice(index, 1);
    bindings[actionId] = current;
    saveSubConfig("keybindings");
    render();
    setStatus("Key removed", true);
  }

  function renderKeybindingsList(host: HTMLElement): void {
    host.innerHTML = "";
    const bindings = config.keybindings.bindings;
    const query = keybindSearch.trim().toLowerCase();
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

      const section = createSection(category.label);
      section.style.marginTop = "8px";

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
          addBtn.title = keys.length === 0 ? "Assign a key" : "Add another key";
          addBtn.addEventListener("click", () => startRecording(action.id, -1));
          keysContainer.appendChild(addBtn);
        }

        row.appendChild(keysContainer);
        section.appendChild(row);
      }

      host.appendChild(section);
    }

    if (totalShown === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No matching actions found.";
      host.appendChild(empty);
    }
  }

  function renderKeybindingsPanel(panel: HTMLElement): void {
    const cfg = config.keybindings;

    const optsSec = createSection("Behavior");
    optsSec.appendChild(
      createSelectRow({
        label: "Volume step",
        description: "Increment per volume key press (integrates with Logarithmic Volume)",
        value: cfg.volumeStep,
        options: [
          { value: 1, label: "1%" },
          { value: 2, label: "2%" },
          { value: 5, label: "5%" },
          { value: 10, label: "10%" },
        ],
        onChange: (val) => {
          cfg.volumeStep = Number(val) || 5;
          saveSubConfig("keybindings");
          setStatus(`Volume step set to ${cfg.volumeStep}%`, true);
        },
      })
    );
    optsSec.appendChild(
      createToggleRow({
        label: "On-screen indicator (OSD)",
        description: "Show floating feedback when triggering shortcuts",
        checked: cfg.showOsd,
        onChange: (checked) => {
          cfg.showOsd = checked;
          saveSubConfig("keybindings");
          setStatus(
            checked ? "On-screen indicator on" : "On-screen indicator off",
            true
          );
        },
      })
    );
    panel.appendChild(optsSec);

    const searchWrap = createSection("Shortcuts");
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "search-input";
    searchInput.placeholder = "Filter actions (e.g. volume, speed, seek)...";
    searchInput.autocomplete = "off";
    searchInput.value = keybindSearch;

    const listHost = document.createElement("div");
    searchInput.addEventListener("input", () => {
      keybindSearch = searchInput.value;
      renderKeybindingsList(listHost);
    });

    searchWrap.appendChild(searchInput);
    renderKeybindingsList(listHost);
    searchWrap.appendChild(listHost);
    panel.appendChild(searchWrap);
  }

  function render(): void {
    renderHeader();
    renderQuickNav();

    const prevScroll = mainEl.scrollTop;
    mainEl.innerHTML = "";

    if (!activeView) {
      renderOverview();
      return;
    }

    const panel = document.createElement("div");
    panel.className = "settings-panel";
    if (!config[activeView].enabled) {
      panel.classList.add("disabled");
    }

    switch (activeView) {
      case "classicFont":
        renderClassicFontPanel(panel);
        break;
      case "inlineControls":
        renderInlineControlsPanel(panel);
        break;
      case "keybindings":
        renderKeybindingsPanel(panel);
        break;
      case "contentBlocker":
        renderContentBlockerPanel(panel);
        break;
      case "logarithmicVolume":
        renderLogarithmicVolumePanel(panel);
        break;
    }

    mainEl.appendChild(panel);
    mainEl.scrollTop = prevScroll;
  }

  window.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (recording) {
        event.preventDefault();
        event.stopPropagation();

        if (event.key === "Escape") {
          stopRecording();
          return;
        }

        const serialized = serializeKeyEvent(event);
        if (!serialized) return;

        assignKey(recording.actionId, recording.index, serialized);
        return;
      }

      if (event.key === "Escape" && activeView) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== "INPUT" && activeTag !== "SELECT") {
          event.preventDefault();
          navigateTo(null);
        }
      }
    },
    { capture: true }
  );

  resetBtnEl.addEventListener("click", () => {
    if (!resetBtnEl.classList.contains("confirm")) {
      resetBtnEl.classList.add("confirm");
      resetBtnEl.textContent = "Confirm reset?";
      resetConfirmTimer = setTimeout(() => {
        clearResetConfirm();
      }, 3000);
      return;
    }

    clearResetConfirm();
    recording = null;

    if (activeView) {
      const viewId = activeView;
      switch (viewId) {
        case "classicFont":
          config.classicFont = getDefaultSubConfig("classicFont");
          break;
        case "inlineControls":
          config.inlineControls = getDefaultSubConfig("inlineControls");
          break;
        case "keybindings":
          config.keybindings = getDefaultSubConfig("keybindings");
          break;
        case "contentBlocker":
          config.contentBlocker = getDefaultSubConfig("contentBlocker");
          break;
        case "logarithmicVolume":
          config.logarithmicVolume = getDefaultSubConfig("logarithmicVolume");
          break;
      }
      saveSubConfig(viewId);
      const name = SUB_MAP.get(viewId)?.name || viewId;
      render();
      setStatus(`Reset ${name} to defaults`, true);
    } else {
      config = getDefaultConfig();
      saveAllConfig();
      render();
      setStatus("Reset all sub-extensions to defaults", true);
    }
  });

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get([...STORAGE_KEYS], (data) => {
      config = mergeConfig(data);
      setStatus(defaultStatusMessage());
      render();
    });
  } else {
    setStatus(defaultStatusMessage());
    render();
  }
})();
