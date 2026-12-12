#!/usr/bin/env python3
"""
PR #44 — studio_showroom.hdr (256×128 RGBE, RLE, <= 45 KB).
Upper: neutral softboxes; lower: warm Scottsdale travertine (#DFD5C7 @ 0.38).
"""
from __future__ import annotations

import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "public" / "3d" / "hdri" / "studio_showroom.hdr"
W, H = 256, 128


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def float_to_rgbe(r: float, g: float, b: float) -> tuple[int, int, int, int]:
    v = max(r, g, b)
    if v < 1e-32:
        return (0, 0, 0, 0)
    exp = int(math.floor(math.log2(v))) + 1
    f = 256.0 / (2**exp)
    return (
        min(255, max(0, int(r * f))),
        min(255, max(0, int(g * f))),
        min(255, max(0, int(b * f))),
        exp + 128,
    )


def rle_channel(channel: list[int]) -> bytes:
    """Radiance new-style RLE for one channel of a scanline."""
    out = bytearray()
    i = 0
    n = len(channel)
    while i < n:
        run_val = channel[i]
        run_len = 1
        while i + run_len < n and channel[i + run_len] == run_val and run_len < 127:
            run_len += 1
        if run_len >= 4:
            out.append(128 + run_len)
            out.append(run_val)
            i += run_len
            continue
        # non-run dump
        j = i
        while j < n:
            # peek upcoming run
            k = 1
            while j + k < n and channel[j + k] == channel[j] and k < 127:
                k += 1
            if k >= 4:
                break
            j += 1
            if j - i >= 128:
                break
        dump_len = max(1, j - i)
        out.append(dump_len)
        out.extend(channel[i : i + dump_len])
        i += dump_len
    return bytes(out)


def main() -> int:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tr = srgb_to_linear(0xDF / 255) * 0.38
    tg = srgb_to_linear(0xD5 / 255) * 0.38
    tb = srgb_to_linear(0xC7 / 255) * 0.38

    header = (
        b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nGAMMA=1.0\nEXPOSURE=1.0\n\n"
        + f"-Y {H} +X {W}\n".encode("ascii")
    )
    body = bytearray()
    for y in range(H):
        v = (y + 0.5) / H
        elev = (0.5 - v) * math.pi
        rs: list[int] = []
        gs: list[int] = []
        bs: list[int] = []
        es: list[int] = []
        for x in range(W):
            u = (x + 0.5) / W
            if elev > 0.05:
                key = 1.05 + 0.25 * math.cos(u * math.pi * 2)
                fill = 0.5
                r = g = b = max(0.18, key * 0.5 + fill * 0.32)
            elif elev < -0.05:
                r, g, b = tr, tg, tb
            else:
                t = (elev + 0.05) / 0.1
                sky = 0.65
                r = sky * t + tr * (1 - t)
                g = sky * t + tg * (1 - t)
                b = sky * t + tb * (1 - t)
            re, ge, be, ee = float_to_rgbe(r, g, b)
            rs.append(re)
            gs.append(ge)
            bs.append(be)
            es.append(ee)
        # new-RLE scanline header: 2, 2, hi(width), lo(width)
        body.append(2)
        body.append(2)
        body.append((W >> 8) & 0xFF)
        body.append(W & 0xFF)
        body.extend(rle_channel(rs))
        body.extend(rle_channel(gs))
        body.extend(rle_channel(bs))
        body.extend(rle_channel(es))

    OUT.write_bytes(header + body)
    size = OUT.stat().st_size
    print(f"Wrote {OUT} ({size} bytes)")
    if size > 45_000:
        print(f"FAIL: HDRI {size} > 45 KB")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
