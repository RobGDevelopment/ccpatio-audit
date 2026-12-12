#!/usr/bin/env python3
"""
PR #44 — Deterministic seamless 1024×1024 micro-substrate normal + roughness maps.
Encodes via toktx --t2 --uastc 2 --zcmp 18 --genmipmap (--normal_mode for normals).
"""
from __future__ import annotations

import hashlib
import math
import os
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "public" / "3d" / "substrates"
SIZE = 1024

SUBSTRATES = [
    ("sub_sunbrella_boucle", 1.00, "yarn"),
    ("sub_sunbrella_jacquard", 0.75, "twill"),
    ("sub_ultraleather_pebble", 0.60, "worley"),
    ("sub_powdercoat_matte", 0.40, "orange"),
    ("sub_powdercoat_metallic", 0.50, "flake"),
    ("sub_dekton_honed", 4.00, "pitting"),
    ("sub_rotomold_pe", 0.50, "stipple"),
    ("sub_ironwood_grain", 3.00, "grain"),
]


def find_toktx() -> str:
    env = os.environ.get("TOKTX_PATH")
    if env and Path(env).exists():
        return env
    default = Path(r"C:\Program Files\KTX-Software\bin\toktx.exe")
    if default.exists():
        return str(default)
    return "toktx"


def hash_noise(x: int, y: int, seed: int) -> float:
    # Fast deterministic hash (xxHash-ish mix) — SHA256-per-pixel is unusably slow at 1024².
    n = (x * 374761393 + y * 668265263 + seed * 982451653) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return (n & 0xFF) / 255.0


def value_noise(x: float, y: float, seed: int, scale: float) -> float:
    # Tileable value noise on integer lattice in [0, scale).
    fx = (x % scale + scale) % scale
    fy = (y % scale + scale) % scale
    x0 = int(math.floor(fx)) % SIZE
    y0 = int(math.floor(fy)) % SIZE
    x1 = (x0 + 1) % SIZE
    y1 = (y0 + 1) % SIZE
    tx = fx - math.floor(fx)
    ty = fy - math.floor(fy)
    # Smoothstep
    sx = tx * tx * (3 - 2 * tx)
    sy = ty * ty * (3 - 2 * ty)
    n00 = hash_noise(x0, y0, seed)
    n10 = hash_noise(x1, y0, seed)
    n01 = hash_noise(x0, y1, seed)
    n11 = hash_noise(x1, y1, seed)
    a = n00 * (1 - sx) + n10 * sx
    b = n01 * (1 - sx) + n11 * sx
    return a * (1 - sy) + b * sy


def height_for(kind: str, u: float, v: float, seed: int) -> float:
    if kind == "yarn":
        # Warp/weft cylinders
        warp = abs(math.sin(u * math.pi * 32))
        weft = abs(math.sin(v * math.pi * 32))
        fiber = value_noise(u * 64, v * 64, seed, SIZE) * 0.15
        return 0.55 * max(warp, weft) + fiber
    if kind == "twill":
        # Uniform micro-twill — no albedo-derived trenches
        tw = abs(math.sin((u + v) * math.pi * 48))
        return 0.45 + 0.2 * tw + 0.08 * value_noise(u * 80, v * 80, seed, SIZE)
    if kind == "worley":
        # Coarse cellular pebble
        cell = 12.0
        cx = math.floor(u * cell)
        cy = math.floor(v * cell)
        best = 1.0
        for oy in (-1, 0, 1):
            for ox in (-1, 0, 1):
                nx = (cx + ox) % cell
                ny = (cy + oy) % cell
                px = (nx + hash_noise(int(nx), int(ny), seed)) / cell
                py = (ny + hash_noise(int(ny), int(nx), seed + 7)) / cell
                dx = min(abs(u - px), 1 - abs(u - px))
                dy = min(abs(v - py), 1 - abs(v - py))
                best = min(best, math.sqrt(dx * dx + dy * dy))
        return 0.35 + 0.5 * (1.0 - min(best * 4.0, 1.0))
    if kind == "orange":
        return 0.5 + 0.08 * value_noise(u * 10, v * 10, seed, SIZE)
    if kind == "flake":
        return 0.48 + 0.12 * value_noise(u * 40, v * 8, seed, SIZE)
    if kind == "pitting":
        return 0.5 + 0.05 * value_noise(u * 6, v * 6, seed, SIZE)
    if kind == "stipple":
        return 0.5 + 0.1 * value_noise(u * 50, v * 50, seed, SIZE)
    if kind == "grain":
        # Elongated longitudinal pores
        pore = abs(math.sin(v * math.pi * 18 + value_noise(u * 4, v * 4, seed, SIZE)))
        return 0.4 + 0.25 * pore
    return 0.5


def write_png_rgb(path: Path, pixels: list[tuple[int, int, int]]) -> None:
    """Minimal RGB PNG writer (no deps)."""
    import zlib

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    for y in range(SIZE):
        raw.append(0)  # filter None
        for x in range(SIZE):
            r, g, b = pixels[y * SIZE + x]
            raw.extend((r, g, b))
    ihdr = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def synthesize(name: str, tile_in: float, kind: str, toktx: str) -> dict:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    n_ktx = OUT_DIR / f"{name}_n.ktx2"
    r_ktx = OUT_DIR / f"{name}_r.ktx2"
    if n_ktx.exists() and r_ktx.exists() and n_ktx.stat().st_size > 0 and r_ktx.stat().st_size > 0:
        return {
            "id": name,
            "tile_inches": tile_in,
            "normal_ktx2": str(n_ktx.relative_to(ROOT)).replace("\\", "/"),
            "roughness_ktx2": str(r_ktx.relative_to(ROOT)).replace("\\", "/"),
            "normal_bytes": n_ktx.stat().st_size,
            "roughness_bytes": r_ktx.stat().st_size,
            "skipped": True,
        }
    seed = int(hashlib.sha256(name.encode()).hexdigest()[:8], 16)
    heights = [[0.0] * SIZE for _ in range(SIZE)]
    for y in range(SIZE):
        for x in range(SIZE):
            u = x / SIZE
            v = y / SIZE
            heights[y][x] = height_for(kind, u, v, seed)

    # Normal from height (tileable sobel)
    normals: list[tuple[int, int, int]] = []
    roughness: list[tuple[int, int, int]] = []
    strength = 2.5 if kind in ("yarn", "twill", "grain", "worley") else 1.2
    for y in range(SIZE):
        for x in range(SIZE):
            h_l = heights[y][(x - 1) % SIZE]
            h_r = heights[y][(x + 1) % SIZE]
            h_d = heights[(y - 1) % SIZE][x]
            h_u = heights[(y + 1) % SIZE][x]
            dx = (h_r - h_l) * strength
            dy = (h_u - h_d) * strength
            # n = normalize(-dx, -dy, 1)
            nz = 1.0
            inv = 1.0 / math.sqrt(dx * dx + dy * dy + nz * nz)
            nx = -dx * inv
            ny = -dy * inv
            nz = nz * inv
            normals.append(
                (
                    int((nx * 0.5 + 0.5) * 255),
                    int((ny * 0.5 + 0.5) * 255),
                    int((nz * 0.5 + 0.5) * 255),
                )
            )
            # Roughness: valleys higher
            h = heights[y][x]
            rough = 0.42 + 0.26 * (1.0 - h) if kind == "worley" else 0.5 + 0.2 * (0.5 - h)
            rough = max(0.05, min(0.95, rough))
            g = int(rough * 255)
            roughness.append((g, g, g))

    n_png = OUT_DIR / f"{name}_n.png"
    r_png = OUT_DIR / f"{name}_r.png"
    write_png_rgb(n_png, normals)
    write_png_rgb(r_png, roughness)

    subprocess.check_call(
        [
            toktx,
            "--t2",
            "--uastc",
            "2",
            "--zcmp",
            "18",
            "--genmipmap",
            "--normal_mode",
            "--assign_oetf",
            "linear",
            str(n_ktx),
            str(n_png),
        ]
    )
    subprocess.check_call(
        [
            toktx,
            "--t2",
            "--uastc",
            "2",
            "--zcmp",
            "18",
            "--genmipmap",
            "--assign_oetf",
            "linear",
            str(r_ktx),
            str(r_png),
        ]
    )
    return {
        "id": name,
        "tile_inches": tile_in,
        "normal_ktx2": str(n_ktx.relative_to(ROOT)).replace("\\", "/"),
        "roughness_ktx2": str(r_ktx.relative_to(ROOT)).replace("\\", "/"),
        "normal_bytes": n_ktx.stat().st_size,
        "roughness_bytes": r_ktx.stat().st_size,
    }


def main() -> int:
    toktx = find_toktx()
    try:
        subprocess.check_call([toktx, "--version"])
    except Exception as exc:
        print(f"FAIL-CLOSED: toktx missing ({exc})", file=sys.stderr)
        return 2
    results = []
    for name, tile, kind in SUBSTRATES:
        print(f"Synthesizing {name}…")
        results.append(synthesize(name, tile, kind, toktx))
    for r in results:
        print(
            f"{r['id']}: n={r['normal_bytes']}B r={r['roughness_bytes']}B tile={r['tile_inches']}in"
        )
    print(f"OK {len(results)} substrates → {OUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
