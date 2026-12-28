#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["cryptography"]
# ///
"""Mount Telegram Desktop theme + background (bundled as a .tdesktop-theme ZIP) into tdata."""

from __future__ import annotations
import argparse, hashlib, io, os, secrets, shutil, struct, subprocess, sys, zipfile
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
TDF_MAGIC, DEFAULT_VER, DBI_THEME, DBI_BG = b"TDF$", 4_000_000, 0x54, 0x61
BLOCK_SIZES = {
    0x06: 4,
    0x07: 4,
    0x0A: 4,
    0x0C: 4,
    0x0D: 4,
    0x1D: 4,
    0x21: 4,
    0x57: 4,
    0x58: 4,
    0x47: 8,
    0x4E: 8,
    0x5A: 8,
    0x55: 8,
    DBI_BG: 16,
    DBI_THEME: 20,
}
BYTES_BLOCKS = frozenset({0x23, 0x4D, 0x5C, 0x5E, 0x60})

_qb = lambda d: (
    struct.pack(">I", 0xFFFFFFFF) if d is None else struct.pack(">I", len(d)) + d
)
_kname = lambda k: "".join(f"{(k >> (4 * i)) & 0xF:X}" for i in range(16))


def _rqb(buf: bytes, pos: int) -> tuple[bytes, int]:
    n = struct.unpack(">I", buf[pos : pos + 4])[0]
    return (
        (b"", pos + 4) if n == 0xFFFFFFFF else (buf[pos + 4 : pos + 4 + n], pos + 4 + n)
    )


def _crypt(payload: bytes, auth_key: bytes, *, enc: bool) -> bytes:
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError:
        if os.environ.get("TELEGRAM_MOUNT_UV_REEXEC") != "1" and (
            uv := shutil.which("uv")
        ):
            sys.exit(
                subprocess.run(
                    [uv, "run", "--script", *sys.argv],
                    env={**os.environ, "TELEGRAM_MOUNT_UV_REEXEC": "1"},
                ).returncode
            )
        sys.exit("error: `cryptography` or `uv` is required to mount Telegram theme.")
    if enc:
        data = (
            struct.pack("<I", 4 + len(payload))
            + payload
            + secrets.token_bytes((16 - ((4 + len(payload)) & 0xF)) & 0xF)
        )
        mk = hashlib.sha1(data).digest()[:16]
    else:
        if len(payload) <= 16 or (len(payload) & 0xF):
            raise ValueError("bad encrypted blob size")
        mk, data = payload[:16], payload[16:]
    a, b = (
        hashlib.sha1(mk + auth_key[8:40]).digest(),
        hashlib.sha1(auth_key[40:56] + mk + auth_key[56:72]).digest(),
    )
    c, d = (
        hashlib.sha1(auth_key[72:104] + mk).digest(),
        hashlib.sha1(mk + auth_key[104:136]).digest(),
    )
    op = getattr(
        Cipher(algorithms.AES(a[:8] + b[8:20] + c[4:16]), modes.ECB()),
        "encryptor" if enc else "decryptor",
    )()
    iv = a[8:20] + b[:8] + c[16:20] + d[:8]
    iv1, iv2, out = iv[:16], iv[16:32], bytearray(len(data))
    for i in range(0, len(data), 16):
        blk = data[i : i + 16]
        res = bytes(
            u ^ v
            for u, v in zip(
                op.update(bytes(u ^ v for u, v in zip(blk, iv1 if enc else iv2))),
                iv2 if enc else iv1,
            )
        )
        out[i : i + 16], iv1, iv2 = res, *((res, blk) if enc else (blk, res))
    if enc:
        return mk + bytes(out)
    if hashlib.sha1(out).digest()[:16] != mk:
        raise ValueError("checksum mismatch")
    n = struct.unpack("<I", out[:4])[0]
    if not (4 <= n <= len(out) and n > len(out) - 16):
        raise ValueError("bad decrypted size")
    return bytes(out[4:n])


def _read_tdf(tdata: Path, name: str) -> tuple[int, bytes] | None:
    paths = (
        [tdata / f"{name}s"]
        if (tdata / f"{name}s").is_file()
        else sorted(
            (p for s in ("0", "1") if (p := tdata / f"{name}{s}").is_file()),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
    )
    for p in paths:
        raw = p.read_bytes()
        if len(raw) >= 24 and raw[:4] == TDF_MAGIC:
            ver, body = struct.unpack("<I", raw[4:8])[0], raw[8:-16]
            if (
                hashlib.md5(
                    body + struct.pack("<II", len(body), ver) + TDF_MAGIC
                ).digest()
                == raw[-16:]
            ):
                return ver, body
    return None


def _write_tdf(tdata: Path, name: str, ver: int, chunks: list[bytes]) -> None:
    tdata.mkdir(parents=True, exist_ok=True)
    body = b"".join(_qb(c) for c in chunks)
    md5 = hashlib.md5(body + struct.pack("<II", len(body), ver) + TDF_MAGIC).digest()
    tmp = tdata / f".{name}.{os.getpid()}.tmp"
    tmp.write_bytes(TDF_MAGIC + struct.pack("<I", ver) + body + md5)
    os.replace(tmp, tdata / f"{name}s")
    for s in ("0", "1"):
        (tdata / f"{name}{s}").unlink(missing_ok=True)


def _read_settings(tdata: Path):
    if (tdf := _read_tdf(tdata, "settings")) is None:
        return None
    ver, body = tdf
    salt, pos = _rqb(body, 0)
    key = hashlib.pbkdf2_hmac("sha1", b"", salt, 4, 256)
    dec, blocks, p = _crypt(_rqb(body, pos)[0], key, enc=False), [], 0
    while p < len(dec):
        bid, p = struct.unpack(">I", dec[p : p + 4])[0], p + 4
        start = p
        if bid in BLOCK_SIZES:
            p += BLOCK_SIZES[bid]
        elif bid in BYTES_BLOCKS:
            _, p = _rqb(dec, p)
        else:
            raise ValueError(f"unsupported settingss block 0x{bid:02x}")
        blocks.append((bid, dec[start:p]))
    return ver, salt, key, blocks


def _theme_zip(theme: Path, bg: Path) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for arc, src in (("colors.tdesktop-theme", theme), ("background.png", bg)):
            zf.writestr(zipfile.ZipInfo(arc, (2020, 1, 1, 0, 0, 0)), src.read_bytes())
    return buf.getvalue()


def _find_tdata() -> Path:
    h = Path.home()
    if sys.platform == "win32":
        sc, st = (
            h / "scoop/persist/telegram/tdata",
            Path(os.environ.get("APPDATA", h / "AppData/Roaming"))
            / "Telegram Desktop/tdata",
        )
        return (
            sc
            if (
                sc.is_dir()
                or (h / "scoop/apps/telegram/current").is_dir()
                or (not st.is_dir() and (h / "scoop").is_dir())
            )
            else st
        )
    if sys.platform == "darwin":
        return h / "Library/Application Support/Telegram Desktop/tdata"
    xdg = (
        Path(os.environ.get("XDG_DATA_HOME", h / ".local/share"))
        / "TelegramDesktop/tdata"
    )
    return next(
        (
            p
            for p in (
                xdg,
                h / ".var/app/org.telegram.desktop/data/TelegramDesktop/tdata",
                h / "snap/telegram-desktop/current/.local/share/TelegramDesktop/tdata",
            )
            if p.is_dir()
        ),
        xdg,
    )


def _is_running() -> bool:
    if sys.platform == "win32":
        return (
            "Telegram.exe"
            in subprocess.run(
                ["tasklist", "/FI", "IMAGENAME eq Telegram.exe", "/NH"],
                capture_output=True,
                text=True,
            ).stdout
        )
    cmd = (
        ["pgrep", "-x", "Telegram"]
        if sys.platform == "darwin"
        else ["pgrep", "-x", "Telegram|telegram-deskto|telegram-desktop"]
    )
    return (
        subprocess.run(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        ).returncode
        == 0
    )


def check_mounted(tdata: Path, theme: Path, bg: Path) -> bool:
    try:
        if (s := _read_settings(tdata)) is None or DBI_THEME not in (bm := dict(s[3])):
            return False
        _, tn, night = struct.unpack(">QQI", bm[DBI_THEME])
        bn = struct.unpack(">QQ", bm[DBI_BG])[1] if DBI_BG in bm else 0
        if (
            night != 1
            or not tn
            or bn != 0
            or (tdf := _read_tdf(tdata, _kname(tn))) is None
        ):
            return False
        return _rqb(_crypt(_rqb(tdf[1], 0)[0], s[2], enc=False), 0)[0] == _theme_zip(
            theme, bg
        )
    except (ValueError, OSError):
        return False


def _rm_key(tdata: Path, key: int) -> None:
    if key:
        for s in ("s", "0", "1"):
            (tdata / f"{_kname(key)}{s}").unlink(missing_ok=True)


def mount(
    tdata: Path,
    theme: Path,
    bg: Path,
    *,
    uninstall: bool = False,
    allow_running: bool = False,
) -> None:
    if not allow_running and _is_running():
        sys.exit("error: Telegram Desktop is running; close it first.")
    s = _read_settings(tdata)
    if uninstall:
        if (
            not s
            or DBI_THEME not in (bm := dict(s[3]))
            or not (t := struct.unpack(">QQI", bm[DBI_THEME]))[1]
        ):
            return
        _rm_key(tdata, t[1])
        blocks = [
            (k, struct.pack(">QQI", t[0], 0, t[2]) if k == DBI_THEME else v)
            for k, v in s[3]
        ]
        _write_tdf(
            tdata,
            "settings",
            s[0],
            [
                s[1],
                _crypt(
                    b"".join(struct.pack(">I", k) + v for k, v in blocks),
                    s[2],
                    enc=True,
                ),
            ],
        )
        return print(f"unmounted Telegram theme from {tdata}")
    ver, salt, key, blocks = s or (
        DEFAULT_VER,
        (sl := secrets.token_bytes(32)),
        hashlib.pbkdf2_hmac("sha1", b"", sl, 4, 256),
        [],
    )
    bm = dict(blocks)
    td, tn, _ = struct.unpack(">QQI", bm[DBI_THEME]) if DBI_THEME in bm else (0, 0, 1)
    bd, bn = struct.unpack(">QQ", bm[DBI_BG]) if DBI_BG in bm else (0, 0)
    while not tn:
        if (cand := secrets.randbits(64)) and not any(
            (tdata / f"{_kname(cand)}{x}").exists() for x in ("s", "0", "1")
        ):
            tn = cand
    _rm_key(tdata, bn)
    payload = b"".join(
        [
            _qb(_theme_zip(theme, bg)),
            _qb("special://new_tag".encode("utf-16-be")),
            _qb(None),
            _qb(None),
            struct.pack(">QQ", 0, 0),
            _qb(None),
            _qb(None),
            struct.pack(">Qiii", 0, 0, 0, 0),
            _qb(None),
            _qb(None),
            struct.pack(">I", 0),
            _qb(None),
        ]
    )
    _write_tdf(tdata, _kname(tn), ver, [_crypt(payload, key, enc=True)])
    updates = {
        DBI_THEME: struct.pack(">QQI", td, tn, 1),
        DBI_BG: struct.pack(">QQ", bd, 0),
    }
    blocks = [(k, updates.pop(k, v)) for k, v in blocks] + list(updates.items())
    _write_tdf(
        tdata,
        "settings",
        ver,
        [
            salt,
            _crypt(
                b"".join(struct.pack(">I", k) + v for k, v in blocks), key, enc=True
            ),
        ],
    )
    print(f"mounted Telegram theme ({theme.name} + {bg.name}) -> {tdata}")


if __name__ == "__main__":
    p = argparse.ArgumentParser(
        description="Mount or unmount Telegram Desktop theme + background in tdata."
    )
    p.add_argument("--check", action="store_true")
    p.add_argument("--uninstall", action="store_true")
    p.add_argument("--tdata", type=Path)
    p.add_argument("--theme", type=Path, default=ROOT / "gruvbox.tdesktop-theme")
    p.add_argument("--bg", type=Path, default=ROOT / "bg.png")
    a = p.parse_args()
    tdata = a.tdata.expanduser() if a.tdata else _find_tdata()
    sys.exit(
        (0 if check_mounted(tdata, a.theme, a.bg) else 1)
        if a.check
        else (
            mount(
                tdata,
                a.theme,
                a.bg,
                uninstall=a.uninstall,
                allow_running=a.tdata is not None,
            )
            or 0
        )
    )
