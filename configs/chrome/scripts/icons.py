#!/usr/bin/env python3
"""Reusable SVG-to-PNG icon builder for Chrome extensions."""

import argparse
import importlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

SIZES = (16, 32, 48, 128)


def icon_svg(ext_dir: Path) -> Path:
    return ext_dir / "icons" / "icon.svg"


def expected_pngs(svg_path: Path) -> list[Path]:
    return [svg_path.parent / f"icon{size}.png" for size in SIZES]


def _render_with_cli(svg_path: Path) -> bool:
    resvg = shutil.which("resvg")
    if resvg:
        for size in SIZES:
            out = svg_path.parent / f"icon{size}.png"
            subprocess.run(
                [resvg, "-w", str(size), "-h", str(size), str(svg_path), str(out)],
                check=True,
            )
        return True

    rsvg = shutil.which("rsvg-convert")
    if rsvg:
        for size in SIZES:
            out = svg_path.parent / f"icon{size}.png"
            subprocess.run(
                [rsvg, "-w", str(size), "-h", str(size), str(svg_path), "-o", str(out)],
                check=True,
            )
        return True

    return False


def _ensure_resvg_py():
    try:
        return importlib.import_module("resvg_py")
    except ImportError:
        if os.environ.get("CHROME_BUILD_UV_REEXEC") != "1":
            uv = shutil.which("uv")
            if uv:
                env = dict(os.environ, CHROME_BUILD_UV_REEXEC="1")
                res = subprocess.run(
                    [uv, "run", "--with", "resvg-py", "python", *sys.argv],
                    env=env,
                )
                sys.exit(res.returncode)
        print(
            "error: an SVG renderer is required (install `resvg`, `librsvg`, "
            "`uv`, or `uv pip install --system resvg-py`).",
            file=sys.stderr,
        )
        sys.exit(1)


def check_icons(ext_dir: Path) -> bool:
    svg = icon_svg(ext_dir)
    if not svg.is_file():
        return True
    src_mtime = max(svg.stat().st_mtime, Path(__file__).stat().st_mtime)
    return all(
        out.is_file() and out.stat().st_mtime >= src_mtime
        for out in expected_pngs(svg)
    )


def build_icons(ext_dir: Path) -> None:
    svg = icon_svg(ext_dir)
    if not svg.is_file():
        return
    if not _render_with_cli(svg):
        resvg_py = _ensure_resvg_py()
        for size in SIZES:
            png_bytes = resvg_py.svg_to_bytes(
                svg_path=str(svg), width=size, height=size
            )
            (svg.parent / f"icon{size}.png").write_bytes(png_bytes)
    print(f"built {ext_dir.name} icons ({', '.join(f'{s}px' for s in SIZES)})")


def clean_icons(ext_dir: Path) -> None:
    svg = icon_svg(ext_dir)
    if not svg.is_file():
        return
    for out in expected_pngs(svg):
        if out.exists():
            out.unlink()


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Render icons/icon.svg to PNGs for one or more extensions."
    )
    parser.add_argument("extensions", nargs="+", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true")
    group.add_argument("--clean", action="store_true")
    args = parser.parse_args()

    if args.check:
        return 0 if all(check_icons(ext.resolve()) for ext in args.extensions) else 1
    if args.clean:
        for ext in args.extensions:
            clean_icons(ext.resolve())
        return 0
    for ext in args.extensions:
        build_icons(ext.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())
