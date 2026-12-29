#!/usr/bin/env node
/**
 * Orchestrator for type-checking, building, and installing custom Chrome extensions.
 *
 * Executed directly via Node.js native TypeScript support (`node build.ts`).
 * Before running build/check/install procedures, invokes `tsc` to type-check
 * the build scripts and tests, compiles extension TypeScript (`src/` -> `dist/`),
 * and rasterizes SVG icons via headless Chrome CDP.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { buildIconsBatch, checkIcons, cleanIcons } from "./scripts/icons.ts";
import {
  checkInstalled,
  cleanBuildDir,
  installExtensions,
  uninstallExtensions,
} from "./scripts/install.ts";
import {
  ROOT_TSCONFIG,
  checkCompiledJs,
  cleanCompiledJs,
  ensureTsc,
  extensionTsconfig,
  hasExtensionTsconfig,
  runTypeCheck,
} from "./scripts/typecheck.ts";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

interface ExtensionBuildModule {
  build?: (extDir: string) => Promise<void> | void;
  check?: (extDir: string) => Promise<boolean> | boolean;
  clean?: (extDir: string) => Promise<void> | void;
}

function findExtensions(names: string[] = []): string[] {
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
  return names.map((n) => byName.get(n)!);
}

async function loadExtensionModule(extDir: string): Promise<ExtensionBuildModule | null> {
  const script = path.join(extDir, "build.ts");
  if (!fs.existsSync(script)) return null;
  return (await import(pathToFileURL(script).href)) as ExtensionBuildModule;
}

async function checkExtension(extDir: string, tscBin: string): Promise<boolean> {
  const mod = await loadExtensionModule(extDir);
  if (mod && typeof mod.check === "function") {
    return Boolean(await mod.check(extDir));
  }
  if (hasExtensionTsconfig(extDir)) {
    if (!runTypeCheck(extensionTsconfig(extDir), { emit: false, tscBin })) {
      return false;
    }
    if (!checkCompiledJs(extDir)) {
      return false;
    }
  }
  return checkIcons(extDir);
}

async function cleanExtension(extDir: string): Promise<void> {
  const mod = await loadExtensionModule(extDir);
  if (mod && typeof mod.clean === "function") {
    await mod.clean(extDir);
  } else {
    cleanCompiledJs(extDir);
    cleanIcons(extDir);
  }
}

async function buildExtensions(extDirs: string[], tscBin: string): Promise<void> {
  const defaultIconDirs: string[] = [];
  const customSteps: Array<{ extDir: string; build: (extDir: string) => Promise<void> | void }> =
    [];

  for (const extDir of extDirs) {
    const mod = await loadExtensionModule(extDir);
    if (mod && typeof mod.build === "function") {
      customSteps.push({ extDir, build: mod.build });
      continue;
    }

    if (hasExtensionTsconfig(extDir)) {
      const ok = runTypeCheck(extensionTsconfig(extDir), { emit: true, tscBin });
      if (!ok) {
        console.error(`error: TypeScript compilation failed for ${path.basename(extDir)}`);
        process.exit(1);
      }
      console.log(`compiled ${path.basename(extDir)} TypeScript -> dist/`);
    }

    defaultIconDirs.push(extDir);
  }

  if (defaultIconDirs.length > 0) {
    await buildIconsBatch(defaultIconDirs);
  }
  for (const { extDir, build } of customSteps) {
    await build(extDir);
  }
}

function printUsage(): void {
  console.log(
    "Usage: build.ts [options] [extensions...]\n\n" +
      "Options:\n" +
      "  --install    Pack .crx files (and install into /opt/google/chrome/extensions on Linux)\n" +
      "  --uninstall  Remove installed extensions (Linux) and clean build artifacts\n" +
      "  --check      Exit 0 if type-checks, built outputs (and installs with --install) are up to date\n" +
      "  --clean      Remove compiled dist/, generated PNG icons, and .build directory\n" +
      "  -h, --help   Show this help message"
  );
}

async function main(): Promise<void> {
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

  // Pre-run TypeScript type-checker gate for the build scripts & tests themselves
  const tscBin = ensureTsc({ autoInstall: !values.check });
  if (!tscBin) {
    process.exit(1);
  }
  if (!runTypeCheck(ROOT_TSCONFIG, { emit: false, tscBin })) {
    process.exit(1);
  }

  if (values.check) {
    const extChecks = await Promise.all(extDirs.map((ext) => checkExtension(ext, tscBin)));
    const ok =
      extChecks.every(Boolean) &&
      (!values.install || checkInstalled(extDirs, { prune }));
    process.exit(ok ? 0 : 1);
  }

  await buildExtensions(extDirs, tscBin);
  if (values.install) {
    installExtensions(extDirs, { prune });
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`error: ${message}`);
  process.exit(1);
});
