/**
 * Pack Chrome extensions into CRX3 and install them where supported.
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findChrome } from "./chrome.ts";

const SELF_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF_PATH), "..");
export const BUILD_DIR = path.join(ROOT, ".build");
export const LINUX_EXT_DIR = "/opt/google/chrome/extensions";

const IGNORED_NAMES = new Set(["src", "tsconfig.json", "build.ts", "build.mjs"]);

export interface PackedExtension {
  extId: string;
  version: string;
  crxPath: string;
}

export interface InstallOptions {
  prune?: boolean;
}

interface ExternalExtensionDescriptor {
  external_crx?: unknown;
  external_version?: unknown;
}

interface ExtensionManifest {
  version: string;
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDir(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function extensionIdFromPem(pemPath: string): string {
  const pem = fs.readFileSync(pemPath, "utf8");
  const spki = crypto.createPublicKey(pem).export({ type: "spki", format: "der" });
  const digest = crypto.createHash("sha256").update(spki).digest().subarray(0, 16);
  let id = "";
  for (const byte of digest) {
    id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0xf));
  }
  return id;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function sourceMtimeMs(extDir: string): number {
  let latest = fs.statSync(SELF_PATH).mtimeMs;
  for (const file of walkFiles(extDir)) {
    if (path.extname(file) !== ".png") {
      const mtime = fs.statSync(file).mtimeMs;
      if (mtime > latest) latest = mtime;
    }
  }
  return latest;
}

function runPrivileged(cmd: string[]): void {
  const isRoot = typeof process.geteuid === "function" && process.geteuid() === 0;
  const [bin, ...args] = isRoot ? cmd : ["sudo", ...cmd];
  const res = spawnSync(bin, args, { stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

export function packExtension(chromeBin: string, extDir: string): PackedExtension {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const name = path.basename(extDir);
  const pemPath = path.join(BUILD_DIR, `${name}.pem`);
  const crxPath = path.join(BUILD_DIR, `${name}.crx`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `chrome-pack-${name}-`));
  try {
    const stage = path.join(tmp, name);
    fs.cpSync(extDir, stage, {
      recursive: true,
      filter: (src) => !IGNORED_NAMES.has(path.basename(src)),
    });

    const args = [`--pack-extension=${stage}`];
    if (isFile(pemPath)) {
      args.push(`--pack-extension-key=${pemPath}`);
    }

    const res = spawnSync(chromeBin, args, { encoding: "utf8" });
    const packedCrx = path.join(tmp, `${name}.crx`);
    const packedPem = path.join(tmp, `${name}.pem`);

    if (res.status !== 0 || !isFile(packedCrx)) {
      console.error(`error: failed to pack ${name}:\n${res.stderr || res.stdout || ""}`);
      process.exit(1);
    }

    fs.copyFileSync(packedCrx, crxPath);
    if (isFile(packedPem) && !isFile(pemPath)) {
      fs.copyFileSync(packedPem, pemPath);
      if (process.platform !== "win32") {
        fs.chmodSync(pemPath, 0o600);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const extId = extensionIdFromPem(pemPath);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extDir, "manifest.json"), "utf8")
  ) as ExtensionManifest;
  return { extId, version: manifest.version, crxPath };
}

function findStaleInstalled(expected: Map<string, string>, pruneAll = false): string[] {
  if (!isDir(LINUX_EXT_DIR)) return [];

  const stale: string[] = [];
  const targetCrxs = new Set(expected.values());
  const entries = fs.readdirSync(LINUX_EXT_DIR).sort();

  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const jsonFile = path.join(LINUX_EXT_DIR, name);
    let desc: ExternalExtensionDescriptor;
    try {
      desc = JSON.parse(fs.readFileSync(jsonFile, "utf8")) as ExternalExtensionDescriptor;
    } catch {
      continue;
    }
    if (!desc || typeof desc !== "object" || typeof desc.external_crx !== "string") {
      continue;
    }
    const crxPath = desc.external_crx;
    if (path.dirname(crxPath) !== LINUX_EXT_DIR) continue;

    const stem = path.basename(name, ".json");
    if (pruneAll) {
      if (expected.get(stem) !== crxPath) stale.push(jsonFile);
    } else if (targetCrxs.has(crxPath) && expected.get(stem) !== crxPath) {
      stale.push(jsonFile);
    }
  }

  if (pruneAll) {
    for (const name of entries) {
      if (!name.endsWith(".crx")) continue;
      const crxFile = path.join(LINUX_EXT_DIR, name);
      if (!targetCrxs.has(crxFile)) stale.push(crxFile);
    }
  }

  return stale;
}

function findStaleBuildArtifacts(extDirs: string[]): string[] {
  if (!isDir(BUILD_DIR)) return [];
  const validNames = new Set(extDirs.map((ext) => path.basename(ext)));
  const stale: string[] = [];

  for (const name of fs.readdirSync(BUILD_DIR)) {
    const full = path.join(BUILD_DIR, name);
    if (!isFile(full)) continue;
    const ext = path.extname(name);
    if (ext !== ".crx" && ext !== ".pem") continue;
    const stem = path.basename(name, ext);
    if (!validNames.has(stem)) stale.push(full);
  }
  return stale;
}

function pruneBuildDir(extDirs: string[]): void {
  for (const artifact of findStaleBuildArtifacts(extDirs)) {
    fs.rmSync(artifact, { force: true });
  }
}

function installLinux(chromeBin: string, extDirs: string[], prune: boolean): void {
  runPrivileged(["mkdir", "-p", LINUX_EXT_DIR]);

  const expected = new Map<string, string>();
  for (const extDir of extDirs) {
    const name = path.basename(extDir);
    const { extId, version, crxPath } = packExtension(chromeBin, extDir);
    const destCrx = path.join(LINUX_EXT_DIR, `${name}.crx`);
    const destJson = path.join(LINUX_EXT_DIR, `${extId}.json`);
    expected.set(extId, destCrx);

    const descriptor = `${JSON.stringify(
      { external_crx: destCrx, external_version: version },
      null,
      2
    )}\n`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-desc-"));
    const tmpJson = path.join(tmpDir, `${extId}.json`);
    try {
      fs.writeFileSync(tmpJson, descriptor, "utf8");
      runPrivileged(["install", "-m", "644", crxPath, destCrx]);
      runPrivileged(["install", "-m", "644", tmpJson, destJson]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    console.log(`installed ${name} (${extId} v${version}) -> ${LINUX_EXT_DIR}`);
  }

  const stale = findStaleInstalled(expected, prune);
  if (stale.length > 0) {
    runPrivileged(["rm", "-f", ...stale]);
    console.log(`removed ${stale.length} stale file(s) from ${LINUX_EXT_DIR}`);
  }

  if (prune) {
    pruneBuildDir(extDirs);
  }
}

function installManual(chromeBin: string, extDirs: string[], prune: boolean): void {
  for (const extDir of extDirs) {
    const name = path.basename(extDir);
    const { extId, version, crxPath } = packExtension(chromeBin, extDir);
    console.log(`packed ${name} (${extId} v${version}) -> ${crxPath}`);
  }

  if (prune) {
    pruneBuildDir(extDirs);
  }

  console.log(
    "\nChrome on this platform blocks silent installation of local .crx files.\n" +
      "Load these unpacked directories via chrome://extensions (Developer Mode):"
  );
  for (const extDir of extDirs) {
    console.log(`  ${extDir}`);
  }
}

export function installExtensions(
  extDirs: string[],
  options: InstallOptions = {}
): void {
  const { prune = true } = options;
  const chromeBin = findChrome();
  if (!chromeBin) {
    console.error("error: Chrome/Chromium binary not found; cannot pack extensions.");
    process.exit(1);
  }

  if (process.platform === "linux") {
    installLinux(chromeBin, extDirs, prune);
  } else {
    installManual(chromeBin, extDirs, prune);
  }
}

export function checkInstalled(
  extDirs: string[],
  options: InstallOptions = {}
): boolean {
  const { prune = true } = options;
  if (process.platform !== "linux") {
    for (const extDir of extDirs) {
      const name = path.basename(extDir);
      const pemPath = path.join(BUILD_DIR, `${name}.pem`);
      const crxPath = path.join(BUILD_DIR, `${name}.crx`);
      if (!isFile(pemPath) || !isFile(crxPath)) return false;
      if (fs.statSync(crxPath).mtimeMs < sourceMtimeMs(extDir)) return false;
    }
    if (prune && findStaleBuildArtifacts(extDirs).length > 0) return false;
    return true;
  }

  const expected = new Map<string, string>();
  for (const extDir of extDirs) {
    const name = path.basename(extDir);
    const pemPath = path.join(BUILD_DIR, `${name}.pem`);
    const destCrx = path.join(LINUX_EXT_DIR, `${name}.crx`);
    if (!isFile(pemPath) || !isFile(destCrx)) return false;

    const extId = extensionIdFromPem(pemPath);
    const destJson = path.join(LINUX_EXT_DIR, `${extId}.json`);
    if (!isFile(destJson)) return false;
    if (fs.statSync(destCrx).mtimeMs < sourceMtimeMs(extDir)) return false;

    let manifest: ExtensionManifest;
    let desc: ExternalExtensionDescriptor;
    try {
      manifest = JSON.parse(
        fs.readFileSync(path.join(extDir, "manifest.json"), "utf8")
      ) as ExtensionManifest;
      desc = JSON.parse(
        fs.readFileSync(destJson, "utf8")
      ) as ExternalExtensionDescriptor;
    } catch {
      return false;
    }

    if (desc.external_crx !== destCrx || desc.external_version !== manifest.version) {
      return false;
    }

    expected.set(extId, destCrx);
  }

  if (findStaleInstalled(expected, prune).length > 0) return false;
  return true;
}

export function uninstallExtensions(
  extDirs: string[],
  options: InstallOptions = {}
): void {
  const { prune = true } = options;
  if (process.platform !== "linux") {
    if (!isDir(BUILD_DIR)) return;
    const targets = prune
      ? fs
          .readdirSync(BUILD_DIR)
          .filter((n) => n.endsWith(".crx") || n.endsWith(".pem"))
          .map((n) => path.join(BUILD_DIR, n))
      : extDirs.flatMap((ext) => {
          const name = path.basename(ext);
          return [".crx", ".pem"]
            .map((suffix) => path.join(BUILD_DIR, `${name}${suffix}`))
            .filter((p) => isFile(p));
        });

    for (const target of targets) {
      fs.rmSync(target, { force: true });
    }
    if (targets.length > 0) {
      console.log(`removed ${targets.length} file(s) from ${BUILD_DIR}`);
    }
    return;
  }

  if (!isDir(LINUX_EXT_DIR)) return;

  let targets: string[] = [];
  if (prune) {
    targets = findStaleInstalled(new Map(), true);
  } else {
    const extNames = extDirs.map((ext) => path.basename(ext));
    const crxTargets = new Set(extNames.map((name) => path.join(LINUX_EXT_DIR, `${name}.crx`)));

    for (const name of fs.readdirSync(LINUX_EXT_DIR)) {
      if (!name.endsWith(".json")) continue;
      const jsonFile = path.join(LINUX_EXT_DIR, name);
      try {
        const desc = JSON.parse(
          fs.readFileSync(jsonFile, "utf8")
        ) as ExternalExtensionDescriptor;
        if (typeof desc.external_crx === "string" && crxTargets.has(desc.external_crx)) {
          targets.push(jsonFile);
        }
      } catch {
        continue;
      }
    }

    for (const name of extNames) {
      const crxFile = path.join(LINUX_EXT_DIR, `${name}.crx`);
      if (isFile(crxFile)) targets.push(crxFile);
    }
  }

  if (targets.length > 0) {
    runPrivileged(["rm", "-f", ...targets]);
    console.log(`removed ${targets.length} file(s) from ${LINUX_EXT_DIR}`);
  }
}

export function cleanBuildDir(): void {
  if (isDir(BUILD_DIR)) {
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  }
}
