#!/usr/bin/env python3
"""Pack Chrome extensions into CRX3 and install them on Linux."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD_DIR = ROOT / ".build"
LINUX_EXT_DIR = Path("/opt/google/chrome/extensions")
CHROME_BINS = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")


def find_chrome() -> str | None:
    for name in CHROME_BINS:
        found = shutil.which(name)
        if found:
            return found
    return None


def extension_id_from_pem(pem_path: Path) -> str:
    der = subprocess.check_output(
        ["openssl", "pkey", "-in", str(pem_path), "-pubout", "-outform", "DER"],
        stderr=subprocess.DEVNULL,
    )
    digest = hashlib.sha256(der).digest()[:16]
    return "".join(
        chr(ord("a") + (b >> 4)) + chr(ord("a") + (b & 0xF)) for b in digest
    )


def _source_mtime(ext_dir: Path) -> float:
    mtimes = [Path(__file__).stat().st_mtime]
    for path in ext_dir.rglob("*"):
        if path.is_file() and path.suffix != ".png":
            mtimes.append(path.stat().st_mtime)
    return max(mtimes)


def _run_privileged(cmd: list[str]) -> None:
    if os.geteuid() == 0:
        subprocess.run(cmd, check=True)
    else:
        subprocess.run(["sudo", *cmd], check=True)


def pack_extension(chrome_bin: str, ext_dir: Path) -> tuple[str, str, Path]:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    name = ext_dir.name
    pem_path = BUILD_DIR / f"{name}.pem"
    crx_path = BUILD_DIR / f"{name}.crx"

    with tempfile.TemporaryDirectory(prefix=f"chrome-pack-{name}-") as tmp:
        stage = Path(tmp) / name
        shutil.copytree(
            ext_dir,
            stage,
            ignore=shutil.ignore_patterns("*.svg", "build.py", "__pycache__"),
        )

        cmd = [chrome_bin, f"--pack-extension={stage}"]
        if pem_path.is_file():
            cmd.append(f"--pack-extension-key={pem_path}")

        res = subprocess.run(cmd, capture_output=True, text=True)
        packed_crx = Path(tmp) / f"{name}.crx"
        packed_pem = Path(tmp) / f"{name}.pem"

        if res.returncode != 0 or not packed_crx.is_file():
            print(
                f"error: failed to pack {name}:\n{res.stderr or res.stdout}",
                file=sys.stderr,
            )
            sys.exit(1)

        shutil.copy2(packed_crx, crx_path)
        if packed_pem.is_file() and not pem_path.is_file():
            shutil.copy2(packed_pem, pem_path)
            os.chmod(pem_path, 0o600)

    ext_id = extension_id_from_pem(pem_path)
    manifest = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
    return ext_id, manifest["version"], crx_path


def _find_stale_installed(
    expected: dict[str, Path], prune_all: bool = False
) -> list[Path]:
    if not LINUX_EXT_DIR.is_dir():
        return []

    stale: list[Path] = []
    target_crxs = set(expected.values())

    for json_file in sorted(LINUX_EXT_DIR.glob("*.json")):
        try:
            desc = json.loads(json_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(desc, dict):
            continue
        ext_crx = desc.get("external_crx")
        if not isinstance(ext_crx, str):
            continue
        crx_path = Path(ext_crx)
        if crx_path.parent != LINUX_EXT_DIR:
            continue

        if prune_all:
            if expected.get(json_file.stem) != crx_path:
                stale.append(json_file)
        elif crx_path in target_crxs and expected.get(json_file.stem) != crx_path:
            stale.append(json_file)

    if prune_all:
        for crx_file in sorted(LINUX_EXT_DIR.glob("*.crx")):
            if crx_file not in target_crxs:
                stale.append(crx_file)

    return stale


def _prune_build_dir(ext_dirs: list[Path]) -> None:
    if not BUILD_DIR.is_dir():
        return
    valid_names = {ext.name for ext in ext_dirs}
    for artifact in BUILD_DIR.iterdir():
        if artifact.is_file() and artifact.suffix in (".crx", ".pem"):
            if artifact.stem not in valid_names:
                artifact.unlink()


def install_extensions(ext_dirs: list[Path], prune: bool = True) -> None:
    chrome_bin = find_chrome()
    if not chrome_bin:
        print(
            "error: Chrome/Chromium binary not found on PATH; cannot pack extensions.",
            file=sys.stderr,
        )
        sys.exit(1)

    _run_privileged(["mkdir", "-p", str(LINUX_EXT_DIR)])

    expected: dict[str, Path] = {}
    for ext_dir in ext_dirs:
        ext_id, version, crx_path = pack_extension(chrome_bin, ext_dir)
        dest_crx = LINUX_EXT_DIR / f"{ext_dir.name}.crx"
        dest_json = LINUX_EXT_DIR / f"{ext_id}.json"
        expected[ext_id] = dest_crx

        descriptor = (
            json.dumps(
                {
                    "external_crx": str(dest_crx),
                    "external_version": version,
                },
                indent=2,
            )
            + "\n"
        )

        with tempfile.NamedTemporaryFile(
            "w", suffix=".json", delete=False, encoding="utf-8"
        ) as tmp:
            tmp.write(descriptor)
            tmp_json = tmp.name

        try:
            _run_privileged(["install", "-m", "644", str(crx_path), str(dest_crx)])
            _run_privileged(["install", "-m", "644", tmp_json, str(dest_json)])
        finally:
            os.unlink(tmp_json)

        print(f"installed {ext_dir.name} ({ext_id} v{version}) -> {LINUX_EXT_DIR}")

    stale = _find_stale_installed(expected, prune_all=prune)
    if stale:
        _run_privileged(["rm", "-f", *(str(p) for p in stale)])
        print(f"removed {len(stale)} stale file(s) from {LINUX_EXT_DIR}")

    if prune:
        _prune_build_dir(ext_dirs)


def check_installed(ext_dirs: list[Path], prune: bool = True) -> bool:
    expected: dict[str, Path] = {}
    for ext_dir in ext_dirs:
        pem_path = BUILD_DIR / f"{ext_dir.name}.pem"
        dest_crx = LINUX_EXT_DIR / f"{ext_dir.name}.crx"
        if not pem_path.is_file() or not dest_crx.is_file():
            return False

        ext_id = extension_id_from_pem(pem_path)
        dest_json = LINUX_EXT_DIR / f"{ext_id}.json"
        if not dest_json.is_file():
            return False

        if dest_crx.stat().st_mtime < _source_mtime(ext_dir):
            return False

        try:
            manifest = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
            desc = json.loads(dest_json.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False

        if (
            desc.get("external_crx") != str(dest_crx)
            or desc.get("external_version") != manifest.get("version")
        ):
            return False

        expected[ext_id] = dest_crx

    if _find_stale_installed(expected, prune_all=prune):
        return False

    return True


def uninstall_extensions(ext_dirs: list[Path], prune: bool = True) -> None:
    if not LINUX_EXT_DIR.is_dir():
        return

    if prune:
        targets = [str(p) for p in _find_stale_installed({}, prune_all=True)]
    else:
        targets = []
        ext_names = {ext.name for ext in ext_dirs}
        crx_targets = {str(LINUX_EXT_DIR / f"{name}.crx") for name in ext_names}

        for json_file in LINUX_EXT_DIR.glob("*.json"):
            try:
                desc = json.loads(json_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if desc.get("external_crx") in crx_targets:
                targets.append(str(json_file))

        for name in ext_names:
            crx_file = LINUX_EXT_DIR / f"{name}.crx"
            if crx_file.exists():
                targets.append(str(crx_file))

    if targets:
        _run_privileged(["rm", "-f", *targets])
        print(f"removed {len(targets)} file(s) from {LINUX_EXT_DIR}")


def clean_build_dir() -> None:
    if BUILD_DIR.is_dir():
        shutil.rmtree(BUILD_DIR)
