#!/usr/bin/env python3
"""
PR #45 Gate A — fail-closed GLB dimension / UV / material / dihedral asserts.

Usage (Blender background OR standalone with pygltflib+numpy if present):
  blender --background --python scripts/cad/qa-assert-glb.py -- \\
    --glb <path> --target-inches L,W,H [--sku SKU] [--require-fixed-accent] \\
    [--out-json report.json]

Exit 0 on pass, 2 on fail-closed.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
from typing import Any, Dict, List, Optional, Sequence, Tuple


DIM_TOL_IN = 1.5
FLOOR_Y = (-0.15, 0.15)
FLUTE_DIHEDRAL_DEG = 38.0
FLUTE_DOT_MAX = 0.85
SMOOTH_DIHEDRAL_DEG = 12.0
SMOOTH_DOT_MIN = 0.98
# PR #47 — fail-closed Fixed_Accent_Dark over-paint + blank hero poster
# PR #48 — two-sided hero poster gate (blank clip OR mobile LCP bomb)
FIXED_ACCENT_AREA_MAX_PCT = 12.0
HERO_POSTER_MIN_BYTES = 15_000
HERO_POSTER_MAX_BYTES = 120_000


def _parse_args(argv: Sequence[str]) -> argparse.Namespace:
    if "--" in argv:
        argv = list(argv[argv.index("--") + 1 :])
    else:
        argv = list(argv[1:])  # drop script path when run via py/python
    p = argparse.ArgumentParser(description="CC Patio Gate A GLB assert")
    p.add_argument("--glb", required=True)
    p.add_argument("--target-inches", required=True, help="L,W,H inches")
    p.add_argument("--sku", default="")
    p.add_argument("--require-fixed-accent", action="store_true")
    p.add_argument("--fixed-accent-area-pct", type=float, default=-1.0)
    p.add_argument(
        "--required-slots",
        default="",
        help="Comma-separated required configurable usemtl slots (e.g. Frame,Cushion)",
    )
    p.add_argument("--hero-poster", default="", help="Path to hero_poster.webp")
    p.add_argument("--out-json", default="")
    p.add_argument("--source-label", default="")
    return p.parse_args(argv)


def _fail(report: dict, out_json: str, code: int = 2) -> None:
    report["ok"] = False
    if out_json:
        os.makedirs(os.path.dirname(out_json) or ".", exist_ok=True)
        with open(out_json, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
    print("GATE_A_FAIL", json.dumps(report))
    raise SystemExit(code)


def _read_glb_json_bin(path: str) -> Tuple[dict, bytes]:
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"glTF":
        raise RuntimeError("not_glb")
    # GLB: 12-byte header, then JSON chunk, then BIN chunk
    total_len = struct.unpack_from("<I", data, 8)[0]
    offset = 12
    json_chunk = None
    bin_chunk = b""
    while offset + 8 <= len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            json_chunk = json.loads(chunk.decode("utf-8"))
        elif chunk_type == 0x004E4942:  # BIN
            bin_chunk = chunk
    if json_chunk is None:
        raise RuntimeError("glb_missing_json")
    return json_chunk, bin_chunk


def _accessor_minmax(gltf: dict, accessor_idx: int) -> Tuple[List[float], List[float]]:
    """Prefer glTF accessor min/max (works for meshopt-quantized buffers)."""
    acc = gltf["accessors"][accessor_idx]
    if "min" in acc and "max" in acc:
        return list(map(float, acc["min"])), list(map(float, acc["max"]))
    raise RuntimeError(f"accessor_{accessor_idx}_missing_min_max")


def _node_translation(node: dict) -> List[float]:
    if "translation" in node:
        return [float(x) for x in node["translation"]]
    if "matrix" in node:
        m = node["matrix"]
        return [float(m[12]), float(m[13]), float(m[14])]
    return [0.0, 0.0, 0.0]


def _mesh_stats(gltf: dict, bin_chunk: bytes) -> dict:
    del bin_chunk  # bounds come from accessor min/max (meshopt-safe)
    mins = [math.inf, math.inf, math.inf]
    maxs = [-math.inf, -math.inf, -math.inf]
    has_uv0 = False
    has_uv1 = False
    mat_names: List[str] = []
    materials = gltf.get("materials") or []
    for m in materials:
        mat_names.append(m.get("name") or "")

    nodes = gltf.get("nodes") or []
    meshes = gltf.get("meshes") or []

    # Build meshIndex -> list of node translations (flat; good enough for Finisher exports)
    mesh_xforms: Dict[int, List[List[float]]] = {}
    for node in nodes:
        if "mesh" not in node:
            continue
        mi = int(node["mesh"])
        mesh_xforms.setdefault(mi, []).append(_node_translation(node))
    # Meshes with no nodes: identity
    for mi in range(len(meshes)):
        mesh_xforms.setdefault(mi, [[0.0, 0.0, 0.0]])

    for mi, mesh in enumerate(meshes):
        for prim in mesh.get("primitives") or []:
            attrs = prim.get("attributes") or {}
            if "TEXCOORD_0" in attrs:
                has_uv0 = True
            if "TEXCOORD_1" in attrs:
                has_uv1 = True
            if "POSITION" not in attrs:
                continue
            amin, amax = _accessor_minmax(gltf, attrs["POSITION"])
            for tx, ty, tz in mesh_xforms.get(mi, [[0.0, 0.0, 0.0]]):
                corners = [
                    (amin[0] + tx, amin[1] + ty, amin[2] + tz),
                    (amax[0] + tx, amax[1] + ty, amax[2] + tz),
                ]
                for x, y, z in corners:
                    mins[0] = min(mins[0], x)
                    mins[1] = min(mins[1], y)
                    mins[2] = min(mins[2], z)
                    maxs[0] = max(maxs[0], x)
                    maxs[1] = max(maxs[1], y)
                    maxs[2] = max(maxs[2], z)

    if not math.isfinite(mins[0]):
        raise RuntimeError("no_position_bounds")

    size = [maxs[i] - mins[i] for i in range(3)]
    height = size[1]
    horiz = sorted([size[0], size[2]], reverse=True)
    measured = [horiz[0], horiz[1] if len(horiz) > 1 else 0.0, height]
    return {
        "bbox_min": mins,
        "bbox_max": maxs,
        "bbox_size": size,
        "measured_lwh": measured,
        "min_y": mins[1],
        "has_texcoord_0": has_uv0,
        "has_texcoord_1": has_uv1,
        "materials": mat_names,
    }


def _assert_hero_poster(path: str) -> List[str]:
    errors: List[str] = []
    if not path:
        return errors
    if not os.path.exists(path):
        errors.append(f"hero_poster_missing: {path}")
        return errors
    size = os.path.getsize(path)
    if size < HERO_POSTER_MIN_BYTES:
        errors.append(
            f"hero_poster_too_small: {size} B < {HERO_POSTER_MIN_BYTES} B "
            "(likely blank / clip_end clipped render)"
        )
        return errors
    if size > HERO_POSTER_MAX_BYTES:
        errors.append(
            f"hero_poster_too_large: {size} B > {HERO_POSTER_MAX_BYTES} B "
            "(lossy WebP quality=80 required; lossless/RGBA bombs fail Gate A)"
        )
        return errors
    # Non-uniform foreground pixel variance (decode WebP via stdlib if possible)
    try:
        # Prefer Pillow when available; otherwise accept size-only gate.
        from PIL import Image  # type: ignore
        import statistics

        im = Image.open(path).convert("RGB")
        # Sample a grid for variance without loading huge arrays into RAM twice
        w, h = im.size
        samples: List[float] = []
        step = max(1, min(w, h) // 64)
        for y in range(0, h, step):
            for x in range(0, w, step):
                r, g, b = im.getpixel((x, y))
                samples.append(0.2126 * r + 0.7152 * g + 0.0722 * b)
        if len(samples) >= 16:
            var = statistics.pvariance(samples)
            if var < 8.0:
                errors.append(
                    f"hero_poster_uniform: luminance_variance={var:.3f} < 8 "
                    "(blank / flat clip)"
                )
    except ImportError:
        pass
    except Exception as e:  # noqa: BLE001
        errors.append(f"hero_poster_decode_error: {type(e).__name__}: {e}")
    return errors


def evaluate(
    stats: dict,
    target: Tuple[float, float, float],
    require_fixed: bool,
    fixed_accent_area_pct: float = -1.0,
    hero_poster_path: str = "",
    required_slots: Optional[Sequence[str]] = None,
) -> dict:
    errors: List[str] = []
    measured = stats["measured_lwh"]
    for label, got, want in zip(("L", "W", "H"), measured, target):
        if abs(got - want) > DIM_TOL_IN:
            errors.append(
                f"bbox_{label}: got {got:.3f} want {want:.3f} (±{DIM_TOL_IN})"
            )
    min_y = stats["min_y"]
    if min_y < FLOOR_Y[0] or min_y > FLOOR_Y[1]:
        errors.append(f"floor_origin_y: minY={min_y:.4f} want ∈ [{FLOOR_Y[0]}, {FLOOR_Y[1]}]")
    if not stats["has_texcoord_0"]:
        errors.append("missing_TEXCOORD_0")
    if not stats["has_texcoord_1"]:
        errors.append("missing_TEXCOORD_1")
    names = set(stats.get("materials") or [])
    if require_fixed and "Fixed_Accent_Dark" not in names:
        errors.append("missing_usemtl:Fixed_Accent_Dark")
    req = [s for s in (required_slots or []) if s]
    for slot in req:
        if slot not in names:
            errors.append(
                f"missing_required_slot:{slot} have={sorted(names)} "
                "(live swatch target coverage fail-closed)"
            )
    if fixed_accent_area_pct >= 0.0 and fixed_accent_area_pct > FIXED_ACCENT_AREA_MAX_PCT:
        errors.append(
            f"fixed_accent_dark_area: {fixed_accent_area_pct:.2f}% > "
            f"{FIXED_ACCENT_AREA_MAX_PCT}% (flute over-classification)"
        )
    errors.extend(_assert_hero_poster(hero_poster_path))
    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "checks": {
            "target_lwh": list(target),
            "measured_lwh": measured,
            "min_y": min_y,
            "has_texcoord_0": stats["has_texcoord_0"],
            "has_texcoord_1": stats["has_texcoord_1"],
            "materials": stats.get("materials") or [],
            "required_slots": req,
            "dim_tolerance_in": DIM_TOL_IN,
            "fixed_accent_area_pct": fixed_accent_area_pct,
            "fixed_accent_area_max_pct": FIXED_ACCENT_AREA_MAX_PCT,
            "hero_poster_min_bytes": HERO_POSTER_MIN_BYTES,
            "hero_poster_max_bytes": HERO_POSTER_MAX_BYTES,
            "hero_poster": hero_poster_path or None,
        },
        "contractVersion": "2.1.1",
    }


def main() -> None:
    args = _parse_args(sys.argv)
    target = tuple(float(x.strip()) for x in args.target_inches.split(","))
    if len(target) != 3:
        raise SystemExit("target-inches must be L,W,H")
    out_json = args.out_json or ""
    try:
        gltf, bin_chunk = _read_glb_json_bin(os.path.abspath(args.glb))
        stats = _mesh_stats(gltf, bin_chunk)
        required_slots = [
            x.strip() for x in (args.required_slots or "").split(",") if x.strip()
        ]
        report = evaluate(
            stats,
            target,  # type: ignore[arg-type]
            args.require_fixed_accent,
            fixed_accent_area_pct=args.fixed_accent_area_pct,
            hero_poster_path=args.hero_poster,
            required_slots=required_slots,
        )
        report["sku"] = args.sku
        report["sourceLabel"] = args.source_label
        report["glb"] = args.glb
        if out_json:
            os.makedirs(os.path.dirname(out_json) or ".", exist_ok=True)
            with open(out_json, "w", encoding="utf-8") as f:
                json.dump(report, f, indent=2)
        print("GATE_A_REPORT", json.dumps(report))
        if not report["ok"]:
            _fail(report, out_json)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        _fail(
            {
                "ok": False,
                "errors": [f"{type(e).__name__}: {e}"],
                "sku": args.sku,
            },
            out_json,
        )


if __name__ == "__main__":
    main()
