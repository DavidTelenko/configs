#!/usr/bin/env node
/**
 * Reusable SVG-to-PNG icon builder for Chrome extensions using headless Chrome CDP.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { type CdpSession, findChrome, withHeadlessChrome } from "./chrome.ts";

export const SIZES: readonly number[] = [16, 32, 48, 128];

const SELF_PATH = fileURLToPath(import.meta.url);
const CHROME_HELPER_PATH = path.join(path.dirname(SELF_PATH), "chrome.ts");

export interface BuildIconsOptions {
  chromeBin?: string;
}

export function iconSvg(extDir: string): string {
  return path.join(extDir, "icons", "icon.svg");
}

export function expectedPngs(svgPath: string): string[] {
  const dir = path.dirname(svgPath);
  return SIZES.map((size) => path.join(dir, `icon${size}.png`));
}

function statMtimeMs(filePath: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

export function checkIcons(extDir: string): boolean {
  const svg = iconSvg(extDir);
  const svgMtime = statMtimeMs(svg);
  if (svgMtime === null) return true;

  const srcMtime = Math.max(
    svgMtime,
    statMtimeMs(SELF_PATH) || 0,
    statMtimeMs(CHROME_HELPER_PATH) || 0
  );

  return expectedPngs(svg).every((out) => {
    const outMtime = statMtimeMs(out);
    return outMtime !== null && outMtime >= srcMtime;
  });
}

async function renderSvgWithCdp(
  cdp: CdpSession,
  svgPath: string,
  sizes: readonly number[] = SIZES
): Promise<void> {
  const svgBase64 = fs.readFileSync(svgPath).toString("base64");
  const expr = `(async () => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64,${svgBase64}";
    await img.decode();
    const out = {};
    for (const size of ${JSON.stringify(sizes)}) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      out[size] = canvas.toDataURL("image/png").split(",")[1];
    }
    return out;
  })()`;

  const encoded = await cdp.evaluate<Record<string, string>>(expr);
  const outDir = path.dirname(svgPath);
  for (const size of sizes) {
    const b64 = encoded?.[String(size)];
    if (!b64) {
      throw new Error(`Failed to render ${size}px PNG for ${svgPath}`);
    }
    fs.writeFileSync(path.join(outDir, `icon${size}.png`), Buffer.from(b64, "base64"));
  }
}

export async function buildIconsBatch(
  extDirs: string[],
  options: BuildIconsOptions = {}
): Promise<void> {
  const targets = extDirs
    .map((extDir) => ({ extDir, svg: iconSvg(extDir) }))
    .filter(({ svg }) => statMtimeMs(svg) !== null);

  if (targets.length === 0) return;

  const bin = options.chromeBin || findChrome();
  if (!bin) {
    console.error(
      "error: Chrome/Chromium binary not found; cannot rasterize SVG icons."
    );
    process.exit(1);
  }

  await withHeadlessChrome(bin, async (cdp) => {
    for (const { extDir, svg } of targets) {
      await renderSvgWithCdp(cdp, svg, SIZES);
      console.log(
        `built ${path.basename(extDir)} icons (${SIZES.map((s) => `${s}px`).join(", ")})`
      );
    }
  });
}

export async function buildIcons(
  extDir: string,
  options: BuildIconsOptions = {}
): Promise<void> {
  await buildIconsBatch([extDir], options);
}

export function cleanIcons(extDir: string): void {
  const svg = iconSvg(extDir);
  if (statMtimeMs(svg) === null) return;
  for (const out of expectedPngs(svg)) {
    fs.rmSync(out, { force: true });
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      clean: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    console.error("usage: icons.ts [--check | --clean] <extDir>...");
    process.exit(1);
  }
  if (values.check && values.clean) {
    console.error("error: --check and --clean are mutually exclusive");
    process.exit(1);
  }

  const dirs = positionals.map((p) => path.resolve(p));
  if (values.check) {
    process.exit(dirs.every((d) => checkIcons(d)) ? 0 : 1);
  }
  if (values.clean) {
    for (const d of dirs) cleanIcons(d);
    return;
  }
  await buildIconsBatch(dirs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`error: ${message}`);
    process.exit(1);
  });
}
