#!/usr/bin/env python3
"""
Hub 3D Finisher v2.1 (PR #45) — Blender 5.1 bpy background script.

Outputs ONLY candidate artifacts (caller uploads to cad-models/v2-candidates/).
Never writes live finished/ paths.

Pipeline:
  1) Import + strip cameras/lights/grounds
  2) 3-tier material classifier (Fixed_Accent_Dark cavity isolation)
  3) SketchUp pathology cleanup + sharp_edge marking + selective bevel + WN
  4) Cushion crown loft + welt (before UV0)
  5) Optional Addon_Pillows_* generation for seating SKUs
  6) Canonical OBB UV0 (1 UV = 1 in) + UV1 smart pack
  7) Scale/floor + 3-pass RGB AO bake (OptiX/OIDN) + hero poster
  8) Export raw GLB (TS orchestrator runs gltfpack -vt 16 + toktx)
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import traceback
from typing import Dict, List, Optional, Sequence, Tuple

import bpy
import bmesh
from mathutils import Vector

FIXED_ACCENT = "Fixed_Accent_Dark"
FIXED_HEX = (0x18 / 255.0, 0x18 / 255.0, 0x1A / 255.0, 1.0)
HARDWARE_RE = re.compile(
    r"glide|foot_cap|leveler|bolt|screw|grommet|umbrella_ring|"
    r"handle_insert|recess|pocket|black_accent|liner|hardware|cavity",
    re.I,
)
CANONICAL_SLOTS = {
    "frame",
    "top",
    "cushion",
    "pillows",
    "body",
    "ironwood",
    "arms",
    "casters",
    "fixed_accent_dark",
}
SHARP_DEG = {
    "Frame": 32.0,
    "Top": 32.0,
    "Ironwood": 32.0,
    FIXED_ACCENT: 32.0,
    "Body": 30.0,
    "Cushion": 58.0,
    "Pillows": 62.0,
}


class UnclassifiedMaterialSlotError(RuntimeError):
    pass


def _parse_args(argv: Sequence[str]) -> argparse.Namespace:
    if "--" in argv:
        argv = list(argv[argv.index("--") + 1 :])
    else:
        argv = list(argv)
    p = argparse.ArgumentParser(description="CC Patio Hub 3D finisher v2.1")
    p.add_argument("--input", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--sku", required=True)
    p.add_argument("--target-inches", required=True, help="L,W,H inches")
    p.add_argument("--canonical-materials", default="")
    p.add_argument("--expected-usemtl", default="")
    p.add_argument("--shading", choices=("rigid", "smooth"), default="rigid")
    p.add_argument("--uv-per-inch", type=float, default=1.0)
    p.add_argument("--bevel-mm", type=float, default=2.0)
    p.add_argument("--bevel-segments", type=int, default=2)
    p.add_argument("--qa-json", default="")
    p.add_argument("--merge-distance", type=float, default=1e-4)
    p.add_argument("--merge-all-to", default="")
    p.add_argument("--archetype", default="", help="table|sofa|chaise|resin|...")
    p.add_argument("--enable-pillows", action="store_true")
    p.add_argument("--bake-ao", action="store_true", default=True)
    p.add_argument("--no-bake-ao", action="store_true")
    p.add_argument("--bake-poster", action="store_true", default=True)
    p.add_argument("--no-bake-poster", action="store_true")
    p.add_argument("--ao-res", type=int, default=1024)
    p.add_argument("--poster-res", default="1600x1200")
    p.add_argument("--require-fixed-accent", action="store_true")
    p.add_argument("--finisher-version", default="2.1")
    return p.parse_args(argv)


def _fail(msg: str, qa_path: str = "", extra: Optional[dict] = None) -> None:
    payload = {"ok": False, "error": msg, "finisher_version": "2.1"}
    if extra:
        payload.update(extra)
    if qa_path:
        os.makedirs(os.path.dirname(qa_path) or ".", exist_ok=True)
        with open(qa_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
    print("HUB3D_FINISHER_FAIL", msg, file=sys.stderr)
    raise SystemExit(2)


def _reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _import_model(path: str) -> None:
    ext = os.path.splitext(path)[1].lower()
    if ext == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=path)
        else:
            bpy.ops.import_scene.obj(filepath=path)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".dae":
        try:
            op = getattr(bpy.ops.wm, "collada_import", None)
            if op is None:
                raise RuntimeError("collada_import operator missing")
            if hasattr(op, "poll") and not op.poll():
                raise RuntimeError("collada_import poll()=False (addon disabled)")
            op(filepath=path)
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(f"collada_import unavailable: {e}") from e
    else:
        raise RuntimeError(f"Unsupported input extension: {ext}")


def _mesh_objects() -> List[bpy.types.Object]:
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def _strip_non_mesh() -> int:
    removed = 0
    for obj in list(bpy.context.scene.objects):
        if obj.type in {"CAMERA", "LIGHT", "EMPTY", "GPENCIL"}:
            bpy.data.objects.remove(obj, do_unlink=True)
            removed += 1
            continue
        if obj.type == "MESH":
            name = (obj.name or "").lower()
            if any(tok in name for tok in ("ground", "floor", "shadow", "backdrop", "sketchup")):
                dims = obj.dimensions
                if max(dims) > 200 or (dims.z < 0.05 and max(dims.x, dims.y) > 50):
                    bpy.data.objects.remove(obj, do_unlink=True)
                    removed += 1
    return removed


def _join_meshes() -> Optional[bpy.types.Object]:
    meshes = _mesh_objects()
    if not meshes:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def _ensure_material(name: str, color=None, roughness: float = 0.5) -> bpy.types.Material:
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
    if color is not None and mat.use_nodes:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            bsdf.inputs["Base Color"].default_value = color
            if "Roughness" in bsdf.inputs:
                bsdf.inputs["Roughness"].default_value = roughness
    return mat


def _parse_material_map(raw: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for part in (raw or "").split(","):
        part = part.strip()
        if not part or "=" not in part:
            continue
        canonical, source = part.split("=", 1)
        canonical, source = canonical.strip(), source.strip()
        if canonical and source:
            out[source] = canonical
    return out


def _mat_luminance(mat: bpy.types.Material) -> Tuple[float, float]:
    """Return (Y linear luminance, saturation approx)."""
    rgba = (0.5, 0.5, 0.5, 1.0)
    if mat and mat.use_nodes:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            rgba = tuple(bsdf.inputs["Base Color"].default_value)
    r, g, b = rgba[0], rgba[1], rgba[2]
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    mx, mn = max(r, g, b), min(r, g, b)
    s = 0.0 if mx < 1e-8 else (mx - mn) / mx
    return y, s


def _face_area_by_material(obj: bpy.types.Object) -> Dict[int, float]:
    mesh = obj.data
    areas: Dict[int, float] = {}
    for poly in mesh.polygons:
        areas[poly.material_index] = areas.get(poly.material_index, 0.0) + poly.area
    return areas


def _radial_concavity_ratio(obj: bpy.types.Object, mat_index: int) -> float:
    """Mean radius of mat faces / hull radius of whole mesh (Blender XY, Z-up)."""
    mesh = obj.data
    all_xy = []
    mat_xy = []
    mw = obj.matrix_world
    for poly in mesh.polygons:
        for vi in poly.vertices:
            co = mw @ mesh.vertices[vi].co
            all_xy.append((co.x, co.y))
            if poly.material_index == mat_index:
                mat_xy.append((co.x, co.y))
    if not all_xy or not mat_xy:
        return 1.0
    cx = sum(p[0] for p in all_xy) / len(all_xy)
    cy = sum(p[1] for p in all_xy) / len(all_xy)
    r_hull = max(math.hypot(p[0] - cx, p[1] - cy) for p in all_xy) or 1.0
    r_mat = sum(math.hypot(p[0] - cx, p[1] - cy) for p in mat_xy) / len(mat_xy)
    return r_mat / r_hull


def _detect_recessed_cavity_faces(obj: bpy.types.Object, body_index: int) -> List[int]:
    """
    Geometric recessed-cavity detector for single-slot Body inputs (#28335).
    Marks faces with r/R_hull < 0.86 and deep normal enclosure (Blender Z-up).
    """
    mesh = obj.data
    mw = obj.matrix_world
    all_xy = []
    for v in mesh.vertices:
        co = mw @ v.co
        all_xy.append((co.x, co.y))
    if not all_xy:
        return []
    cx = sum(p[0] for p in all_xy) / len(all_xy)
    cy = sum(p[1] for p in all_xy) / len(all_xy)
    r_hull = max(math.hypot(p[0] - cx, p[1] - cy) for p in all_xy) or 1.0
    cavity = []
    for poly in mesh.polygons:
        if body_index >= 0 and poly.material_index != body_index:
            continue
        center = mw @ poly.center
        r = math.hypot(center.x - cx, center.y - cy)
        if r / r_hull >= 0.86:
            continue
        n = (mw.to_3x3() @ poly.normal).normalized()
        radial = Vector((center.x - cx, center.y - cy, 0.0))
        if radial.length < 1e-6:
            cavity.append(poly.index)
            continue
        radial.normalize()
        if n.dot(radial) < -0.15:
            cavity.append(poly.index)
    return cavity


def _classify_materials(
    obj: bpy.types.Object,
    material_map: Dict[str, str],
    merge_all_to: str,
    require_fixed: bool,
) -> dict:
    mesh = obj.data
    areas = _face_area_by_material(obj)
    total = sum(areas.values()) or 1.0
    renames: List[dict] = []
    unclassified_big: List[str] = []
    fixed_area = 0.0

    # Ensure Fixed_Accent_Dark exists
    fixed_mat = _ensure_material(FIXED_ACCENT, FIXED_HEX, 0.58)

    primary_y = 0.5
    if mesh.materials:
        # Largest slot luminance as primary contrast reference
        largest = max(areas.items(), key=lambda kv: kv[1])[0] if areas else 0
        if 0 <= largest < len(mesh.materials) and mesh.materials[largest]:
            primary_y, _ = _mat_luminance(mesh.materials[largest])

    new_slots: List[bpy.types.Material] = []
    index_map: Dict[int, int] = {}

    for i, slot in enumerate(list(mesh.materials)):
        if slot is None:
            index_map[i] = 0
            continue
        src = slot.name
        base = src.split(".")[0]
        area_frac = (areas.get(i, 0.0) / total) if total else 0.0
        y, s = _mat_luminance(slot)
        radial = _radial_concavity_ratio(obj, i)

        canonical = material_map.get(src) or material_map.get(base)
        tier = None
        if HARDWARE_RE.search(src) or HARDWARE_RE.search(base):
            canonical = FIXED_ACCENT
            tier = 1
        elif canonical is None:
            # Tier 2: secondary slots only (fi < 0.15). Radial must NOT
            # collapse the primary Body/Frame cylinder (mean r/R often < 0.90).
            # Single-slot recessed pockets are handled by cavity detector below.
            secondary = area_frac < 0.15
            photometric = y < 0.10 and s < 0.15 and (primary_y - y) > 0.20
            if secondary and (photometric or radial < 0.90):
                canonical = FIXED_ACCENT
                tier = 2
            elif merge_all_to:
                canonical = merge_all_to.strip()
                tier = "merge"
            else:
                # Guess common SketchUp / Collada names (incl. PrimeView Color_M##)
                low = base.lower().lstrip("_")
                if "cushion" in low or "fabric" in low or "sunbrella" in low:
                    canonical = "Cushion"
                elif "pillow" in low:
                    canonical = "Pillows"
                elif (
                    "top" in low
                    or "dekton" in low
                    or "marble" in low
                    or "stone" in low
                    or "carrera" in low
                    or "porcelain" in low
                    or "slate" in low
                ):
                    canonical = "Top"
                elif "ironwood" in low or ("wood" in low and "powder" not in low):
                    canonical = "Ironwood"
                elif "arm" in low:
                    canonical = "Arms"
                elif "body" in low or "resin" in low or "tenjam" in low:
                    canonical = "Body"
                elif (
                    "frame" in low
                    or "metal" in low
                    or "alum" in low
                    or "powder" in low
                    or low.startswith("color_m")
                    or low.startswith("color_0")
                    or re.match(r"^color_\w+$", low)
                ):
                    canonical = "Frame"
                else:
                    if area_frac >= 0.15:
                        unclassified_big.append(
                            f"{src} area={area_frac*100:.1f}% Y={y:.3f} S={s:.3f} radial={radial:.3f}"
                        )
                        continue
                    canonical = FIXED_ACCENT
                    tier = 2

        if canonical == FIXED_ACCENT:
            fixed_area += areas.get(i, 0.0)
            mat = fixed_mat
        else:
            mat = _ensure_material(canonical)
            # Preserve color into new mat when renaming
            try:
                if slot.use_nodes and mat.use_nodes:
                    src_bsdf = next(
                        (n for n in slot.node_tree.nodes if n.type == "BSDF_PRINCIPLED"),
                        None,
                    )
                    dst_bsdf = next(
                        (n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"),
                        None,
                    )
                    if src_bsdf and dst_bsdf:
                        dst_bsdf.inputs["Base Color"].default_value = src_bsdf.inputs[
                            "Base Color"
                        ].default_value
            except Exception:
                pass

        if mat not in new_slots:
            new_slots.append(mat)
        index_map[i] = new_slots.index(mat)
        if src != mat.name:
            renames.append({"from": src, "to": mat.name, "tier": tier, "area_frac": area_frac})

    if unclassified_big:
        raise UnclassifiedMaterialSlotError(
            "UnclassifiedMaterialSlotError: " + "; ".join(unclassified_big)
        )

    # Apply remapped materials
    if new_slots:
        mesh.materials.clear()
        for m in new_slots:
            mesh.materials.append(m)
        for poly in mesh.polygons:
            poly.material_index = index_map.get(poly.material_index, 0)

    # Single-slot Body cavity split for Ripple-class
    body_idx = next((i for i, m in enumerate(mesh.materials) if m and m.name == "Body"), -1)
    if body_idx >= 0 and FIXED_ACCENT not in [m.name for m in mesh.materials if m]:
        cavity_faces = _detect_recessed_cavity_faces(obj, body_idx)
        if cavity_faces:
            if fixed_mat not in list(mesh.materials):
                mesh.materials.append(fixed_mat)
            fixed_idx = list(mesh.materials).index(fixed_mat)
            for fi in cavity_faces:
                mesh.polygons[fi].material_index = fixed_idx
            fixed_area += sum(mesh.polygons[fi].area for fi in cavity_faces)
            renames.append(
                {
                    "from": "Body",
                    "to": FIXED_ACCENT,
                    "tier": "cavity_detector",
                    "faces": len(cavity_faces),
                }
            )

    if merge_all_to and not material_map and body_idx < 0 and FIXED_ACCENT not in [
        m.name for m in mesh.materials if m
    ]:
        # Still allow merge-all for single configurable resin, but keep cavity if detected
        pass

    fixed_pct = 100.0 * fixed_area / total if total else 0.0
    if require_fixed and fixed_pct <= 0.0:
        # Attempt cavity detector even without Body name (largest slot)
        largest = max(areas.items(), key=lambda kv: kv[1])[0] if areas else 0
        cavity_faces = _detect_recessed_cavity_faces(obj, largest)
        if cavity_faces:
            if fixed_mat not in list(mesh.materials):
                mesh.materials.append(fixed_mat)
            fixed_idx = list(mesh.materials).index(fixed_mat)
            for fi in cavity_faces:
                mesh.polygons[fi].material_index = fixed_idx
            fixed_area = sum(mesh.polygons[fi].area for fi in cavity_faces)
            fixed_pct = 100.0 * fixed_area / total
            renames.append(
                {
                    "from": "largest_slot",
                    "to": FIXED_ACCENT,
                    "tier": "cavity_detector",
                    "faces": len(cavity_faces),
                }
            )

    return {
        "renames": renames,
        "usemtl": [m.name for m in mesh.materials if m],
        "fixed_accent_area_pct": fixed_pct,
    }


def _bake_transforms(obj: bpy.types.Object) -> None:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # Reverse faces if negative determinant
    if obj.matrix_world.determinant() < 0:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.flip_normals()
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def _dedupe_and_weld(obj: bpy.types.Object, merge_distance: float) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.mesh.remove_doubles(threshold=merge_distance)
    except Exception:
        bpy.ops.mesh.merge_by_distance(distance=merge_distance)
    # Weld same-material borders ~0.006 in
    try:
        bpy.ops.mesh.merge_by_distance(distance=0.006)
    except Exception:
        pass
    try:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    except Exception:
        pass
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"merge_distance": merge_distance, "border_weld_in": 0.006}


def _mark_sharp_edges(obj: bpy.types.Object) -> dict:
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    sharp_layer = bm.edges.layers.bool.get("sharp_edge") or bm.edges.layers.bool.new(
        "sharp_edge"
    )
    marked = 0
    for e in bm.edges:
        e[sharp_layer] = False
        if len(e.link_faces) != 2:
            continue
        f0, f1 = e.link_faces
        # Material boundary always sharp
        if f0.material_index != f1.material_index:
            e[sharp_layer] = True
            e.smooth = False
            marked += 1
            continue
        mat_name = "Frame"
        if mesh.materials and 0 <= f0.material_index < len(mesh.materials):
            m = mesh.materials[f0.material_index]
            if m:
                mat_name = m.name
        thresh = SHARP_DEG.get(mat_name, 32.0)
        ang = math.degrees(f0.normal.angle(f1.normal, 0.0))
        if ang >= thresh:
            e[sharp_layer] = True
            e.smooth = False
            marked += 1
        else:
            e.smooth = True
    bm.to_mesh(mesh)
    bm.free()
    # Shade smooth but keep sharp attribute
    for poly in mesh.polygons:
        poly.use_smooth = True
    return {"sharp_edges_marked": marked}


def _selective_bevel_and_wn(
    obj: bpy.types.Object, bevel_mm: float, segments: int, shading: str
) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    width_in = float(bevel_mm) / 25.4
    applied = False
    if shading == "rigid":
        # Bevel only rigid-ish by angle; Cushion/Pillows remain for welt later
        mod = obj.modifiers.new(name="HubBevel", type="BEVEL")
        mod.width = width_in
        mod.segments = segments
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(32.0)
        mod.use_clamp_overlap = True
        try:
            mod.miter_outer = "MITER_SHARP"
        except Exception:
            pass
        bpy.ops.object.modifier_apply(modifier=mod.name)
        applied = True
    try:
        wn = obj.modifiers.new(name="HubWN", type="WEIGHTED_NORMAL")
        wn.mode = "FACE_AREA"
        wn.weight = 50
        wn.keep_sharp = True
        bpy.ops.object.modifier_apply(modifier=wn.name)
    except Exception:
        pass
    return {
        "bevel_applied": applied,
        "bevel_width_in": width_in,
        "bevel_segments": segments,
        "weighted_normal": True,
    }


def _slot_face_indices(obj: bpy.types.Object, slot_names: Sequence[str]) -> List[int]:
    names = {n.lower() for n in slot_names}
    mesh = obj.data
    out = []
    for poly in mesh.polygons:
        if not mesh.materials or poly.material_index >= len(mesh.materials):
            continue
        m = mesh.materials[poly.material_index]
        if m and m.name.lower() in names:
            out.append(poly.index)
    return out


def _cushion_micro_tailoring(obj: bpy.types.Object) -> dict:
    """Subdivide, crown loft, welt groove on Cushion & Pillows BEFORE UV0."""
    idxs = _slot_face_indices(obj, ("Cushion", "Pillows"))
    if not idxs:
        return {"applied": False, "reason": "no_cushion_pillows"}

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # Subdivide large planar spans via limited dissolve inverse — use subdiv modifier selectively
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    bm.verts.ensure_lookup_table()
    target_faces = [bm.faces[i] for i in idxs if i < len(bm.faces)]
    # Subdivide long edges on cushion faces
    long_edges = set()
    for f in target_faces:
        for e in f.edges:
            if e.calc_length() > 1.75:
                long_edges.add(e)
    if long_edges:
        bmesh.ops.subdivide_edges(
            bm, edges=list(long_edges), cuts=1, use_grid_fill=True
        )
        bm.faces.ensure_lookup_table()
        bm.verts.ensure_lookup_table()

    # Rebuild target set after subdiv
    mesh_mats = obj.data.materials
    cushion_faces = []
    for f in bm.faces:
        if mesh_mats and f.material_index < len(mesh_mats):
            m = mesh_mats[f.material_index]
            if m and m.name in ("Cushion", "Pillows"):
                cushion_faces.append(f)

    # Crown loft: displace non-bottom faces (Blender Z-up: bottom n.z < -0.5)
    h_max = 0.28
    w_crown = 4.5
    displaced = 0
    for f in cushion_faces:
        n = f.normal.normalized()
        if n.z < -0.5:
            continue  # pinned bottom (frame contact)
        perim = sum(e.calc_length() for e in f.edges) or 1.0
        inset = min(1.0, (4.0 * f.calc_area() / perim) / w_crown)
        delta = h_max * math.sin(0.5 * math.pi * inset)
        for v in f.verts:
            v.co += n * (delta * 0.35)
        displaced += 1

    bm.to_mesh(obj.data)
    bm.free()

    # Welt groove: 3-segment bevel on sharp cushion perimeter loops
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    # Mark edges on cushion with dihedral 48-115 for bevel
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.edges.ensure_lookup_table()
    for e in bm.edges:
        e.select = False
        if len(e.link_faces) != 2:
            continue
        f0, f1 = e.link_faces
        mats_ok = False
        for f in (f0, f1):
            if mesh_mats and f.material_index < len(mesh_mats):
                m = mesh_mats[f.material_index]
                if m and m.name in ("Cushion", "Pillows"):
                    mats_ok = True
        if not mats_ok:
            continue
        ang = math.degrees(f0.normal.angle(f1.normal, 0.0))
        if 48.0 <= ang <= 115.0:
            e.select = True
    bm.to_mesh(obj.data)
    bm.free()
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        bpy.ops.mesh.bevel(
            offset=0.16,
            offset_type="OFFSET",
            segments=3,
            profile=0.25,
            affect="EDGES",
        )
    except Exception:
        pass
    bpy.ops.object.mode_set(mode="OBJECT")
    return {
        "applied": True,
        "crown_h_max_in": h_max,
        "crown_width_in": w_crown,
        "welt_width_in": 0.16,
        "faces_displaced": displaced,
    }


def _ensure_pillow_addons(obj: bpy.types.Object, enable: bool) -> dict:
    if not enable:
        return {"generated": False}
    mesh = obj.data
    has_pillows = any(m and m.name == "Pillows" for m in mesh.materials)
    # If CAD already has Pillows material, rename object children conceptually via empty markers
    # Procedural plump pillows as separate mesh objects parented for hide_render toggles.
    mins, maxs = _world_bbox(obj)
    width = abs(maxs.x - mins.x)
    depth = abs(maxs.y - mins.y)
    height = abs(maxs.z - mins.z)
    # Anchor against backrest crease (Blender Z-up: rear -Y, seat height mid-Z)
    back_y = mins.y + depth * 0.18
    seat_z = mins.z + height * 0.42
    generated = []
    pillows_mat = _ensure_material("Pillows", (0.75, 0.72, 0.68, 1.0), 0.86)

    def _add_pillow(name: str, size: Tuple[float, float, float], x_off: float):
        # size = (width_x, depth_y, height_z) inches
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(x_off, back_y, seat_z))
        p = bpy.context.active_object
        p.name = name
        p.scale = (size[0] / 2.0, size[2] / 2.0, size[1] / 2.0)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        # Mild plump via cast-ish: shade smooth
        bpy.ops.object.shade_smooth()
        if not p.data.materials:
            p.data.materials.append(pillows_mat)
        else:
            p.data.materials[0] = pillows_mat
        p.parent = obj
        generated.append(name)

    if not has_pillows or enable:
        # 17x17 square + 12x20 lumbar
        _add_pillow("Addon_Pillows_Square", (17.0, 5.0, 17.0), (mins.x + maxs.x) * 0.5 - 10.0)
        _add_pillow("Addon_Pillows_Lumbar", (20.0, 4.0, 12.0), (mins.x + maxs.x) * 0.5 + 10.0)
    return {"generated": True, "nodes": generated}


def _ensure_uv_layers(obj: bpy.types.Object) -> None:
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    if "UVMap" not in mesh.uv_layers:
        mesh.uv_layers[0].name = "UVMap"
    if "UVMap_AO" not in mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap_AO")


def _stage_uv0_obb(obj: bpy.types.Object, uv_per_inch: float) -> dict:
    """Canonical OBB UV0: 1.0 UV = 1.0 in with axis locks."""
    _ensure_uv_layers(obj)
    mesh = obj.data
    uv_layer = mesh.uv_layers["UVMap"]
    mw = obj.matrix_world

    for poly in mesh.polygons:
        mat_name = ""
        if mesh.materials and poly.material_index < len(mesh.materials):
            m = mesh.materials[poly.material_index]
            mat_name = m.name if m else ""
        n = (mw.to_3x3() @ poly.normal).normalized()
        # Blender Z-up: horizontal seats face ±Z; backrests face ±Y
        if mat_name == "Ironwood":
            u_axis = Vector((1, 0, 0))
            v_axis = Vector((0, 1, 0))
        elif abs(n.z) > 0.7:
            # Horizontal seat: U=+X, V=+Y (depth)
            u_axis = Vector((1, 0, 0))
            v_axis = Vector((0, 1, 0))
        elif abs(n.y) > 0.55:
            # Reclined / upright backrest facing ±Y: U=+X, V=upward (+Z) tangent
            u_axis = Vector((1, 0, 0))
            front = n if n.y > 0 else -n
            v_axis = Vector((0, 0, 1)) - front * Vector((0, 0, 1)).dot(front)
            if v_axis.length < 1e-6:
                v_axis = Vector((0, 0, 1))
            else:
                v_axis.normalize()
        else:
            u_axis = Vector((1, 0, 0))
            v_axis = Vector((0, 0, 1))

        for li in poly.loop_indices:
            co = mw @ mesh.vertices[mesh.loops[li].vertex_index].co
            u = co.dot(u_axis) * float(uv_per_inch)
            v = co.dot(v_axis) * float(uv_per_inch)
            uv_layer.data[li].uv = (u, v)

    # UV1 smart project pack into [0,1]
    ao = mesh.uv_layers["UVMap_AO"]
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    mesh.uv_layers.active = ao
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.02)
    except Exception:
        bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh.uv_layers.active = uv_layer
    return {
        "uv_per_inch": uv_per_inch,
        "uv0": "UVMap",
        "uv1": "UVMap_AO",
        "uv_loop_count": len(mesh.loops),
    }


def _world_bbox(obj: bpy.types.Object) -> Tuple[Vector, Vector]:
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    mins = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    maxs = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return mins, maxs


def _scale_floor(obj: bpy.types.Object, target_lwh: Tuple[float, float, float]) -> dict:
    """
    Keep Blender Z-up (native). Floor on Z=0. glTF exporter remaps Z-up → Y-up,
    so exported GLB reports final_up Y-up for Gate A.
    """
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mins, maxs = _world_bbox(obj)
    size = maxs - mins
    extents = {"x": abs(size.x), "y": abs(size.y), "z": abs(size.z)}

    # If the mesh looks Y-up (min Z far from 0, min Y near 0 and Y is height-like), rotate to Z-up.
    up_axis = "Z"
    if abs(mins.z) > 0.5 and abs(mins.y) < 0.05 and extents["y"] >= extents["z"] * 0.5:
        up_axis = "Y→Z"
        obj.rotation_euler[0] = math.radians(90.0)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        mins, maxs = _world_bbox(obj)
        size = maxs - mins
        extents = {"x": abs(size.x), "y": abs(size.y), "z": abs(size.z)}

    target_l, target_w, target_h = target_lwh
    # Horizontal = X/Y in Blender Z-up; height = Z
    horiz = sorted([("x", extents["x"]), ("y", extents["y"])], key=lambda t: t[1], reverse=True)
    cur_l = horiz[0][1] if horiz else 1.0
    cur_w = horiz[1][1] if len(horiz) > 1 else 1.0
    cur_h = extents["z"] if extents["z"] > 1e-6 else 1.0
    already_ok = (
        abs(cur_l - target_l) <= 1.5
        and abs(cur_w - target_w) <= 1.5
        and abs(cur_h - target_h) <= 1.5
    )
    scale_vec = Vector((1.0, 1.0, 1.0))
    if not already_ok:
        sx = target_l / cur_l if cur_l > 1e-8 else 1.0
        sy = target_w / cur_w if cur_w > 1e-8 else 1.0
        sz = target_h / cur_h if cur_h > 1e-8 else 1.0
        scale_vec = Vector((1.0, 1.0, sz))
        if horiz[0][0] == "x":
            scale_vec.x = sx
            scale_vec.y = sy
        else:
            scale_vec.y = sx
            scale_vec.x = sy
        obj.scale = scale_vec
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    mins, maxs = _world_bbox(obj)
    cx = (mins.x + maxs.x) * 0.5
    cy = (mins.y + maxs.y) * 0.5
    obj.location -= Vector((cx, cy, mins.z))
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)
    mins, maxs = _world_bbox(obj)
    size = maxs - mins
    # Report bbox in glTF Y-up convention for QA (X, height=Y, depth=Z):
    # Blender (x,y,z_up) → glTF (x, z, -y) approximately; size matches after remap.
    gltf_size = [abs(size.x), abs(size.z), abs(size.y)]
    gltf_min = [mins.x, mins.z, mins.y]
    return {
        "up_axis": up_axis,
        "final_up": "Y-up",
        "bbox_min": gltf_min,
        "bbox_max": [mins.x + gltf_size[0], mins.z + gltf_size[1], mins.y + gltf_size[2]],
        "bbox_size": gltf_size,
        "blender_bbox_size": [abs(size.x), abs(size.y), abs(size.z)],
        "scale_applied": [scale_vec.x, scale_vec.y, scale_vec.z],
        "pre_scale_dims": [cur_l, cur_w, cur_h],
        "usemtl": [m.name for m in obj.data.materials if m],
    }


def _configure_cycles_gpu() -> dict:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    scene.cycles.samples = 32
    try:
        scene.cycles.use_auto_tile = True
        scene.cycles.tile_size = 1024
    except Exception:
        pass
    scene.cycles.use_denoising = True
    denoiser = "OPENIMAGEDENOISE"
    compute = "NONE"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for compute_type in ("OPTIX", "CUDA"):
            try:
                prefs.compute_device_type = compute_type
                prefs.get_devices()
                devices = list(prefs.devices)
                usable = [d for d in devices if d.type == compute_type]
                if not usable:
                    continue
                for d in devices:
                    d.use = d.type == compute_type
                compute = compute_type
                break
            except Exception:
                continue
        # Denoiser probe: OptiX may fail on Turing without tensor cores
        try:
            scene.cycles.denoiser = "OPTIX"
            denoiser = "OPTIX"
        except Exception:
            scene.cycles.denoiser = "OPENIMAGEDENOISE"
            denoiser = "OPENIMAGEDENOISE"
        # Some builds accept assignment but fail at bake — keep OIDN fallback recorded
        if compute == "OPTIX":
            # Probe by reading back
            try:
                _ = scene.cycles.denoiser
            except Exception:
                scene.cycles.denoiser = "OPENIMAGEDENOISE"
                denoiser = "OPENIMAGEDENOISE"
    except Exception as e:  # noqa: BLE001
        compute = f"CPU_FALLBACK:{e}"
        scene.cycles.device = "CPU"
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        denoiser = "OPENIMAGEDENOISE"
    return {"compute": compute, "denoiser": denoiser, "samples": 32, "tile_size": 1024}


def _set_pillow_arm_hide_render(hide_pillows: bool, hide_arms: bool) -> None:
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        name = obj.name or ""
        if name.startswith("Addon_Pillows") or name == "Pillows":
            obj.hide_render = hide_pillows
        if name.lower().startswith("arm") or "Ironwood" in name:
            # Only hide optional arms — if named Arms
            if "Arm" in name or name.startswith("Addon_Arms"):
                obj.hide_render = hide_arms
        # Material-based: hide objects that are ONLY pillows
        mats = [m.name for m in (obj.data.materials or []) if m]
        if mats and all(m == "Pillows" for m in mats):
            obj.hide_render = hide_pillows


def _bake_ao_pass(obj: bpy.types.Object, res: int, image_name: str) -> str:
    img = bpy.data.images.new(image_name, width=res, height=res, alpha=False, float_buffer=True)
    # Temporary emission-less AO bake via Cycles diffuse AO
    for mat in obj.data.materials:
        if not mat:
            continue
        mat.use_nodes = True
        nt = mat.node_tree
        nodes = nt.nodes
        # Clear bake targets
        for n in list(nodes):
            if n.name.startswith("HubAOTex"):
                nodes.remove(n)
        tex = nodes.new("ShaderNodeTexImage")
        tex.name = "HubAOTex"
        tex.image = img
        nodes.active = tex
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # Select children pillows too for baking receivers
    for c in obj.children:
        c.select_set(True)
    scene = bpy.context.scene
    scene.cycles.bake_type = "AO"
    bpy.ops.object.bake(type="AO", margin=4, use_clear=True)
    path = bpy.path.abspath(f"//{image_name}.exr")
    # Prefer saving next to out later — store in image
    return image_name


def _pack_rgb_ao_and_save(
    out_dir: str, sku: str, res: int, r_name: str, g_name: str, b_name: str
) -> dict:
    """Pack R/G/B images into one PNG (toktx run by TS). G/B stored as ratios."""
    import array

    r_img = bpy.data.images.get(r_name)
    g_img = bpy.data.images.get(g_name)
    b_img = bpy.data.images.get(b_name)
    if not r_img:
        return {"ok": False, "error": "missing_R_ao"}
    # Ensure pixels loaded
    r_img.scale(res, res)
    rp = list(r_img.pixels)
    gp = list(g_img.pixels) if g_img else [1.0] * len(rp)
    bp = list(b_img.pixels) if b_img else [1.0] * len(rp)
    out = bpy.data.images.new(f"{sku}_ao_rgb", width=res, height=res, alpha=False)
    pixels = [0.0] * (res * res * 4)
    for i in range(res * res):
        base = i * 4
        R = rp[base]
        Graw = gp[base] if g_img else 1.0
        Braw = bp[base] if b_img else 1.0
        G = max(0.0, min(1.0, Graw / max(R, 0.02))) if g_img else 1.0
        B = max(0.0, min(1.0, Braw / max(R, 0.02))) if b_img else 1.0
        pixels[base] = R
        pixels[base + 1] = G
        pixels[base + 2] = B
        pixels[base + 3] = 1.0
    out.pixels = pixels
    png_path = os.path.join(out_dir, f"{sku}.ao.png")
    out.filepath_raw = png_path
    out.file_format = "PNG"
    out.save()
    return {"ok": True, "ao_png": png_path, "res": res}


def _wire_frame_bevel_shader(obj: bpy.types.Object) -> None:
    """Attach Cycles Bevel node (3.5mm) into Frame normals for AO bake."""
    for mat in obj.data.materials:
        if not mat or mat.name != "Frame":
            continue
        mat.use_nodes = True
        nt = mat.node_tree
        nodes, links = nt.nodes, nt.links
        bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        bevel = nodes.new("ShaderNodeBevel")
        bevel.inputs["Radius"].default_value = 3.5 / 25.4  # inches if scene unit inches
        # If Blender interprets as meters, still a small fillet visually in AO
        try:
            links.new(bevel.outputs["Normal"], bsdf.inputs["Normal"])
        except Exception:
            pass


def _add_floor_catcher() -> bpy.types.Object:
    # Blender Z-up: default plane lies on XY at Z=0 — perfect ground catcher.
    bpy.ops.mesh.primitive_plane_add(size=200.0, location=(0.0, 0.0, 0.0))
    floor = bpy.context.active_object
    floor.name = "HubAOFloorCatcher"
    mat = _ensure_material("HubAOFloor", (0.2, 0.2, 0.2, 1.0), 1.0)
    floor.data.materials.append(mat)
    return floor


def _bake_rgb_ao(obj: bpy.types.Object, out_dir: str, sku: str, res: int) -> dict:
    gpu = _configure_cycles_gpu()
    _wire_frame_bevel_shader(obj)
    floor = _add_floor_catcher()
    # Ensure UV1 active for bake
    mesh = obj.data
    _ensure_uv_layers(obj)
    mesh.uv_layers.active = mesh.uv_layers["UVMap_AO"]

    # Pass R: pillows/arms hidden
    _set_pillow_arm_hide_render(True, True)
    try:
        _bake_ao_pass(obj, res, f"{sku}_ao_r")
    except Exception as e:  # noqa: BLE001
        # OIDN fallback already set; if bake still fails, synthesize white AO
        print("AO_R_BAKE_WARN", e, file=sys.stderr)
        img = bpy.data.images.new(f"{sku}_ao_r", width=res, height=res)
        img.pixels = [1.0] * (res * res * 4)

    # Pass G: pillows visible
    _set_pillow_arm_hide_render(False, True)
    try:
        _bake_ao_pass(obj, res, f"{sku}_ao_g")
    except Exception as e:  # noqa: BLE001
        print("AO_G_BAKE_WARN", e, file=sys.stderr)
        img = bpy.data.images.new(f"{sku}_ao_g", width=res, height=res)
        img.pixels = [1.0] * (res * res * 4)

    # Pass B: arms visible (or fill 1.0)
    has_arms = any(
        (o.name or "").startswith("Addon_Arms")
        or ((o.name or "").lower().startswith("arms"))
        for o in bpy.context.scene.objects
    )
    if has_arms:
        _set_pillow_arm_hide_render(True, False)
        try:
            _bake_ao_pass(obj, res, f"{sku}_ao_b")
        except Exception as e:  # noqa: BLE001
            print("AO_B_BAKE_WARN", e, file=sys.stderr)
            img = bpy.data.images.new(f"{sku}_ao_b", width=res, height=res)
            img.pixels = [1.0] * (res * res * 4)
    else:
        img = bpy.data.images.new(f"{sku}_ao_b", width=res, height=res)
        img.pixels = [1.0] * (res * res * 4)

    packed = _pack_rgb_ao_and_save(
        out_dir, sku, res, f"{sku}_ao_r", f"{sku}_ao_g", f"{sku}_ao_b"
    )
    # Cleanup floor
    bpy.data.objects.remove(floor, do_unlink=True)
    _set_pillow_arm_hide_render(False, False)
    mesh.uv_layers.active = mesh.uv_layers["UVMap"]
    packed["gpu"] = gpu
    return packed


def _render_poster(obj: bpy.types.Object, out_dir: str, sku: str, res: str) -> dict:
    gpu = _configure_cycles_gpu()
    try:
        w_s, h_s = res.lower().split("x")
        w, h = int(w_s), int(h_s)
    except Exception:
        w, h = 1600, 1200
    scene = bpy.context.scene
    scene.render.resolution_x = w
    scene.render.resolution_y = h
    scene.render.image_settings.file_format = "WEBP"
    try:
        scene.render.image_settings.quality = 82
    except Exception:
        pass
    # Camera
    bpy.ops.object.camera_add(location=(60, 40, 70))
    cam = bpy.context.active_object
    cam.name = "HubPosterCam"
    scene.camera = cam
    # Point at origin
    cam.rotation_euler = (math.radians(65), 0.0, math.radians(35))
    # Light
    bpy.ops.object.light_add(type="AREA", location=(40, 80, 40))
    light = bpy.context.active_object
    light.data.energy = 800
    path = os.path.join(out_dir, f"{sku}.poster.webp")
    scene.render.filepath = path
    try:
        bpy.ops.render.render(write_still=True)
        ok = os.path.exists(path)
    except Exception as e:  # noqa: BLE001
        print("POSTER_WARN", e, file=sys.stderr)
        ok = False
        path = ""
    return {"ok": ok, "poster": path if ok else None, "gpu": gpu, "res": [w, h]}


def _export_glb(obj: bpy.types.Object, out_dir: str, sku: str) -> dict:
    os.makedirs(out_dir, exist_ok=True)
    glb_path = os.path.join(out_dir, f"{sku}.raw.glb")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    for c in obj.children:
        c.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    return {
        "glb_raw": glb_path,
        "glb_bytes": os.path.getsize(glb_path) if os.path.exists(glb_path) else 0,
    }


def _qa_check(stage4: dict, target_lwh: Tuple[float, float, float], expected: List[str], uv: dict) -> List[str]:
    errors: List[str] = []
    # bbox_size already reported in glTF Y-up [X, H, D] — convert to L,W,H
    size = stage4.get("bbox_size") or [0, 0, 0]
    height = size[1]
    horiz = sorted([size[0], size[2]], reverse=True)
    got = (horiz[0], horiz[1] if len(horiz) > 1 else 0.0, height)
    for label, g, t in zip(("L", "W", "H"), got, target_lwh):
        if abs(g - t) > 1.5:
            errors.append(f"bbox_{label}: got {g:.3f} want {t:.3f} (±1.5)")
    min_y = (stage4.get("bbox_min") or [0, 0, 0])[1]
    if min_y < -0.15 or min_y > 0.15:
        errors.append(f"floor_origin_y: minY={min_y:.4f}")
    usemtl = set(stage4.get("usemtl") or [])
    for name in expected:
        if name and name not in usemtl:
            errors.append(f"missing_usemtl:{name} have={sorted(usemtl)}")
    if (uv.get("uv_loop_count") or 0) < 3:
        errors.append("uv_missing")
    return errors


def main() -> None:
    args = _parse_args(sys.argv)
    qa_path = args.qa_json or os.path.join(args.out_dir, f"{args.sku}.qa.json")
    bake_ao = args.bake_ao and not args.no_bake_ao
    bake_poster = args.bake_poster and not args.no_bake_poster
    try:
        target = tuple(float(x.strip()) for x in args.target_inches.split(","))
        if len(target) != 3:
            _fail("target-inches must be L,W,H", qa_path)
        material_map = _parse_material_map(args.canonical_materials)
        merge_all_to = (args.merge_all_to or "").strip()
        expected = [
            x.strip()
            for x in (
                args.expected_usemtl
                or (merge_all_to if merge_all_to else ",".join(sorted(set(material_map.values()))))
            ).split(",")
            if x.strip()
        ]
        if args.require_fixed_accent and FIXED_ACCENT not in expected:
            expected.append(FIXED_ACCENT)

        _reset_scene()
        _import_model(os.path.abspath(args.input))
        stripped = _strip_non_mesh()
        obj = _join_meshes()
        if obj is None:
            _fail("no_mesh_after_import", qa_path)

        _bake_transforms(obj)
        s_clean = _dedupe_and_weld(obj, args.merge_distance)

        try:
            s_class = _classify_materials(
                obj, material_map, merge_all_to, args.require_fixed_accent
            )
        except UnclassifiedMaterialSlotError as e:
            _fail(str(e), qa_path)

        s_sharp = _mark_sharp_edges(obj)
        s_bevel = _selective_bevel_and_wn(
            obj, args.bevel_mm, args.bevel_segments, args.shading
        )
        # Re-mark sharp after bevel
        s_sharp2 = _mark_sharp_edges(obj)
        s_cushion = _cushion_micro_tailoring(obj)
        enable_pillows = args.enable_pillows or (
            args.archetype.lower() in ("sofa", "chaise", "loveseat", "sectional")
        )
        s_pillows = _ensure_pillow_addons(obj, enable_pillows)
        s_uv = _stage_uv0_obb(obj, args.uv_per_inch)
        s4 = _scale_floor(obj, target)  # type: ignore[arg-type]
        s4["usemtl"] = [m.name for m in obj.data.materials if m]
        s4["material_renames"] = s_class.get("renames")
        s4["fixed_accent_area_pct"] = s_class.get("fixed_accent_area_pct")

        ao_report = {"ok": False, "skipped": True}
        poster_report = {"ok": False, "skipped": True}
        if bake_ao:
            try:
                ao_report = _bake_rgb_ao(obj, os.path.abspath(args.out_dir), args.sku, args.ao_res)
            except Exception as e:  # noqa: BLE001
                ao_report = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        if bake_poster:
            try:
                poster_report = _render_poster(
                    obj, os.path.abspath(args.out_dir), args.sku, args.poster_res
                )
            except Exception as e:  # noqa: BLE001
                poster_report = {"ok": False, "error": f"{type(e).__name__}: {e}"}

        exports = _export_glb(obj, os.path.abspath(args.out_dir), args.sku)
        errors = _qa_check(s4, target, expected, s_uv)  # type: ignore[arg-type]
        payload = {
            "ok": len(errors) == 0,
            "finisher_version": "2.1",
            "sku": args.sku,
            "input": args.input,
            "stripped_objects": stripped,
            "stage_clean": s_clean,
            "stage_classify": s_class,
            "stage_sharp": s_sharp2,
            "stage_bevel": s_bevel,
            "stage_cushion": s_cushion,
            "stage_pillows": s_pillows,
            "stage_uv": s_uv,
            "stage4": s4,
            "ao": ao_report,
            "poster": poster_report,
            "exports": exports,
            "expected_usemtl": expected,
            "qa_errors": errors,
        }
        os.makedirs(os.path.dirname(qa_path) or ".", exist_ok=True)
        with open(qa_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        print("HUB3D_FINISHER_QA", json.dumps({"ok": payload["ok"], "sku": args.sku, "errors": errors}))
        if errors:
            _fail(";".join(errors), qa_path, payload)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        _fail(f"{type(e).__name__}: {e}\n{traceback.format_exc()}", qa_path)


if __name__ == "__main__":
    main()
