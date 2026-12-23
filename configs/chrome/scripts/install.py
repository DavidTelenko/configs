#!/usr/bin/env python3
"""Pack Chrome extensions into CRX3 and install them where supported."""

import base64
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
LINUX_CHROME_BINS = (
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
)
# DER-encoded AlgorithmIdentifier: SEQUENCE { OID rsaEncryption, NULL }
_RSA_ALG_ID = bytes.fromhex("300d06092a864886f70d0101010500")


def _find_chrome_windows() -> str | None:
    for name in ("chrome", "chrome.exe", "google-chrome"):
        found = shutil.which(name)
        if found:
            return found

    try:
        import winreg

        for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(
                    root, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
                ) as key:
                    val, _ = winreg.QueryValueEx(key, None)
                    if val and Path(val).is_file():
                        return str(val)
            except OSError:
                continue
    except ImportError:
        pass

    candidates = [
        Path(os.environ.get("PROGRAMFILES", "")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("PROGRAMFILES(X86)", "")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
    ]
    for path in candidates:
        if path.is_file():
            return str(path)
    return None


def _find_chrome_macos() -> str | None:
    for name in ("google-chrome", "chromium"):
        found = shutil.which(name)
        if found:
            return found

    home = Path.home()
    candidates = [
        Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        home / "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        Path("/Applications/Chromium.app/Contents/MacOS/Chromium"),
        home / "Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    for path in candidates:
        if path.is_file():
            return str(path)
    return None


def find_chrome() -> str | None:
    if sys.platform == "win32":
        return _find_chrome_windows()
    if sys.platform == "darwin":
        return _find_chrome_macos()
    for name in LINUX_CHROME_BINS:
        found = shutil.which(name)
        if found:
            return found
    return None


def _der_len(length: int) -> bytes:
    if length < 0x80:
        return bytes([length])
    encoded = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(encoded)]) + encoded


def _der_tlv(tag: int, content: bytes) -> bytes:
    return bytes([tag]) + _der_len(len(content)) + content


def _read_tlv(data: bytes, offset: int) -> tuple[int, bytes, int, bytes]:
    tag = data[offset]
    length = data[offset + 1]
    pos = offset + 2
    if length & 0x80:
        num_bytes = length & 0x7F
        length = int.from_bytes(data[pos : pos + num_bytes], "big")
        pos += num_bytes
    end = pos + length
    return tag, data[pos:end], end, data[offset:end]


def _rsa_spki_from_pem(pem_path: Path) -> bytes:
    lines = [
        line.strip()
        for line in pem_path.read_text(encoding="ascii").splitlines()
        if line.strip() and not line.startswith("-----")
    ]
    der = base64.b64decode("".join(lines))

    tag, seq, _, _ = _read_tlv(der, 0)
    if tag != 0x30:
        raise ValueError(f"unexpected DER tag 0x{tag:02x} in {pem_path}")

    _, _, pos, _ = _read_tlv(seq, 0)  # version
    second_tag, _, pos2, _ = _read_tlv(seq, pos)
    if second_tag == 0x30:
        # PKCS#8 PrivateKeyInfo: third field is OCTET STRING wrapping PKCS#1 RSAPrivateKey
        third_tag, pkcs1_bytes, _, _ = _read_tlv(seq, pos2)
        if third_tag != 0x04:
            raise ValueError(f"expected PKCS#8 OCTET STRING in {pem_path}")
        pk_tag, seq, _, _ = _read_tlv(pkcs1_bytes, 0)
        if pk_tag != 0x30:
            raise ValueError(f"expected PKCS#1 SEQUENCE in {pem_path}")
        _, _, pos, _ = _read_tlv(seq, 0)  # version

    # PKCS#1 RSAPrivateKey: modulus INTEGER followed by publicExponent INTEGER
    _, _, pos, modulus_tlv = _read_tlv(seq, pos)
    _, _, _, exponent_tlv = _read_tlv(seq, pos)
    pub_key = _der_tlv(0x30, modulus_tlv + exponent_tlv)
    return _der_tlv(0x30, _RSA_ALG_ID + _der_tlv(0x03, b"\x00" + pub_key))


def extension_id_from_pem(pem_path: Path) -> str:
    spki = _rsa_spki_from_pem(pem_path)
    digest = hashlib.sha256(spki).digest()[:16]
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
    if hasattr(os, "geteuid") and os.geteuid() == 0:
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
            if sys.platform != "win32":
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


def _find_stale_build_artifacts(ext_dirs: list[Path]) -> list[Path]:
    if not BUILD_DIR.is_dir():
        return []
    valid_names = {ext.name for ext in ext_dirs}
    return [
        artifact
        for artifact in BUILD_DIR.iterdir()
        if artifact.is_file()
        and artifact.suffix in (".crx", ".pem")
        and artifact.stem not in valid_names
    ]


def _prune_build_dir(ext_dirs: list[Path]) -> None:
    for artifact in _find_stale_build_artifacts(ext_dirs):
        artifact.unlink()


def _install_linux(chrome_bin: str, ext_dirs: list[Path], prune: bool) -> None:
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


def _install_manual(chrome_bin: str, ext_dirs: list[Path], prune: bool) -> None:
    for ext_dir in ext_dirs:
        ext_id, version, crx_path = pack_extension(chrome_bin, ext_dir)
        print(f"packed {ext_dir.name} ({ext_id} v{version}) -> {crx_path}")

    if prune:
        _prune_build_dir(ext_dirs)

    print(
        "\nChrome on this platform blocks silent installation of local .crx files.\n"
        "Load these unpacked directories via chrome://extensions (Developer Mode):"
    )
    for ext_dir in ext_dirs:
        print(f"  {ext_dir}")


def install_extensions(ext_dirs: list[Path], prune: bool = True) -> None:
    chrome_bin = find_chrome()
    if not chrome_bin:
        print(
            "error: Chrome/Chromium binary not found; cannot pack extensions.",
            file=sys.stderr,
        )
        sys.exit(1)

    if sys.platform.startswith("linux"):
        _install_linux(chrome_bin, ext_dirs, prune)
    else:
        _install_manual(chrome_bin, ext_dirs, prune)


def check_installed(ext_dirs: list[Path], prune: bool = True) -> bool:
    if not sys.platform.startswith("linux"):
        for ext_dir in ext_dirs:
            pem_path = BUILD_DIR / f"{ext_dir.name}.pem"
            crx_path = BUILD_DIR / f"{ext_dir.name}.crx"
            if not pem_path.is_file() or not crx_path.is_file():
                return False
            if crx_path.stat().st_mtime < _source_mtime(ext_dir):
                return False
        if prune and _find_stale_build_artifacts(ext_dirs):
            return False
        return True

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
    if not sys.platform.startswith("linux"):
        if not BUILD_DIR.is_dir():
            return
        targets = (
            list(BUILD_DIR.glob("*.crx")) + list(BUILD_DIR.glob("*.pem"))
            if prune
            else [
                BUILD_DIR / f"{ext.name}{suffix}"
                for ext in ext_dirs
                for suffix in (".crx", ".pem")
                if (BUILD_DIR / f"{ext.name}{suffix}").exists()
            ]
        )
        for path in targets:
            path.unlink()
        if targets:
            print(f"removed {len(targets)} file(s) from {BUILD_DIR}")
        return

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
