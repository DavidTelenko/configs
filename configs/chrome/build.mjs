#!/usr/bin/env node
/**
 * Orchestrator for building and installing custom Chrome extensions.
 *
 * Each extension directory under `configs/chrome/` (containing `manifest.json`)
 * is built automatically using headless Chrome via `scripts/icons.mjs`. An
 * extension that needs custom build steps can provide its own `build.mjs`
 * exporting optional `build(extDir)`, `check(extDir) -> boolean`, and
 * `clean(extDir)` functions.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { buildIconsBatch, checkIcons, cleanIcons } from "./scripts/icons.mjs";
import {
  checkInstalled,
  cleanBuildDir,
  installExtensions,
  uninstallExtensions,
} from "./scripts/install.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function findExtensions(names = []) {
  const allExts = fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        fs.existsSync(path.join(ROOT, entry.name, "manifest.json"))
    )
    .map((entry) => path.join(ROOT, entry.name))
    .sort();

  if (names.length === 0) return allExts;

  const byName = new Map(allExts.map((ext) => [path.basename(ext), ext]));
  const unknown = names.filter((n) => !byName.has(n));
  if (unknown.length > 0) {
    console.error(`error: unknown extension(s): ${unknown.join(", ")}`);
    process.exit(1);
  }
  return names.map((n) => byName.get(n));
}

async function loadExtensionModule(extDir) {
  const script = path.join(extDir, "build.mjs");
  if (!fs.existsSync(script)) return null;
  return import(pathToFileURL(script).href);
}

async function checkExtension(extDir) {
  const mod = await loadExtensionModule(extDir);
  if (mod && typeof mod.check === "function") {
    return Boolean(await mod.check(extDir));
  }
  return checkIcons(extDir);
}

async function cleanExtension(extDir) {
  const mod = await loadExtensionModule(extDir);
  if (mod && typeof mod.clean === "function") {
    await mod.clean(extDir);
  } else {
    cleanIcons(extDir);
  }
}

async function buildExtensions(extDirs) {
  const defaultIconDirs = [];
  const customSteps = [];

  for (const extDir of extDirs) {
    const mod = await loadExtensionModule(extDir);
    if (mod && typeof mod.build === "function") {
      customSteps.push({ extDir, build: mod.build });
    } else {
      defaultIconDirs.push(extDir);
    }
  }

  if (defaultIconDirs.length > 0) {
    await buildIconsBatch(defaultIconDirs);
  }
  for (const { extDir, build } of customSteps) {
    await build(extDir);
  }
}

function printUsage() {
  console.log(
    "Usage: build.mjs [options] [extensions...]\n\n" +
      "Options:\n" +
      "  --install    Pack .crx files (and install into /opt/google/chrome/extensions on Linux)\n" +
      "  --uninstall  Remove installed extensions (Linux) and clean build artifacts\n" +
      "  --check      Exit 0 if all extensions (and installs with --install) are up to date\n" +
      "  --clean      Remove generated PNG icons and .build directory\n" +
      "  -h, --help   Show this help message"
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      install: { type: "boolean", default: false },
      uninstall: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      clean: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    printUsage();
    return;
  }

  const extDirs = findExtensions(positionals);
  const prune = positionals.length === 0;

  if (values.check) {
    const extChecks = await Promise.all(extDirs.map((ext) => checkExtension(ext)));
    const ok =
      extChecks.every(Boolean) &&
      (!values.install || checkInstalled(extDirs, { prune }));
    process.exit(ok ? 0 : 1);
  }

  if (values.uninstall) {
    uninstallExtensions(extDirs, { prune });
    for (const ext of extDirs) await cleanExtension(ext);
    if (prune) cleanBuildDir();
    return;
  }

  if (values.clean) {
    for (const ext of extDirs) await cleanExtension(ext);
    if (prune) cleanBuildDir();
    return;
  }

  await buildExtensions(extDirs);
  if (values.install) {
    installExtensions(extDirs, { prune });
  }
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
