#!/usr/bin/env python3
"""General-purpose image (raster & SVG) to animated .ascii transformer and player."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
from pathlib import Path
import re
import sys
import time
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image, ImageDraw, ImageOps

Color = tuple[int, int, int]

# Terminal character cells are typically ~2.4 units tall by 1 unit wide
# (accounting for monospace advance width and terminal line height).
DEFAULT_CHAR_ASPECT = 2.4
DEFAULT_WIDTH = 80
DEFAULT_RAMP = ".,:-~=+*#%@"
DEFAULT_MAX_COLORS = 32
DEFAULT_BG_THRESHOLD = 60.0
DEFAULT_ALPHA_THRESHOLD = 0.25
DEFAULT_SUPERSAMPLE = 4
DEFAULT_FPS = 25.0
DEFAULT_FRAMES = 60
DEFAULT_BAND_WIDTH = 8.0
DEFAULT_SHIMMER_STRENGTH = 0.85
FALLBACK_COLOR: Color = (200, 200, 200)
WHITE: Color = (255, 255, 255)

FILE_MAGIC = "ASCII-ANIM v1"
# Printable non-space palette keys (alphanumeric first for readability, then symbols)
PALETTE_KEYS = (
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    "!$%&()*+,-./:;<>?@^_`{|}~"
)

_TRANSFORM_RE = re.compile(r"([a-zA-Z]+)\s*\(([^)]*)\)")
_NUMBER_RE = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
_PATH_TOKEN_RE = re.compile(r"[MmLlHhVvZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


@dataclass(frozen=True)
class GradientStop:
    offset: float
    color: Color
    opacity: float = 1.0


@dataclass(frozen=True)
class LinearGradient:
    id: str
    x1: float
    y1: float
    x2: float
    y2: float
    stops: tuple[GradientStop, ...]


@dataclass(frozen=True)
class SvgPath:
    id: str
    points: tuple[tuple[float, float], ...]
    transform: np.ndarray  # 3x3 affine matrix (local -> root SVG)
    fill_gradient: str | None
    fill_color: Color | None
    fill_opacity: float


@dataclass(frozen=True)
class SvgDocument:
    view_box: tuple[float, float, float, float]  # (min_x, min_y, width, height)
    gradients: dict[str, LinearGradient]
    paths: tuple[SvgPath, ...]


@dataclass(frozen=True)
class AsciiAnimation:
    """In-memory representation of a .ascii animation file."""

    width: int
    height: int
    char_aspect: float
    fps: float
    frames: int
    band_width: float
    shimmer_strength: float
    palette: dict[str, Color]
    chars: tuple[str, ...]
    colors: tuple[str, ...]


# ---------------------------------------------------------------------------
# Argument parsers & validators
# ---------------------------------------------------------------------------


def non_negative_float(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid float value: '{value}'") from exc
    if parsed < 0.0:
        raise argparse.ArgumentTypeError(f"Value must be >= 0, got {parsed}")
    return parsed


def positive_float(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid float value: '{value}'") from exc
    if parsed <= 0.0:
        raise argparse.ArgumentTypeError(f"Value must be > 0, got {parsed}")
    return parsed


def unit_float(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid float value: '{value}'") from exc
    if not 0.0 <= parsed <= 1.0:
        raise argparse.ArgumentTypeError(f"Value must be in [0, 1], got {parsed}")
    return parsed


def positive_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid integer value: '{value}'") from exc
    if parsed <= 0:
        raise argparse.ArgumentTypeError(f"Value must be > 0, got {parsed}")
    return parsed


def non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid integer value: '{value}'") from exc
    if parsed < 0:
        raise argparse.ArgumentTypeError(f"Value must be >= 0, got {parsed}")
    return parsed


def palette_size(value: str) -> int:
    parsed = positive_int(value)
    if parsed > len(PALETTE_KEYS):
        raise argparse.ArgumentTypeError(
            f"Palette size must be in 1..{len(PALETTE_KEYS)}, got {parsed}"
        )
    return parsed


def non_empty_ramp(value: str) -> str:
    if not value:
        raise argparse.ArgumentTypeError("Ramp must contain at least one character.")
    if " " in value or "\n" in value or "\r" in value:
        raise argparse.ArgumentTypeError(
            "Ramp must not contain whitespace characters."
        )
    return value


def parse_rgb(value: str) -> Color:
    raw = value.strip()
    if raw.startswith("#"):
        hex_str = raw[1:]
        if len(hex_str) == 3:
            hex_str = "".join(ch * 2 for ch in hex_str)
        if len(hex_str) != 6:
            raise argparse.ArgumentTypeError(
                f"Invalid hex color '{value}'. Expected #RRGGBB or #RGB."
            )
        try:
            r = int(hex_str[0:2], 16)
            g = int(hex_str[2:4], 16)
            b = int(hex_str[4:6], 16)
        except ValueError as exc:
            raise argparse.ArgumentTypeError(
                f"Invalid hex color '{value}'. Expected #RRGGBB or #RGB."
            ) from exc
        return (r, g, b)

    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 3:
        raise argparse.ArgumentTypeError(
            f"Invalid RGB color '{value}'. Expected R,G,B or #RRGGBB."
        )
    try:
        channels = tuple(int(p) for p in parts)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"Invalid RGB color '{value}'. Expected integers in 0..255."
        ) from exc
    if any(c < 0 or c > 255 for c in channels):
        raise argparse.ArgumentTypeError(
            f"RGB channels must be in 0..255, got {channels}."
        )
    return (channels[0], channels[1], channels[2])


def format_hex(color: Color) -> str:
    return f"#{color[0]:02x}{color[1]:02x}{color[2]:02x}"


# ---------------------------------------------------------------------------
# Terminal grid geometry
# ---------------------------------------------------------------------------


def compute_grid_rows(
    img_width: int | float,
    img_height: int | float,
    cols: int,
    char_aspect: float = DEFAULT_CHAR_ASPECT,
) -> int:
    """Compute ASCII row count preserving image proportions for terminal character cells."""
    if img_width <= 0 or img_height <= 0:
        raise ValueError(
            f"Image dimensions must be positive, got {img_width}x{img_height}."
        )
    if cols <= 0:
        raise ValueError(f"Column count must be positive, got {cols}.")
    if char_aspect <= 0.0:
        raise ValueError(f"Character aspect ratio must be > 0, got {char_aspect}.")
    return max(1, int(round(img_height * (cols / img_width) / char_aspect)))


def compute_grid_cols(
    img_width: int | float,
    img_height: int | float,
    rows: int,
    char_aspect: float = DEFAULT_CHAR_ASPECT,
) -> int:
    """Compute ASCII column count for a target row height preserving visual proportions."""
    if img_width <= 0 or img_height <= 0:
        raise ValueError(
            f"Image dimensions must be positive, got {img_width}x{img_height}."
        )
    if rows <= 0:
        raise ValueError(f"Row count must be positive, got {rows}.")
    if char_aspect <= 0.0:
        raise ValueError(f"Character aspect ratio must be > 0, got {char_aspect}.")
    return max(1, int(round(rows * char_aspect * (img_width / img_height))))


def resolve_dimensions(
    src_width: int | float,
    src_height: int | float,
    width: int | None = None,
    height: int | None = None,
    char_aspect: float = DEFAULT_CHAR_ASPECT,
    default_width: int = DEFAULT_WIDTH,
) -> tuple[int, int]:
    """Resolve (cols, rows) in terminal units.

    If only one of `width` or `height` is provided, the other is computed from
    the source image aspect ratio and `char_aspect`. If neither is provided,
    `default_width` is used and `height` is derived from the source image.
    """
    if src_width <= 0 or src_height <= 0:
        raise ValueError(
            f"Source dimensions must be positive, got {src_width}x{src_height}."
        )
    if char_aspect <= 0.0:
        raise ValueError(f"Character aspect ratio must be > 0, got {char_aspect}.")

    if width is not None and height is not None:
        if width <= 0 or height <= 0:
            raise ValueError(
                f"Target dimensions must be positive, got {width}x{height}."
            )
        return width, height
    if width is not None:
        return width, compute_grid_rows(src_width, src_height, width, char_aspect)
    if height is not None:
        return compute_grid_cols(src_width, src_height, height, char_aspect), height

    return default_width, compute_grid_rows(
        src_width, src_height, default_width, char_aspect
    )


# ---------------------------------------------------------------------------
# SVG parsing & rasterization
# ---------------------------------------------------------------------------


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _parse_percent_or_float(value: str | None, default: float) -> float:
    if value is None:
        return default
    raw = value.strip()
    if raw.endswith("%"):
        return float(raw[:-1]) / 100.0
    return float(raw)


def _parse_length(value: str | None) -> float | None:
    if value is None:
        return None
    match = _NUMBER_RE.match(value.strip())
    return float(match.group(0)) if match else None


def parse_transform(transform_str: str | None) -> np.ndarray:
    """Parse an SVG transform attribute into a 3x3 affine matrix."""
    mat = np.eye(3, dtype=np.float64)
    if not transform_str:
        return mat

    for name, raw_args in _TRANSFORM_RE.findall(transform_str):
        nums = [float(x) for x in _NUMBER_RE.findall(raw_args)]
        op = np.eye(3, dtype=np.float64)
        if name == "translate":
            tx = nums[0] if len(nums) >= 1 else 0.0
            ty = nums[1] if len(nums) >= 2 else 0.0
            op[0, 2] = tx
            op[1, 2] = ty
        elif name == "scale":
            sx = nums[0] if len(nums) >= 1 else 1.0
            sy = nums[1] if len(nums) >= 2 else sx
            op[0, 0] = sx
            op[1, 1] = sy
        elif name == "rotate":
            angle = math.radians(nums[0])
            c, s = math.cos(angle), math.sin(angle)
            rot = np.array(
                [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64
            )
            if len(nums) == 3:
                cx, cy = nums[1], nums[2]
                t1 = np.array([[1.0, 0.0, cx], [0.0, 1.0, cy], [0.0, 0.0, 1.0]])
                t2 = np.array([[1.0, 0.0, -cx], [0.0, 1.0, -cy], [0.0, 0.0, 1.0]])
                op = t1 @ rot @ t2
            else:
                op = rot
        elif name == "matrix" and len(nums) == 6:
            a, b, c, d, e, f = nums
            op = np.array([[a, c, e], [b, d, f], [0.0, 0.0, 1.0]], dtype=np.float64)
        else:
            raise ValueError(f"Unsupported SVG transform: {name}({raw_args})")
        mat = mat @ op
    return mat


def parse_path_points(d: str) -> tuple[tuple[float, float], ...]:
    """Parse polygon vertices from an SVG path `d` string (M/L/H/V/Z commands)."""
    tokens = _PATH_TOKEN_RE.findall(d)
    points: list[tuple[float, float]] = []
    idx = 0
    cmd = ""
    cx, cy = 0.0, 0.0
    start_x, start_y = 0.0, 0.0

    while idx < len(tokens):
        tok = tokens[idx]
        if tok.isalpha():
            cmd = tok
            idx += 1
            if cmd in ("Z", "z"):
                cx, cy = start_x, start_y
            continue

        if cmd in ("M", "m", "L", "l"):
            x = float(tokens[idx])
            y = float(tokens[idx + 1])
            idx += 2
            if cmd in ("m", "l"):
                cx += x
                cy += y
            else:
                cx, cy = x, y
            points.append((cx, cy))
            if cmd == "M":
                start_x, start_y = cx, cy
                cmd = "L"
            elif cmd == "m":
                start_x, start_y = cx, cy
                cmd = "l"
        elif cmd in ("H", "h"):
            x = float(tokens[idx])
            idx += 1
            cx = cx + x if cmd == "h" else x
            points.append((cx, cy))
        elif cmd in ("V", "v"):
            y = float(tokens[idx])
            idx += 1
            cy = cy + y if cmd == "v" else y
            points.append((cx, cy))
        else:
            raise ValueError(f"Unsupported SVG path command: '{cmd}'")

    if len(points) >= 2 and points[0] == points[-1]:
        points.pop()
    return tuple(points)


def parse_svg(svg_path: str | Path) -> SvgDocument:
    """Parse viewBox, linear gradients, transforms, and polygon paths from an SVG."""
    tree = ET.parse(svg_path)
    root = tree.getroot()

    vb_attr = root.attrib.get("viewBox")
    if vb_attr:
        vb_nums = [float(x) for x in _NUMBER_RE.findall(vb_attr)]
        if len(vb_nums) != 4:
            raise ValueError(f"Invalid viewBox attribute: '{vb_attr}'")
        view_box = (vb_nums[0], vb_nums[1], vb_nums[2], vb_nums[3])
    else:
        w = _parse_length(root.attrib.get("width"))
        h = _parse_length(root.attrib.get("height"))
        if w is None or h is None:
            raise ValueError("SVG must specify either viewBox or width/height.")
        view_box = (0.0, 0.0, w, h)

    gradients: dict[str, LinearGradient] = {}
    for elem in root.iter():
        if _local_tag(elem.tag) != "linearGradient":
            continue
        grad_id = elem.attrib.get("id")
        if not grad_id:
            continue
        stops: list[GradientStop] = []
        for child in elem:
            if _local_tag(child.tag) != "stop":
                continue
            offset = _parse_percent_or_float(child.attrib.get("offset"), 0.0)
            color = parse_rgb(child.attrib.get("stop-color", "#000000"))
            opacity = float(child.attrib.get("stop-opacity", "1.0"))
            stops.append(GradientStop(offset=offset, color=color, opacity=opacity))
        stops.sort(key=lambda s: s.offset)
        gradients[grad_id] = LinearGradient(
            id=grad_id,
            x1=_parse_percent_or_float(elem.attrib.get("x1"), 0.0),
            y1=_parse_percent_or_float(elem.attrib.get("y1"), 0.0),
            x2=_parse_percent_or_float(elem.attrib.get("x2"), 1.0),
            y2=_parse_percent_or_float(elem.attrib.get("y2"), 0.0),
            stops=tuple(stops),
        )

    paths: list[SvgPath] = []

    def walk(elem: ET.Element, parent_mat: np.ndarray, parent_opacity: float) -> None:
        local_mat = parse_transform(elem.attrib.get("transform"))
        mat = parent_mat @ local_mat
        elem_opacity = parent_opacity * float(elem.attrib.get("opacity", "1.0"))
        tag = _local_tag(elem.tag)

        if tag == "path":
            d = elem.attrib.get("d", "")
            fill = elem.attrib.get("fill", "none").strip()
            fill_opacity = elem_opacity * float(elem.attrib.get("fill-opacity", "1.0"))
            if d and fill and fill.lower() != "none":
                points = parse_path_points(d)
                fill_gradient: str | None = None
                fill_color: Color | None = None
                if fill.startswith("url(#") and fill.endswith(")"):
                    fill_gradient = fill[5:-1]
                else:
                    fill_color = parse_rgb(fill)
                paths.append(
                    SvgPath(
                        id=elem.attrib.get("id", ""),
                        points=points,
                        transform=mat,
                        fill_gradient=fill_gradient,
                        fill_color=fill_color,
                        fill_opacity=fill_opacity,
                    )
                )
        for child in elem:
            walk(child, mat, elem_opacity)

    walk(root, np.eye(3, dtype=np.float64), 1.0)
    return SvgDocument(view_box=view_box, gradients=gradients, paths=tuple(paths))


def _evaluate_linear_gradient(
    grad: LinearGradient,
    local_x: np.ndarray,
    local_y: np.ndarray,
    bbox: tuple[float, float, float, float],
) -> tuple[np.ndarray, np.ndarray]:
    """Evaluate a linearGradient in objectBoundingBox space, returning (rgb, alpha)."""
    min_x, min_y, max_x, max_y = bbox
    bw = max(max_x - min_x, 1e-8)
    bh = max(max_y - min_y, 1e-8)

    u = (local_x - min_x) / bw
    v = (local_y - min_y) / bh

    dx = grad.x2 - grad.x1
    dy = grad.y2 - grad.y1
    denom = dx * dx + dy * dy
    if denom <= 1e-12:
        t = np.zeros_like(u, dtype=np.float32)
    else:
        t = np.clip(((u - grad.x1) * dx + (v - grad.y1) * dy) / denom, 0.0, 1.0).astype(
            np.float32
        )

    offsets = np.array([s.offset for s in grad.stops], dtype=np.float32)
    r_stops = np.array([s.color[0] for s in grad.stops], dtype=np.float32)
    g_stops = np.array([s.color[1] for s in grad.stops], dtype=np.float32)
    b_stops = np.array([s.color[2] for s in grad.stops], dtype=np.float32)
    a_stops = np.array([s.opacity for s in grad.stops], dtype=np.float32)

    r = np.interp(t, offsets, r_stops).astype(np.float32)
    g = np.interp(t, offsets, g_stops).astype(np.float32)
    b = np.interp(t, offsets, b_stops).astype(np.float32)
    a = np.interp(t, offsets, a_stops).astype(np.float32)

    rgb = np.stack([r, g, b], axis=-1)
    return rgb, a


def rasterize_svg(
    doc: SvgDocument,
    cols: int,
    rows: int,
    supersample: int = DEFAULT_SUPERSAMPLE,
) -> tuple[np.ndarray, np.ndarray]:
    """Rasterize an SvgDocument onto a (rows, cols) grid with supersampling.

    Returns (rgb, alpha) where rgb has shape (rows, cols, 3) in 0..255 and
    alpha has shape (rows, cols) in 0..1.
    """
    vb_x, vb_y, vb_w, vb_h = doc.view_box
    hi_w = cols * supersample
    hi_h = rows * supersample

    scale_x = hi_w / vb_w
    scale_y = hi_h / vb_h

    xs = vb_x + (np.arange(hi_w, dtype=np.float64) + 0.5) / scale_x
    ys = vb_y + (np.arange(hi_h, dtype=np.float64) + 0.5) / scale_y
    grid_x, grid_y = np.meshgrid(xs, ys)

    rgb_premul = np.zeros((hi_h, hi_w, 3), dtype=np.float32)
    alpha = np.zeros((hi_h, hi_w), dtype=np.float32)

    for path in doc.paths:
        if len(path.points) < 3:
            continue

        pts_local = np.array(path.points, dtype=np.float64)
        ones = np.ones((len(pts_local), 1), dtype=np.float64)
        pts_world = (path.transform @ np.hstack([pts_local, ones]).T).T[:, :2]

        poly_px = [
            ((float(px) - vb_x) * scale_x, (float(py) - vb_y) * scale_y)
            for px, py in pts_world
        ]
        mask_img = Image.new("L", (hi_w, hi_h), 0)
        ImageDraw.Draw(mask_img).polygon(poly_px, fill=255)
        inside = np.asarray(mask_img, dtype=np.uint8) > 0
        if not np.any(inside):
            continue

        if path.fill_gradient is not None:
            grad = doc.gradients[path.fill_gradient]
            inv_mat = np.linalg.inv(path.transform)
            local_x = (
                inv_mat[0, 0] * grid_x + inv_mat[0, 1] * grid_y + inv_mat[0, 2]
            )
            local_y = (
                inv_mat[1, 0] * grid_x + inv_mat[1, 1] * grid_y + inv_mat[1, 2]
            )
            bbox = (
                float(pts_local[:, 0].min()),
                float(pts_local[:, 1].min()),
                float(pts_local[:, 0].max()),
                float(pts_local[:, 1].max()),
            )
            fill_rgb, fill_a = _evaluate_linear_gradient(grad, local_x, local_y, bbox)
            src_a = (fill_a * path.fill_opacity) * inside
        else:
            assert path.fill_color is not None
            fill_rgb = np.empty((hi_h, hi_w, 3), dtype=np.float32)
            fill_rgb[:, :] = path.fill_color
            src_a = np.where(inside, path.fill_opacity, 0.0).astype(np.float32)

        inv_src_a = 1.0 - src_a
        rgb_premul = fill_rgb * src_a[:, :, None] + rgb_premul * inv_src_a[:, :, None]
        alpha = src_a + alpha * inv_src_a

    cell_premul = rgb_premul.reshape(rows, supersample, cols, supersample, 3).mean(
        axis=(1, 3)
    )
    cell_alpha = alpha.reshape(rows, supersample, cols, supersample).mean(axis=(1, 3))
    safe_alpha = np.maximum(cell_alpha[:, :, None], 1e-6)
    cell_rgb = np.where(cell_alpha[:, :, None] > 1e-6, cell_premul / safe_alpha, 0.0)
    cell_rgb = np.clip(cell_rgb, 0.0, 255.0).astype(np.float32)
    return cell_rgb, cell_alpha.astype(np.float32)


# ---------------------------------------------------------------------------
# Image sampling, luminance, palette extraction & ASCII grid conversion
# ---------------------------------------------------------------------------


def detect_background_color(arr: np.ndarray) -> np.ndarray:
    """Estimate background RGB color from the median of the image border pixels."""
    border = np.concatenate(
        [arr[0, :], arr[-1, :], arr[:, 0], arr[:, -1]],
        axis=0,
    )
    return np.median(border, axis=0).astype(np.float32)


def foreground_mask(
    arr: np.ndarray, bg_color: np.ndarray, bg_threshold: float
) -> np.ndarray:
    """Return a boolean mask of pixels excluded from the background."""
    if bg_threshold <= 0.0:
        return np.ones(arr.shape[:2], dtype=bool)
    dist = np.linalg.norm(arr - bg_color, axis=2)
    return dist >= bg_threshold


def compute_luminance(arr: np.ndarray) -> np.ndarray:
    return 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]


def color_luminance(color: Color) -> float:
    return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]


def normalize_luminance(lum: np.ndarray, fg: np.ndarray) -> np.ndarray:
    if not np.any(fg):
        return np.zeros_like(lum, dtype=np.float32)
    fg_lum = lum[fg]
    lo = float(fg_lum.min())
    hi = float(fg_lum.max())
    return (lum - lo) / (hi - lo + 1e-8)


def luminance_to_ramp_grid(
    lum_norm: np.ndarray,
    fg: np.ndarray,
    ramp: str = DEFAULT_RAMP,
    invert: bool = False,
) -> tuple[str, ...]:
    """Map a normalized luminance array and foreground mask to an ASCII grid."""
    rows, cols = fg.shape
    effective_ramp = ramp[::-1] if invert else ramp
    ramp_len = len(effective_ramp)
    grid: list[str] = []
    for y in range(rows):
        row_chars: list[str] = []
        for x in range(cols):
            if not fg[y, x]:
                row_chars.append(" ")
                continue
            idx = int(round(float(lum_norm[y, x]) * (ramp_len - 1)))
            idx = max(0, min(ramp_len - 1, idx))
            row_chars.append(effective_ramp[idx])
        grid.append("".join(row_chars))
    return tuple(grid)


def build_palette(
    rgb: np.ndarray,
    fg: np.ndarray,
    max_colors: int = DEFAULT_MAX_COLORS,
) -> dict[str, Color]:
    """Quantize foreground RGB colors into a compact keyed palette."""
    if not 1 <= max_colors <= len(PALETTE_KEYS):
        raise ValueError(
            f"max_colors must be in 1..{len(PALETTE_KEYS)}, got {max_colors}"
        )

    if not np.any(fg):
        return {PALETTE_KEYS[0]: FALLBACK_COLOR}

    samples = rgb[fg]
    samples_u8 = np.clip(np.rint(samples), 0, 255).astype(np.uint8)
    unique_colors = np.unique(samples_u8, axis=0)

    if len(unique_colors) <= max_colors:
        colors_list = [tuple(int(c) for c in row) for row in unique_colors]
    else:
        strip = Image.fromarray(samples_u8.reshape(1, -1, 3))
        quantized = strip.quantize(
            colors=max_colors,
            method=Image.Quantize.MEDIANCUT,
            dither=Image.Dither.NONE,
        )
        raw_palette = quantized.getpalette() or []
        used_indices = [int(i) for i in np.unique(np.asarray(quantized))]
        colors_list = [
            (raw_palette[i * 3], raw_palette[i * 3 + 1], raw_palette[i * 3 + 2])
            for i in used_indices
        ]

    # Sort deterministically by luminance then RGB so output is stable
    colors_list.sort(key=lambda c: (color_luminance(c), c))
    return {PALETTE_KEYS[i]: color for i, color in enumerate(colors_list)}


def map_colors_to_palette(
    rgb: np.ndarray, fg: np.ndarray, palette: dict[str, Color]
) -> tuple[str, ...]:
    """Map each foreground cell to the nearest key in `palette`, spaces for background."""
    keys = list(palette.keys())
    pal_arr = np.array([palette[k] for k in keys], dtype=np.float32)

    rows, cols = fg.shape
    diff = rgb[:, :, None, :] - pal_arr[None, None, :, :]
    nearest = np.argmin(np.sum(diff * diff, axis=-1), axis=-1)

    grid: list[str] = []
    for y in range(rows):
        row_chars = [
            keys[int(nearest[y, x])] if fg[y, x] else " " for x in range(cols)
        ]
        grid.append("".join(row_chars))
    return tuple(grid)


def sample_source_image(
    input_path: str | Path,
    width: int | None = None,
    height: int | None = None,
    char_aspect: float = DEFAULT_CHAR_ASPECT,
    bg_color: Color | None = None,
    bg_threshold: float = DEFAULT_BG_THRESHOLD,
    alpha_threshold: float = DEFAULT_ALPHA_THRESHOLD,
    supersample: int = DEFAULT_SUPERSAMPLE,
) -> tuple[np.ndarray, np.ndarray]:
    """Load an SVG or raster image and sample it to (rgb, fg) at resolved terminal dimensions."""
    path = Path(input_path)
    if path.suffix.lower() == ".svg":
        doc = parse_svg(path)
        _, _, vb_w, vb_h = doc.view_box
        cols, rows = resolve_dimensions(
            vb_w, vb_h, width=width, height=height, char_aspect=char_aspect
        )
        rgb, alpha = rasterize_svg(doc, cols=cols, rows=rows, supersample=supersample)
        fg = alpha >= alpha_threshold
        if bg_color is not None and bg_threshold > 0.0:
            fg = fg & foreground_mask(rgb, np.array(bg_color, dtype=np.float32), bg_threshold)
        return rgb, fg

    with Image.open(path) as raw_img:
        transposed = ImageOps.exif_transpose(raw_img)
        has_alpha = (
            "A" in transposed.getbands()
            or "transparency" in transposed.info
        )
        src_w, src_h = transposed.size
        cols, rows = resolve_dimensions(
            src_w, src_h, width=width, height=height, char_aspect=char_aspect
        )

        if has_alpha:
            rgba_full = transposed.convert("RGBA")
            alpha_full = np.asarray(rgba_full, dtype=np.float32)[:, :, 3] / 255.0
            actually_transparent = bool(np.any(alpha_full < 0.999))
        else:
            rgba_full = None
            actually_transparent = False

        if actually_transparent and rgba_full is not None:
            rgba_small = rgba_full.resize((cols, rows), Image.Resampling.LANCZOS)
            arr_rgba = np.asarray(rgba_small, dtype=np.float32)
            rgb = arr_rgba[:, :, :3]
            alpha = arr_rgba[:, :, 3] / 255.0
            fg = alpha >= alpha_threshold
            if bg_color is not None and bg_threshold > 0.0:
                fg = fg & foreground_mask(
                    rgb, np.array(bg_color, dtype=np.float32), bg_threshold
                )
            return rgb, fg

        rgb_img = transposed.convert("RGB")
        full_arr = np.asarray(rgb_img, dtype=np.float32)
        resolved_bg = (
            np.array(bg_color, dtype=np.float32)
            if bg_color is not None
            else detect_background_color(full_arr)
        )
        img_small = rgb_img.resize((cols, rows), Image.Resampling.LANCZOS)
        rgb = np.asarray(img_small, dtype=np.float32)
        fg = foreground_mask(rgb, resolved_bg, bg_threshold)
        return rgb, fg


def generate_animation(
    input_path: str | Path,
    width: int | None = None,
    height: int | None = None,
    char_aspect: float = DEFAULT_CHAR_ASPECT,
    ramp: str = DEFAULT_RAMP,
    invert: bool = False,
    max_colors: int = DEFAULT_MAX_COLORS,
    bg_color: Color | None = None,
    bg_threshold: float = DEFAULT_BG_THRESHOLD,
    alpha_threshold: float = DEFAULT_ALPHA_THRESHOLD,
    supersample: int = DEFAULT_SUPERSAMPLE,
    fps: float = DEFAULT_FPS,
    frames: int = DEFAULT_FRAMES,
    band_width: float = DEFAULT_BAND_WIDTH,
    shimmer_strength: float = DEFAULT_SHIMMER_STRENGTH,
) -> AsciiAnimation:
    """Transform an image (SVG or raster) into an AsciiAnimation."""
    rgb, fg = sample_source_image(
        input_path=input_path,
        width=width,
        height=height,
        char_aspect=char_aspect,
        bg_color=bg_color,
        bg_threshold=bg_threshold,
        alpha_threshold=alpha_threshold,
        supersample=supersample,
    )
    rows, cols = fg.shape
    lum_norm = normalize_luminance(compute_luminance(rgb), fg)
    chars = luminance_to_ramp_grid(lum_norm, fg, ramp=ramp, invert=invert)
    palette = build_palette(rgb, fg, max_colors=max_colors)
    colors = map_colors_to_palette(rgb, fg, palette)

    return AsciiAnimation(
        width=cols,
        height=rows,
        char_aspect=char_aspect,
        fps=fps,
        frames=frames,
        band_width=band_width,
        shimmer_strength=shimmer_strength,
        palette=palette,
        chars=chars,
        colors=colors,
    )


# ---------------------------------------------------------------------------
# .ascii file serialization & deserialization
# ---------------------------------------------------------------------------


def serialize_ascii_animation(anim: AsciiAnimation) -> str:
    """Encode an AsciiAnimation into the .ascii text file format."""
    lines = [
        FILE_MAGIC,
        f"width={anim.width}",
        f"height={anim.height}",
        f"char_aspect={anim.char_aspect}",
        f"fps={anim.fps}",
        f"frames={anim.frames}",
        f"band_width={anim.band_width}",
        f"shimmer_strength={anim.shimmer_strength}",
        "[palette]",
    ]
    for key, color in anim.palette.items():
        lines.append(f"{key}={format_hex(color)}")
    lines.append("[chars]")
    lines.extend(anim.chars)
    lines.append("[colors]")
    lines.extend(anim.colors)
    return "\n".join(lines) + "\n"


def parse_ascii_animation(text: str) -> AsciiAnimation:
    """Decode a .ascii animation file into an AsciiAnimation."""
    raw_lines = text.splitlines()
    if not raw_lines or raw_lines[0].strip() != FILE_MAGIC:
        raise ValueError(f"Invalid .ascii file header; expected '{FILE_MAGIC}'.")

    meta: dict[str, str] = {}
    palette: dict[str, Color] = {}
    chars: list[str] = []
    colors: list[str] = []

    section = "header"
    expected_height: int | None = None
    for line in raw_lines[1:]:
        if section == "header":
            if line == "[palette]":
                try:
                    expected_height = int(meta["height"])
                except KeyError as exc:
                    raise ValueError(f"Missing required header field: {exc}") from exc
                section = "palette"
                continue
            if not line.strip():
                continue
            if "=" not in line:
                raise ValueError(f"Malformed header line: {line!r}")
            k, v = line.split("=", 1)
            meta[k.strip()] = v.strip()
        elif section == "palette":
            if line == "[chars]":
                section = "chars"
                continue
            if not line.strip():
                continue
            if len(line) < 3 or line[1] != "=":
                raise ValueError(f"Malformed palette entry: {line!r}")
            key = line[0]
            if key == " ":
                raise ValueError("Palette key cannot be a space character.")
            try:
                palette[key] = parse_rgb(line[2:])
            except argparse.ArgumentTypeError as exc:
                raise ValueError(str(exc)) from exc
        elif section == "chars":
            if line == "[colors]" and (
                expected_height is None or len(chars) >= expected_height
            ):
                section = "colors"
                continue
            chars.append(line)
        elif section == "colors":
            colors.append(line)

    try:
        width = int(meta["width"])
        height = int(meta["height"])
    except KeyError as exc:
        raise ValueError(f"Missing required header field: {exc}") from exc

    char_aspect = float(meta.get("char_aspect", DEFAULT_CHAR_ASPECT))
    fps = float(meta.get("fps", DEFAULT_FPS))
    frames = int(meta.get("frames", DEFAULT_FRAMES))
    band_width = float(meta.get("band_width", DEFAULT_BAND_WIDTH))
    shimmer_strength = float(meta.get("shimmer_strength", DEFAULT_SHIMMER_STRENGTH))

    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid dimensions {width}x{height} in .ascii file.")
    if len(chars) != height or len(colors) != height:
        raise ValueError(
            f"Grid height mismatch: header={height}, chars={len(chars)}, colors={len(colors)}."
        )
    for idx, (cline, kline) in enumerate(zip(chars, colors)):
        if len(cline) != width or len(kline) != width:
            raise ValueError(
                f"Row {idx} width mismatch: header={width}, chars={len(cline)}, colors={len(kline)}."
            )
        for ch, key in zip(cline, kline):
            if ch != " " and key != " " and key not in palette:
                raise ValueError(f"Unknown palette key {key!r} at row {idx}.")

    return AsciiAnimation(
        width=width,
        height=height,
        char_aspect=char_aspect,
        fps=fps,
        frames=frames,
        band_width=band_width,
        shimmer_strength=shimmer_strength,
        palette=palette,
        chars=tuple(chars),
        colors=tuple(colors),
    )


def save_ascii_animation(anim: AsciiAnimation, output_path: str | Path) -> Path:
    path = Path(output_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(serialize_ascii_animation(anim), encoding="utf-8")
    return path


def load_ascii_animation(input_path: str | Path) -> AsciiAnimation:
    text = Path(input_path).read_text(encoding="utf-8")
    return parse_ascii_animation(text)


# ---------------------------------------------------------------------------
# Palette-derived shimmer gradient & playback renderer
# ---------------------------------------------------------------------------


def lerp_color(a: Color, b: Color, t: float) -> Color:
    t = max(0.0, min(1.0, t))
    return (
        round(a[0] + (b[0] - a[0]) * t),
        round(a[1] + (b[1] - a[1]) * t),
        round(a[2] + (b[2] - a[2]) * t),
    )


def build_shimmer_gradient(palette: dict[str, Color]) -> tuple[Color, ...]:
    """Extract an ordered light gradient from the color palette.

    Sorts unique palette colors by relative luminance and keeps the upper
    (light) half of the palette for the shimmer band halo.
    """
    unique = sorted(set(palette.values()), key=lambda c: (color_luminance(c), c))
    if not unique:
        return (FALLBACK_COLOR,)

    start_idx = len(unique) // 2
    return tuple(unique[start_idx:])


def sample_gradient(gradient: tuple[Color, ...], t: float) -> Color:
    """Sample a piecewise-linear RGB gradient at t in [0, 1]."""
    if len(gradient) == 1:
        return gradient[0]
    t = max(0.0, min(1.0, t))
    scaled = t * (len(gradient) - 1)
    lo = int(math.floor(scaled))
    hi = min(len(gradient) - 1, lo + 1)
    frac = scaled - lo
    return lerp_color(gradient[lo], gradient[hi], frac)


def ansi_fg(color: Color) -> str:
    return f"\033[38;2;{color[0]};{color[1]};{color[2]}m"


def render_frame(
    anim: AsciiAnimation,
    frame: int,
    *,
    frame_count: int | None = None,
    band_width: float | None = None,
    shimmer_strength: float | None = None,
    char_aspect: float | None = None,
    no_color: bool = False,
    animate: bool = True,
    light_gradient: tuple[Color, ...] | None = None,
) -> str:
    """Render a single frame of an AsciiAnimation with palette-derived shimmer."""
    total_frames = max(1, frame_count if frame_count is not None else anim.frames)
    half_width = max(1e-6, band_width if band_width is not None else anim.band_width)
    strength = (
        shimmer_strength if shimmer_strength is not None else anim.shimmer_strength
    )
    aspect = char_aspect if char_aspect is not None else anim.char_aspect
    gradient = (
        light_gradient
        if light_gradient is not None
        else build_shimmer_gradient(anim.palette)
    )

    progress = (frame % total_frames) / total_frames
    front = progress * (anim.width + anim.height * aspect + half_width * 2.0) - half_width

    output: list[str] = []
    for row, (line, color_line) in enumerate(zip(anim.chars, anim.colors)):
        rendered_row: list[str] = []
        for col, (ch, key) in enumerate(zip(line, color_line)):
            if ch == " " or no_color:
                rendered_row.append(ch)
                continue

            base = anim.palette.get(key, FALLBACK_COLOR)
            if animate and strength > 0.0:
                position = col + row * aspect
                shimmer = max(
                    0.0, min(1.0, 1.0 - abs(position - front) / half_width)
                )
                intensity = shimmer * strength
                if intensity > 0.0:
                    palette_light = sample_gradient(gradient, shimmer)
                    light_target = lerp_color(palette_light, WHITE, shimmer)
                    color = lerp_color(base, light_target, intensity)
                else:
                    color = base
            else:
                color = base
            rendered_row.append(ansi_fg(color) + ch + "\033[0m")
        output.append("".join(rendered_row))

    return "\n".join(output)


def play_animation(
    anim: AsciiAnimation,
    *,
    static: bool = False,
    no_color: bool = False,
    fps: float | None = None,
    frames: int | None = None,
    band_width: float | None = None,
    shimmer_strength: float | None = None,
    char_aspect: float | None = None,
    loops: int = 0,
    stream=None,
) -> None:
    """Play an AsciiAnimation on the terminal (or print once when `static=True`)."""
    out = stream if stream is not None else sys.stdout
    light_gradient = build_shimmer_gradient(anim.palette)
    total_frames = max(1, frames if frames is not None else anim.frames)

    if static:
        out.write(
            render_frame(
                anim,
                frame=0,
                frame_count=total_frames,
                band_width=band_width,
                shimmer_strength=shimmer_strength,
                char_aspect=char_aspect,
                no_color=no_color,
                animate=False,
                light_gradient=light_gradient,
            )
            + "\n"
        )
        out.flush()
        return

    target_fps = max(1.0, fps if fps is not None else anim.fps)
    delay = 1.0 / target_fps
    max_frames = loops * total_frames if loops > 0 else None

    out.write("\033[2J\033[?25l")
    frame = 0
    try:
        while max_frames is None or frame < max_frames:
            out.write("\033[H")
            out.write(
                render_frame(
                    anim,
                    frame=frame,
                    frame_count=total_frames,
                    band_width=band_width,
                    shimmer_strength=shimmer_strength,
                    char_aspect=char_aspect,
                    no_color=no_color,
                    animate=True,
                    light_gradient=light_gradient,
                )
            )
            out.flush()
            frame += 1
            if max_frames is None or frame < max_frames:
                time.sleep(delay)
    except KeyboardInterrupt:
        pass
    finally:
        out.write("\033[0m\033[?25h\n")
        out.flush()


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="General-purpose image (raster & SVG) to .ascii animation transformer and player."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # --- generate ---
    gen = subparsers.add_parser(
        "generate",
        help="Generate an encoded .ascii animation file from an image (raster or SVG).",
    )
    gen.add_argument(
        "input",
        help="Path to the source image (.svg, .png, .jpg, .jpeg, .webp, etc.).",
    )
    gen.add_argument(
        "-o",
        "--output",
        default=None,
        help="Output .ascii file path (default: <input_stem>.ascii).",
    )
    gen.add_argument(
        "-W",
        "--width",
        type=positive_int,
        default=None,
        help=(
            "Target width in terminal columns. If omitted and --height is given, "
            f"computed from source aspect ratio (default: {DEFAULT_WIDTH} when both omitted)."
        ),
    )
    gen.add_argument(
        "-H",
        "--height",
        type=positive_int,
        default=None,
        help=(
            "Target height in terminal rows. If omitted, computed from source aspect ratio."
        ),
    )
    gen.add_argument(
        "--char-aspect",
        type=positive_float,
        default=DEFAULT_CHAR_ASPECT,
        help=f"Terminal character cell height-to-width ratio (default: {DEFAULT_CHAR_ASPECT}).",
    )
    gen.add_argument(
        "--ramp",
        type=non_empty_ramp,
        default=DEFAULT_RAMP,
        help="ASCII brightness ramp from dim to bright (default: %(default)r).",
    )
    gen.add_argument(
        "--invert",
        action="store_true",
        help="Invert the brightness ramp mapping.",
    )
    gen.add_argument(
        "--colors",
        type=palette_size,
        default=DEFAULT_MAX_COLORS,
        help=f"Maximum palette colors (1..{len(PALETTE_KEYS)}, default: {DEFAULT_MAX_COLORS}).",
    )
    gen.add_argument(
        "-t",
        "--bg-threshold",
        type=non_negative_float,
        default=DEFAULT_BG_THRESHOLD,
        help=(
            "Euclidean RGB distance threshold for background removal on opaque raster images; "
            f"0 disables exclusion (default: {DEFAULT_BG_THRESHOLD})."
        ),
    )
    gen.add_argument(
        "--bg-color",
        type=parse_rgb,
        default=None,
        help="Explicit background color as R,G,B or #RRGGBB (default: auto-detect border median).",
    )
    gen.add_argument(
        "--alpha-threshold",
        type=unit_float,
        default=DEFAULT_ALPHA_THRESHOLD,
        help=(
            "Minimum alpha coverage in [0, 1] to treat a cell as foreground for SVG/transparent "
            f"images (default: {DEFAULT_ALPHA_THRESHOLD})."
        ),
    )
    gen.add_argument(
        "--supersample",
        type=positive_int,
        default=DEFAULT_SUPERSAMPLE,
        help=f"Supersampling factor per cell for SVG rasterization (default: {DEFAULT_SUPERSAMPLE}).",
    )
    gen.add_argument(
        "--fps",
        type=positive_float,
        default=DEFAULT_FPS,
        help=f"Default animation FPS stored in the .ascii file (default: {DEFAULT_FPS}).",
    )
    gen.add_argument(
        "--frames",
        type=positive_int,
        default=DEFAULT_FRAMES,
        help=f"Default shimmer cycle length in frames (default: {DEFAULT_FRAMES}).",
    )
    gen.add_argument(
        "-b",
        "--band-width",
        type=positive_float,
        default=DEFAULT_BAND_WIDTH,
        help=f"Default shimmer band half-width in columns (default: {DEFAULT_BAND_WIDTH}).",
    )
    gen.add_argument(
        "--shimmer-strength",
        type=unit_float,
        default=DEFAULT_SHIMMER_STRENGTH,
        help=(
            "Default shimmer highlight blend strength in [0, 1] "
            f"(default: {DEFAULT_SHIMMER_STRENGTH})."
        ),
    )

    # --- play ---
    play = subparsers.add_parser(
        "play",
        help="Play an encoded .ascii animation file with palette-derived shimmer.",
    )
    play.add_argument(
        "input",
        help="Path to the .ascii animation file.",
    )
    play.add_argument(
        "--static",
        action="store_true",
        help="Print a single static frame without animating.",
    )
    play.add_argument(
        "--no-color",
        action="store_true",
        help="Disable ANSI 24-bit color output.",
    )
    play.add_argument(
        "--fps",
        type=positive_float,
        default=None,
        help="Override animation frames per second.",
    )
    play.add_argument(
        "--frames",
        type=positive_int,
        default=None,
        help="Override shimmer cycle length in frames.",
    )
    play.add_argument(
        "-b",
        "--band-width",
        type=positive_float,
        default=None,
        help="Override shimmer band half-width in columns.",
    )
    play.add_argument(
        "--shimmer-strength",
        type=unit_float,
        default=None,
        help="Override shimmer highlight blend strength in [0, 1].",
    )
    play.add_argument(
        "--char-aspect",
        type=positive_float,
        default=None,
        help="Override terminal character aspect ratio used for diagonal shimmer.",
    )
    play.add_argument(
        "--loops",
        type=non_negative_int,
        default=0,
        help="Number of shimmer cycles to play before exiting (0 = infinite).",
    )

    return parser


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "generate":
        input_path = Path(args.input)
        output_path = (
            Path(args.output)
            if args.output is not None
            else input_path.with_suffix(".ascii")
        )
        anim = generate_animation(
            input_path=input_path,
            width=args.width,
            height=args.height,
            char_aspect=args.char_aspect,
            ramp=args.ramp,
            invert=args.invert,
            max_colors=args.colors,
            bg_color=args.bg_color,
            bg_threshold=args.bg_threshold,
            alpha_threshold=args.alpha_threshold,
            supersample=args.supersample,
            fps=args.fps,
            frames=args.frames,
            band_width=args.band_width,
            shimmer_strength=args.shimmer_strength,
        )
        saved = save_ascii_animation(anim, output_path)
        print(
            f"Wrote {saved} ({anim.width}x{anim.height}, palette={len(anim.palette)} colors)"
        )
    elif args.command == "play":
        anim = load_ascii_animation(args.input)
        play_animation(
            anim,
            static=args.static,
            no_color=args.no_color,
            fps=args.fps,
            frames=args.frames,
            band_width=args.band_width,
            shimmer_strength=args.shimmer_strength,
            char_aspect=args.char_aspect,
            loops=args.loops,
        )


if __name__ == "__main__":
    main()
