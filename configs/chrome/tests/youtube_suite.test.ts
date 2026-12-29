import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import "../youtube-suite/src/shared/config.ts";
import "../youtube-suite/src/main/logarithmic_volume.ts";
import "../youtube-suite/src/modules/inline_controls.ts";

const EXT_DIR = path.resolve(import.meta.dirname, "../youtube-suite");

const configMod = globalThis.YTSuiteConfig;
const logVolMod = globalThis.__ytSuiteLogVolApi!;
const inlineMod = globalThis.__ytSuiteInlineControlsApi!;

interface ManifestContentScript {
  js?: string[];
  css?: string[];
}

interface ManifestJson {
  manifest_version: number;
  name: string;
  action: {
    default_popup: string;
  };
  content_scripts: ManifestContentScript[];
}

test("manifest and all referenced icons/assets exist and are valid", () => {
  const manifestPath = path.join(EXT_DIR, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ManifestJson;

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "YouTube Suite");
  assert.ok(fs.existsSync(path.join(EXT_DIR, manifest.action.default_popup)));
  assert.ok(fs.existsSync(path.join(EXT_DIR, "icons/icon.svg")));

  for (const cs of manifest.content_scripts) {
    for (const js of cs.js || []) {
      assert.ok(js.startsWith("dist/"), `Expected compiled dist/ path, got: ${js}`);
      const srcTs = path.join(EXT_DIR, js.replace(/^dist\//, "src/").replace(/\.js$/, ".ts"));
      assert.ok(fs.existsSync(srcTs), `Missing TS source: ${srcTs}`);
    }
    for (const css of cs.css || []) {
      assert.ok(fs.existsSync(path.join(EXT_DIR, css)), `Missing CSS: ${css}`);
    }
  }

  assert.equal(configMod.SUB_EXTENSIONS.length, 5);
  for (const sub of configMod.SUB_EXTENSIONS) {
    const iconPath = path.join(EXT_DIR, sub.icon);
    assert.ok(fs.existsSync(iconPath), `Missing sub-extension icon: ${sub.icon}`);
    const svg = fs.readFileSync(iconPath, "utf8");
    assert.match(svg, /^<svg\b[^>]*viewBox="0 0 128 128"/);
    assert.match(svg, /<\/svg>\s*$/);
  }
});

test("config defaults and merging sanitize invalid inputs", () => {
  const defaults = configMod.getDefaultConfig();
  assert.equal(defaults.classicFont.enabled, true);
  assert.equal(defaults.inlineControls.continuousGradient, true);
  assert.equal(defaults.contentBlocker.blockShorts, true);
  assert.equal(defaults.contentBlocker.blockPlayables, true);
  assert.equal(defaults.logarithmicVolume.dynamicRangeDb, 40);
  assert.equal(defaults.keybindings.volumeStep, 5);

  const merged = configMod.mergeConfig({
    classicFont: { fontPreset: "invalid-font", excludeCaptions: false },
    contentBlocker: { shortsRedirect: "watch", blockPlayables: false },
    logarithmicVolume: { dynamicRangeDb: 999 },
    keybindings: { volumeStep: -5, bindings: { playPause: ["p"] } },
  });

  assert.equal(merged.classicFont.fontPreset, "roboto");
  assert.equal(merged.classicFont.excludeCaptions, false);
  assert.equal(merged.contentBlocker.shortsRedirect, "watch");
  assert.equal(merged.contentBlocker.blockPlayables, false);
  assert.equal(merged.logarithmicVolume.dynamicRangeDb, 40);
  assert.equal(merged.keybindings.volumeStep, 5);
  assert.deepEqual(merged.keybindings.bindings.playPause, ["p"]);
  assert.deepEqual(merged.keybindings.bindings.volumeUp, ["ArrowUp"]);
});

test("logarithmic volume math: boundaries, monotonicity, and invertibility", () => {
  for (const db of [30, 40, 50, 60]) {
    assert.equal(configMod.linearToLogGain(0, db), 0);
    assert.equal(configMod.linearToLogGain(1, db), 1);
    assert.equal(configMod.linearToLogGain(-0.5, db), 0);
    assert.equal(configMod.linearToLogGain(1.5, db), 1);

    let prev = 0;
    for (let i = 1; i <= 20; i += 1) {
      const x = i / 20;
      const g = configMod.linearToLogGain(x, db);
      assert.ok(g > prev, `Expected monotonic increase at x=${x} for ${db}dB`);
      assert.ok(g <= x + 1e-12, `Expected log curve <= linear at x=${x}`);
      const inv = configMod.logGainToLinear(g, db);
      assert.ok(Math.abs(inv - x) < 1e-9, `Expected round-trip at x=${x}`);
      prev = g;
    }
  }

  const mid = configMod.linearToLogGain(0.5, 40);
  assert.ok(Math.abs(mid - 9 / 99) < 1e-9);
});

test("logarithmic volume prototype hook integrates with controls and loudness normalization", async () => {
  interface FakePlayer {
    getVolume: () => number;
  }

  class FakeMediaElement {
    private _nativeVolume = 1;
    private _player: FakePlayer;

    constructor(player: FakePlayer) {
      this._player = player;
    }

    closest(selector: string): FakePlayer | null {
      return selector === ".html5-video-player" ? this._player : null;
    }

    get volume(): number {
      return this._nativeVolume;
    }

    set volume(v: number) {
      if (!Number.isFinite(Number(v)) || v < 0 || v > 1) {
        throw new RangeError("Failed to set the 'volume' property");
      }
      this._nativeVolume = Number(v);
    }
  }

  const listeners = new Map<
    string,
    (event: { detail?: Partial<SuiteConfigBroadcastDetail> }) => void
  >();
  const fakeWin: EventListenerHostLike = {
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
  };

  let playerVol = 50;
  const fakePlayer: FakePlayer = { getVolume: () => playerVol };
  const video = new FakeMediaElement(fakePlayer);
  const fakeDoc: DocumentQueryLike = { querySelectorAll: () => [video] };

  const hook = logVolMod.installHook(FakeMediaElement, fakeDoc, fakeWin);
  assert.ok(hook);

  video.volume = 0.5;
  assert.equal(video.volume, 0.5, "Getter must return logical volume so UI slider never snaps");
  assert.ok(
    Math.abs(hook.getActualVolume(video) - logVolMod.linearToLogGain(0.5, 40)) < 1e-9
  );

  video.volume = 0.3;
  assert.equal(video.volume, 0.3);
  const expectedNorm = 0.6 * logVolMod.linearToLogGain(0.5, 40);
  assert.ok(Math.abs(hook.getActualVolume(video) - expectedNorm) < 1e-9);

  playerVol = 80;
  video.volume = 0.5;
  playerVol = 50;
  await Promise.resolve();
  assert.ok(
    Math.abs(hook.getActualVolume(video) - logVolMod.linearToLogGain(0.5, 40)) < 1e-9
  );

  listeners.get("yt-suite:config")?.({
    detail: {
      logarithmicVolume: { enabled: true, dynamicRangeDb: 60, preserveNormalization: true },
    },
  });
  assert.equal(video.volume, 0.5);
  assert.ok(
    Math.abs(hook.getActualVolume(video) - logVolMod.linearToLogGain(0.5, 60)) < 1e-9
  );

  listeners.get("yt-suite:config")?.({
    detail: {
      logarithmicVolume: { enabled: false, dynamicRangeDb: 60, preserveNormalization: true },
    },
  });
  assert.equal(video.volume, 0.5);
  assert.equal(hook.getActualVolume(video), 0.5);

  assert.throws(() => {
    video.volume = 1.5;
  }, RangeError);
  assert.throws(() => {
    video.volume = -0.1;
  }, RangeError);
});

test("timeline gradient parser and slicer produce continuous gradient across chapter fragments", () => {
  const ytGradient = "linear-gradient(to right, rgb(255, 0, 51) 80%, rgb(255, 39, 145) 100%)";
  const parsed = inlineMod.parseLinearGradient(ytGradient);
  assert.ok(parsed);
  assert.equal(parsed.direction, "to right");
  assert.equal(parsed.stops.length, 2);
  assert.equal(parsed.stops[0].pos, 0.8);
  assert.equal(parsed.stops[1].pos, 1.0);

  const ch1 = inlineMod.sliceLinearGradient(parsed, 0 / 0.45, 0.2 / 0.45);
  assert.equal(ch1, "linear-gradient(to right, rgb(255, 0, 51) 0%, rgb(255, 0, 51) 100%)");

  const ch2 = inlineMod.sliceLinearGradient(parsed, 0.2 / 0.45, 0.4 / 0.45);
  const ch3 = inlineMod.sliceLinearGradient(parsed, 0.4 / 0.45, 1.0);
  assert.ok(ch2 && ch3);

  const ch2EndColor = ch2.match(/rgb\([^)]+\)(?=\s*100%\))/)?.[0];
  const ch3StartColor = ch3.match(/rgb\([^)]+\)(?=\s*0%,)/)?.[0];
  assert.ok(ch2EndColor && ch3StartColor);
  assert.equal(ch2EndColor, ch3StartColor);
  assert.ok(ch3.includes("rgb(255, 39, 145) 100%"));
  assert.ok(ch2.includes("rgb(255, 0, 51) 80%"));

  assert.equal(inlineMod.parseScaleX("scaleX(0.42)"), 0.42);
  assert.equal(inlineMod.parseScaleX("matrix(0.75, 0, 0, 1, 0, 0)"), 0.75);
});

test("Shorts and Playables URL blocker redirects according to settings", () => {
  const defaultCfg = configMod.getDefaultSubConfig("contentBlocker");
  assert.equal(configMod.resolveBlockedUrl("/shorts", "", defaultCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/shorts/", "", defaultCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/shorts/dQw4w9WgXcQ", "", defaultCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/playables", "", defaultCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/playables/angry-birds", "", defaultCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/watch", "?v=dQw4w9WgXcQ", defaultCfg), null);
  assert.equal(configMod.resolveBlockedUrl("/", "", defaultCfg), null);

  const watchRedirectCfg: ContentBlockerConfig = { ...defaultCfg, shortsRedirect: "watch" };
  assert.equal(
    configMod.resolveBlockedUrl("/shorts/dQw4w9WgXcQ", "?feature=share", watchRedirectCfg),
    "/watch?feature=share&v=dQw4w9WgXcQ"
  );
  assert.equal(configMod.resolveBlockedUrl("/shorts", "", watchRedirectCfg), "/");

  const disabledCfg: ContentBlockerConfig = { ...defaultCfg, enabled: false };
  assert.equal(configMod.resolveBlockedUrl("/shorts/abc", "", disabledCfg), null);
  assert.equal(configMod.resolveBlockedUrl("/playables", "", disabledCfg), null);

  const shortsOnlyCfg: ContentBlockerConfig = { ...defaultCfg, blockPlayables: false };
  assert.equal(configMod.resolveBlockedUrl("/shorts/abc", "", shortsOnlyCfg), "/");
  assert.equal(configMod.resolveBlockedUrl("/playables", "", shortsOnlyCfg), null);
});
