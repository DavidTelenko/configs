import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_PATH = fileURLToPath(import.meta.url);
export const CHROME_ROOT = path.resolve(path.dirname(SELF_PATH), "..");
export const ROOT_TSCONFIG = path.join(CHROME_ROOT, "tsconfig.json");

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

function walkFiles(dir: string): string[] {
  if (!isDir(dir)) return [];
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

export function getLocalTscPath(): string {
  const binName = process.platform === "win32" ? "tsc.cmd" : "tsc";
  return path.join(CHROME_ROOT, "node_modules", ".bin", binName);
}

export function ensureTsc(options: { autoInstall?: boolean } = {}): string | null {
  const { autoInstall = true } = options;
  const tscBin = getLocalTscPath();
  if (isFile(tscBin)) {
    return tscBin;
  }

  if (!autoInstall) {
    return null;
  }

  console.log("installing TypeScript tooling via npm ci...");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const lockExists = isFile(path.join(CHROME_ROOT, "package-lock.json"));
  const res = spawnSync(npmCmd, [lockExists ? "ci" : "install"], {
    cwd: CHROME_ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0 || !isFile(tscBin)) {
    console.error("error: failed to install TypeScript tooling in configs/chrome.");
    process.exit(res.status ?? 1);
  }
  return tscBin;
}

export function runTypeCheck(
  tsconfigPath: string,
  options: { emit?: boolean; tscBin: string }
): boolean {
  const { emit = false, tscBin } = options;
  const args = ["-p", tsconfigPath];
  if (!emit) {
    args.push("--noEmit");
  }
  const res = spawnSync(tscBin, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  return res.status === 0;
}

export function extensionTsconfig(extDir: string): string {
  return path.join(extDir, "tsconfig.json");
}

export function hasExtensionTsconfig(extDir: string): boolean {
  return isFile(extensionTsconfig(extDir));
}

export function checkCompiledJs(extDir: string): boolean {
  const tsconfigPath = extensionTsconfig(extDir);
  if (!isFile(tsconfigPath)) return true;

  const srcDir = path.join(extDir, "src");
  const distDir = path.join(extDir, "dist");
  const allSrc = walkFiles(srcDir).filter((f) => f.endsWith(".ts"));
  if (allSrc.length === 0) return true;

  let latestSrcMtime = fs.statSync(tsconfigPath).mtimeMs;
  for (const file of allSrc) {
    const mtime = fs.statSync(file).mtimeMs;
    if (mtime > latestSrcMtime) latestSrcMtime = mtime;
  }

  const emittedSources = allSrc.filter((f) => !f.endsWith(".d.ts"));
  for (const srcFile of emittedSources) {
    const rel = path.relative(srcDir, srcFile).replace(/\.ts$/, ".js");
    const distFile = path.join(distDir, rel);
    if (!isFile(distFile)) return false;
    if (fs.statSync(distFile).mtimeMs < latestSrcMtime) return false;
  }

  return true;
}

export function cleanCompiledJs(extDir: string): void {
  const distDir = path.join(extDir, "dist");
  if (isDir(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
}
