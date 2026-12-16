#!/usr/bin/env python3
"""Orchestrator for building and installing custom Chrome extensions.

Each extension directory under `configs/chrome/` (containing `manifest.json`)
is built automatically using `scripts/icons.py`. An extension that needs custom
build steps can provide its own `build.py` with optional `build(ext_dir)`,
`check(ext_dir) -> bool`, and `clean(ext_dir)` functions, reusing `scripts/icons.py`.
"""

import argparse
import importlib.util
import sys
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.icons import build_icons, check_icons, clean_icons
from scripts.install import (
    check_installed,
    clean_build_dir,
    install_extensions,
    uninstall_extensions,
)


def find_extensions(names: list[str] | None = None) -> list[Path]:
    all_exts = sorted(
        p.parent
        for p in ROOT.glob("*/manifest.json")
        if p.parent.is_dir() and not p.parent.name.startswith(".")
    )
    if not names:
        return all_exts

    by_name = {ext.name: ext for ext in all_exts}
    unknown = [name for name in names if name not in by_name]
    if unknown:
        print(f"error: unknown extension(s): {', '.join(unknown)}", file=sys.stderr)
        sys.exit(1)
    return [by_name[name] for name in names]


def load_extension_module(ext_dir: Path):
    script = ext_dir / "build.py"
    if not script.is_file():
        return None
    spec = importlib.util.spec_from_file_location(f"ext_build_{ext_dir.name}", script)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check_extension(ext_dir: Path) -> bool:
    mod = load_extension_module(ext_dir)
    if mod and hasattr(mod, "check"):
        return bool(mod.check(ext_dir))
    return check_icons(ext_dir)


def build_extension(ext_dir: Path) -> None:
    mod = load_extension_module(ext_dir)
    if mod and hasattr(mod, "build"):
        mod.build(ext_dir)
    else:
        build_icons(ext_dir)


def clean_extension(ext_dir: Path) -> None:
    mod = load_extension_module(ext_dir)
    if mod and hasattr(mod, "clean"):
        mod.clean(ext_dir)
    else:
        clean_icons(ext_dir)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build and optionally install custom Chrome extensions."
    )
    parser.add_argument(
        "extensions",
        nargs="*",
        help="Optional extension directory names (defaults to all extensions)",
    )
    parser.add_argument(
        "--install",
        action="store_true",
        help="Pack .crx files and install into /opt/google/chrome/extensions (Linux)",
    )
    parser.add_argument(
        "--uninstall",
        action="store_true",
        help="Remove installed extensions from /opt/google/chrome/extensions and clean build",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Exit 0 if all extensions (and installs with --install) are up to date",
    )
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Remove generated PNG icons and .build directory",
    )
    args = parser.parse_args()

    ext_dirs = find_extensions(args.extensions)
    prune = not args.extensions

    if args.check:
        ok = all(check_extension(ext) for ext in ext_dirs) and (
            not args.install or check_installed(ext_dirs, prune=prune)
        )
        return 0 if ok else 1

    if args.uninstall:
        uninstall_extensions(ext_dirs, prune=prune)
        for ext in ext_dirs:
            clean_extension(ext)
        if prune:
            clean_build_dir()
        return 0

    if args.clean:
        for ext in ext_dirs:
            clean_extension(ext)
        if prune:
            clean_build_dir()
        return 0

    for ext in ext_dirs:
        build_extension(ext)
    if args.install:
        install_extensions(ext_dirs, prune=prune)
    return 0


if __name__ == "__main__":
    sys.exit(main())
