import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { findChrome } from "../scripts/chrome.ts";
import { SIZES, buildIcons, checkIcons, cleanIcons } from "../scripts/icons.ts";
import { extensionIdFromPem, packExtension } from "../scripts/install.ts";
import { ensureTsc, runTypeCheck } from "../scripts/typecheck.ts";

const CHROME_ROOT = path.resolve(import.meta.dirname, "..");
const SUITE_DIR = path.join(CHROME_ROOT, "youtube-suite");

test("extensionIdFromPem matches PKCS#1 and PKCS#8 RSA keys identically", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const digest = crypto.createHash("sha256").update(spkiDer).digest().subarray(0, 16);
  let expectedId = "";
  for (const byte of digest) {
    expectedId += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0xf));
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ext-id-test-"));
  try {
    const pkcs8Path = path.join(tmp, "pkcs8.pem");
    const pkcs1Path = path.join(tmp, "pkcs1.pem");
    fs.writeFileSync(pkcs8Path, privateKey.export({ type: "pkcs8", format: "pem" }));
    fs.writeFileSync(pkcs1Path, privateKey.export({ type: "pkcs1", format: "pem" }));

    const id8 = extensionIdFromPem(pkcs8Path);
    const id1 = extensionIdFromPem(pkcs1Path);
    assert.match(id8, /^[a-p]{32}$/);
    assert.equal(id8, expectedId);
    assert.equal(id1, expectedId);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildIcons renders valid RGBA PNGs at all required sizes via headless Chrome CDP", async () => {
  const chromeBin = findChrome();
  assert.ok(chromeBin, "Chrome binary must be available for CDP icon rendering");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "icon-build-test-"));
  try {
    const iconsDir = path.join(tmp, "icons");
    fs.mkdirSync(iconsDir, { recursive: true });
    fs.copyFileSync(
      path.join(SUITE_DIR, "icons", "icon.svg"),
      path.join(iconsDir, "icon.svg")
    );

    assert.equal(checkIcons(tmp), false);
    await buildIcons(tmp, { chromeBin });
    assert.equal(checkIcons(tmp), true);

    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const size of SIZES) {
      const buf = fs.readFileSync(path.join(iconsDir, `icon${size}.png`));
      assert.ok(buf.subarray(0, 8).equals(pngSig), `icon${size}.png must have PNG header`);
      assert.equal(buf.readUInt32BE(16), size, `icon${size}.png width`);
      assert.equal(buf.readUInt32BE(20), size, `icon${size}.png height`);
      assert.equal(buf[25], 6, `icon${size}.png must be RGBA (colorType 6)`);
    }

    cleanIcons(tmp);
    assert.equal(checkIcons(tmp), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("type-checker rejects invalid TypeScript before emit", () => {
  const tscBin = ensureTsc({ autoInstall: false });
  assert.ok(tscBin, "Local tsc binary must exist");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-fail-test-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: true },
        include: ["bad.ts"],
      })
    );
    fs.writeFileSync(path.join(tmp, "bad.ts"), 'const n: number = "not-a-number";\n');

    const res = spawnSync(tscBin, ["-p", path.join(tmp, "tsconfig.json"), "--noEmit"], {
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    assert.notEqual(res.status, 0, "Expected tsc to reject type error");
    assert.match(res.stdout + res.stderr, /TS2322/);
    assert.equal(runTypeCheck(path.join(CHROME_ROOT, "tsconfig.json"), { emit: false, tscBin }), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("build.ts CLI clean, type-check, compile src->dist, icon build, and CRX3 pack work end-to-end", () => {
  const buildScript = path.join(CHROME_ROOT, "build.ts");

  let res = spawnSync(process.execPath, [buildScript, "--clean"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(path.join(SUITE_DIR, "dist")), false);

  res = spawnSync(process.execPath, [buildScript, "--check"], { encoding: "utf8" });
  assert.equal(res.status, 1, "Expected --check to fail right after --clean");

  res = spawnSync(process.execPath, [buildScript], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /compiled youtube-suite TypeScript -> dist\//);
  assert.match(res.stdout, /built youtube-suite icons \(16px, 32px, 48px, 128px\)/);

  res = spawnSync(process.execPath, [buildScript, "--check"], { encoding: "utf8" });
  assert.equal(res.status, 0, "Expected --check to pass after build");

  // Verify compiled extension scripts remain strict classic scripts (no ES module syntax)
  for (const rel of ["shared/config.js", "popup/popup.js", "content_main.js"]) {
    const js = fs.readFileSync(path.join(SUITE_DIR, "dist", rel), "utf8");
    assert.ok(js.startsWith('"use strict";'), `Expected ${rel} to emit "use strict";`);
    assert.doesNotMatch(js, /^\s*(import|export)\b/m, `Expected ${rel} to be a classic script`);
  }

  const chromeBin = findChrome();
  assert.ok(chromeBin);
  const { extId, version, crxPath } = packExtension(chromeBin, SUITE_DIR);
  assert.match(extId, /^[a-p]{32}$/);
  assert.equal(version, "1.0.0");
  assert.ok(fs.existsSync(crxPath));

  const crxBytes = fs.readFileSync(crxPath);
  assert.equal(crxBytes.subarray(0, 4).toString("ascii"), "Cr24");

  // Verify zip payload inside CRX includes compiled dist/*.js and excludes src/ and tsconfig.json
  const zipStr = crxBytes.toString("latin1");
  assert.ok(zipStr.includes("dist/shared/config.js"), "CRX must contain dist/shared/config.js");
  assert.ok(zipStr.includes("dist/popup/popup.js"), "CRX must contain dist/popup/popup.js");
  assert.ok(zipStr.includes("dist/content_main.js"), "CRX must contain dist/content_main.js");
  assert.ok(!zipStr.includes("src/content_main.ts"), "CRX must exclude src/*.ts");
  assert.ok(!zipStr.includes("tsconfig.json"), "CRX must exclude tsconfig.json");
});
