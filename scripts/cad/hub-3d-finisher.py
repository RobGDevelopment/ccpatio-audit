#!/usr/bin/env python3
"""
Hub in-house 3D finisher (PR #29) — Blender bpy background script.

Invoked as:
  blender --background --python scripts/cad/hub-3d-finisher.py -- \\
    --input <path> --out-dir <dir> --sku <SKU> \\
    --target-inches L,W,H --canonical-materials Frame=srcA,Top=srcB \\
    --shading rigid|smooth --uv-per-inch <float> [--qa-json <path>]

4-stage deterministic finish:
  1) Strip cameras/lights/grounds; weld; clear custom normals; recalc outside
  2) 2mm 2-segment bevel (rigid) or smooth shading (resin/cushion)
  3) Physical-inch box UV unwrap calibrated to sibling UV density
  4) Scale + floor origin (Y-up) + canonical usemtl rename; export .obj/.mtl/.glb + QA
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import traceback
from typing import Dict, List, Optional, Sequence, Tuple

import bpy
from mathutils import Vector


def _parse_args(argv: Sequence[str]) -> argparse.Namespace:
    if "--" in argv:
        argv = list(argv[argv.index("--") + 1 :])
    else:
        argv = list(argv)
    p = argparse.ArgumentParser(description="CC Patio Hub 3D finisher")
    p.add_argument("--input", required=True, help="Input .obj/.glb/.gltf/.dae path")
    p.add_argument("--out-dir", required=True)
    p.add_argument("--sku", required=True)
    p.add_argument(
        "--target-inches",
        required=True,
        help="L,W,H physical inches (longest horizontal = L, depth = W, height = H)",
    )
    p.add_argument(
        "--canonical-materials",
        default="",
        help="Comma list Canonical=SourceName (e.g. Frame=_Color_M06_4,Top=_Carrera_Marble_14)",
    )
    p.add_argument(
        "--expected-usemtl",
        default="",
        help="Comma list of required final usemtl names (fail-closed)",
    )
    p.add_argument("--shading", choices=("rigid", "smooth"), default="rigid")
    p.add_argument("--uv-per-inch", type=float, default=1.0 / 36.0)
    p.add_argument("--bevel-mm", type=float, default=2.0)
    p.add_argument("--bevel-segments", type=int, default=2)
    p.add_argument("--qa-json", default="")
    p.add_argument("--merge-distance", type=float, default=1e-4)
    p.add_argument(
        "--merge-all-to",
        default="",
        help="If set, rename EVERY material slot to this canonical usemtl (SketchUp multi-slot → Frame/Body)",
    )
    return p.parse_args(argv)


def _fail(msg: str, qa_path: str = "", extra: Optional[dict] = None) -> None:
    payload = {"ok": False, "error": msg}
    if extra:
        payload.update(extra)
    if qa_path:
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
        # Blender 5.x often stubs collada_import without the addon — prefer failure
        # so the TS orchestrator can pre-convert via trimesh+pycollada.
        try:
            op = getattr(bpy.ops.wm, "collada_import", None)
            if op is None:
                raise RuntimeError("collada_import operator missing")
            # Probe poll() — Blender 5 returns False when addon disabled.
            try:
                if hasattr(op, "poll") and not op.poll():
                    raise RuntimeError("collada_import poll()=False (addon disabled)")
            except Exception as poll_err:  # noqa: BLE001
                if "poll()=False" in str(poll_err) or "missing" in str(poll_err):
                    raise
            op(filepath=path)
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(
                f"collada_import unavailable in this Blender build: {e}"
            ) from e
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
            # Drop SketchUp ground planes / huge shadow catchers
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


def _stage1_cleanup(obj: bpy.types.Object, merge_distance: float) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.mesh.remove_doubles(threshold=merge_distance)
    except Exception:
        bpy.ops.mesh.merge_by_distance(distance=merge_distance)
    try:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    except Exception:
        pass
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"merge_distance": merge_distance}


def _stage2_bevel_or_smooth(
    obj: bpy.types.Object, shading: str, bevel_mm: float, segments: int
) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # Model units are inches; 2mm = 2/25.4 inches
    width_in = float(bevel_mm) / 25.4
    if shading == "smooth":
        bpy.ops.object.shade_smooth()
        for poly in obj.data.polygons:
            poly.use_smooth = True
        return {"mode": "smooth", "bevel_applied": False, "bevel_width_in": width_in}
    # Rigid architectural bevel
    mod = obj.modifiers.new(name="HubBevel", type="BEVEL")
    mod.width = width_in
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(30.0)
    mod.use_clamp_overlap = True
    try:
        mod.miter_outer = "MITER_SHARP"
    except Exception:
        try:
            mod.miter_outer = "SHARP"
        except Exception:
            pass
    bpy.ops.object.modifier_apply(modifier=mod.name)
    try:
        bpy.ops.object.shade_flat()
    except Exception:
        pass
    # Weighted normals for clean hard edges after bevel
    try:
        wn = obj.modifiers.new(name="HubWN", type="WEIGHTED_NORMAL")
        wn.keep_sharp = True
        bpy.ops.object.modifier_apply(modifier=wn.name)
    except Exception:
        pass
    return {
        "mode": "rigid",
        "bevel_applied": True,
        "bevel_width_in": width_in,
        "bevel_segments": segments,
        "angle_limit_deg": 30,
    }


def _world_bbox(obj: bpy.types.Object) -> Tuple[Vector, Vector]:
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    mins = Vector(
        (
            min(c.x for c in corners),
            min(c.y for c in corners),
            min(c.z for c in corners),
        )
    )
    maxs = Vector(
        (
            max(c.x for c in corners),
            max(c.y for c in corners),
            max(c.z for c in corners),
        )
    )
    return mins, maxs


def _stage3_uv(obj: bpy.types.Object, uv_per_inch: float) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    # Cube project → physical-inch aligned islands
    bpy.ops.uv.cube_project(cube_size=1.0, correct_aspect=True, clip_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active
    # Scale UVs: Blender cube_project uses roughly 1 UV / Blender unit.
    # Sibling contract: density ≈ uv_per_inch UV-units per physical inch.
    scale = float(uv_per_inch)
    for loop in mesh.loops:
        uv = uv_layer.data[loop.index].uv
        uv.x *= scale
        uv.y *= scale
    # Compute span stats
    us = [uv_layer.data[i].uv.x for i in range(len(mesh.loops))]
    vs = [uv_layer.data[i].uv.y for i in range(len(mesh.loops))]
    return {
        "uv_per_inch": uv_per_inch,
        "uv_span_u": (max(us) - min(us)) if us else 0.0,
        "uv_span_v": (max(vs) - min(vs)) if vs else 0.0,
        "uv_loop_count": len(mesh.loops),
    }


def _parse_material_map(raw: str) -> Dict[str, str]:
    """Canonical=Source → map Source→Canonical (case-sensitive source names)."""
    out: Dict[str, str] = {}
    for part in (raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            continue
        canonical, source = part.split("=", 1)
        canonical = canonical.strip()
        source = source.strip()
        if canonical and source:
            out[source] = canonical
    return out


def _ensure_material(name: str) -> bpy.types.Material:
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
    return mat


def _stage4_scale_floor_rename(
    obj: bpy.types.Object,
    target_lwh: Tuple[float, float, float],
    material_map: Dict[str, str],
    merge_all_to: str = "",
) -> dict:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    mins, maxs = _world_bbox(obj)
    size = maxs - mins
    dims = sorted([abs(size.x), abs(size.y), abs(size.z)], reverse=True)
    # Detect current axis orientation: height is the axis closest to standing up.
    # Prefer Y as up when Y extent is the middle or matches target height closely.
    extents = {"x": abs(size.x), "y": abs(size.y), "z": abs(size.z)}
    # Heuristic: up axis = the one we'll treat as height after rotation.
    # If Z is currently largest vertical-looking (min near 0 on Y already for SketchUp Y-up), keep Y-up.
    up_axis = "Y"
    if extents["z"] > 0 and abs(mins.y) > 0.5 and abs(mins.z) < 0.05:
        # Likely Z-up already floored on Z → rotate Z-up → Y-up
        up_axis = "Z"
        obj.rotation_euler[0] = math.radians(-90.0)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        mins, maxs = _world_bbox(obj)
        size = maxs - mins
        extents = {"x": abs(size.x), "y": abs(size.y), "z": abs(size.z)}

    target_l, target_w, target_h = target_lwh
    # Map current horizontal extents to L/W (largest horizontal → L)
    horiz = sorted(
        [("x", extents["x"]), ("z", extents["z"])], key=lambda t: t[1], reverse=True
    )
    cur_l = horiz[0][1] if horiz else 1.0
    cur_w = horiz[1][1] if len(horiz) > 1 else 1.0
    cur_h = extents["y"] if extents["y"] > 1e-6 else 1.0

    # If already within 0.75" of target on all axes, skip anisotropic rescale
    # (avoids swapping depth/height when bevel slightly perturbs bounds).
    already_ok = (
        abs(cur_l - target_l) <= 0.75
        and abs(cur_w - target_w) <= 0.75
        and abs(cur_h - target_h) <= 0.75
    )
    if already_ok:
        scale_vec = Vector((1.0, 1.0, 1.0))
    else:
        sx = target_l / cur_l if cur_l > 1e-8 else 1.0
        sz = target_w / cur_w if cur_w > 1e-8 else 1.0
        sy = target_h / cur_h if cur_h > 1e-8 else 1.0
        scale_vec = Vector((1.0, sy, 1.0))
        if horiz[0][0] == "x":
            scale_vec.x = sx
            scale_vec.z = sz
        else:
            scale_vec.z = sx
            scale_vec.x = sz
        obj.scale = scale_vec
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    # Floor origin: min Y → 0; center X/Z around origin for camera framing parity
    mins, maxs = _world_bbox(obj)
    cx = (mins.x + maxs.x) * 0.5
    cz = (mins.z + maxs.z) * 0.5
    obj.location -= Vector((cx, mins.y, cz))
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)

    # Rename materials: remap slots + material datablocks
    mesh = obj.data
    renamed = []
    if merge_all_to:
        canonical = merge_all_to.strip()
        new_mat = _ensure_material(canonical)
        # Replace every slot with the single canonical material
        for i, slot in enumerate(list(mesh.materials)):
            if slot is None:
                mesh.materials[i] = new_mat
                continue
            src = slot.name
            if src != canonical:
                renamed.append({"from": src, "to": canonical})
            mesh.materials[i] = new_mat
        # Collapse to a single slot
        while len(mesh.materials) > 1:
            mesh.materials.pop(index=len(mesh.materials) - 1)
        if len(mesh.materials) == 0:
            mesh.materials.append(new_mat)
        elif mesh.materials[0] != new_mat:
            mesh.materials[0] = new_mat
    else:
        for slot in mesh.materials:
            if slot is None:
                continue
            src = slot.name
            # Strip Blender numeric suffixes like .001
            base = src.split(".")[0]
            canonical = material_map.get(src) or material_map.get(base)
            if canonical and canonical != src:
                new_mat = _ensure_material(canonical)
                try:
                    if slot.use_nodes and new_mat.use_nodes:
                        src_bsdf = next(
                            (
                                n
                                for n in slot.node_tree.nodes
                                if n.type == "BSDF_PRINCIPLED"
                            ),
                            None,
                        )
                        dst_bsdf = next(
                            (
                                n
                                for n in new_mat.node_tree.nodes
                                if n.type == "BSDF_PRINCIPLED"
                            ),
                            None,
                        )
                        if src_bsdf and dst_bsdf:
                            dst_bsdf.inputs["Base Color"].default_value = (
                                src_bsdf.inputs["Base Color"].default_value
                            )
                except Exception:
                    pass
                idx = mesh.materials.find(src)
                if idx >= 0:
                    mesh.materials[idx] = new_mat
                renamed.append({"from": src, "to": canonical})

    final_names = [m.name for m in mesh.materials if m]
    mins, maxs = _world_bbox(obj)
    size = maxs - mins
    return {
        "up_axis": up_axis,
        "final_up": "Y-up",
        "bbox_min": [mins.x, mins.y, mins.z],
        "bbox_max": [maxs.x, maxs.y, maxs.z],
        "bbox_size": [abs(size.x), abs(size.y), abs(size.z)],
        "material_renames": renamed,
        "usemtl": final_names,
        "scale_applied": [scale_vec.x, scale_vec.y, scale_vec.z],
        "pre_scale_dims": [cur_l, cur_w, cur_h],
    }


def _export(obj: bpy.types.Object, out_dir: str, sku: str) -> dict:
    os.makedirs(out_dir, exist_ok=True)
    obj_path = os.path.join(out_dir, f"{sku}.obj")
    glb_path = os.path.join(out_dir, f"{sku}.glb")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if hasattr(bpy.ops.wm, "obj_export"):
        bpy.ops.wm.obj_export(
            filepath=obj_path,
            export_selected_objects=True,
            export_materials=True,
            export_uv=True,
            export_normals=True,
            forward_axis="NEGATIVE_Z",
            up_axis="Y",
        )
    else:
        bpy.ops.export_scene.obj(
            filepath=obj_path,
            use_selection=True,
            use_materials=True,
            use_uvs=True,
            use_normals=True,
            axis_forward="-Z",
            axis_up="Y",
        )
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
    )
    mtl_path = os.path.splitext(obj_path)[0] + ".mtl"
    return {
        "obj": obj_path,
        "mtl": mtl_path if os.path.exists(mtl_path) else None,
        "glb": glb_path,
        "obj_bytes": os.path.getsize(obj_path) if os.path.exists(obj_path) else 0,
        "glb_bytes": os.path.getsize(glb_path) if os.path.exists(glb_path) else 0,
    }


def _qa_check(
    stage4: dict,
    target_lwh: Tuple[float, float, float],
    expected_usemtl: List[str],
    uv_stats: dict,
    tol_in: float = 0.75,
) -> List[str]:
    errors: List[str] = []
    size = stage4.get("bbox_size") or [0, 0, 0]
    # size is [x,y,z]; height = y; L/W = sorted(x,z)
    height = size[1]
    horiz = sorted([size[0], size[2]], reverse=True)
    got = (horiz[0], horiz[1] if len(horiz) > 1 else 0.0, height)
    for label, g, t in zip(("L", "W", "H"), got, target_lwh):
        if abs(g - t) > tol_in:
            errors.append(f"bbox_{label}: got {g:.3f} want {t:.3f} (±{tol_in})")
    if abs(stage4.get("bbox_min", [0, 0, 0])[1]) > 0.05:
        errors.append(f"floor_origin_y: minY={stage4['bbox_min'][1]:.4f} want ~0")
    usemtl = set(stage4.get("usemtl") or [])
    for name in expected_usemtl:
        if name and name not in usemtl:
            errors.append(f"missing_usemtl:{name} have={sorted(usemtl)}")
    if (uv_stats.get("uv_loop_count") or 0) < 3:
        errors.append("uv_missing")
    return errors


def main() -> None:
    args = _parse_args(sys.argv)
    qa_path = args.qa_json or os.path.join(args.out_dir, f"{args.sku}.qa.json")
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
                or (
                    merge_all_to
                    if merge_all_to
                    else ",".join(sorted(set(material_map.values())))
                )
            ).split(",")
            if x.strip()
        ]

        _reset_scene()
        _import_model(os.path.abspath(args.input))
        stripped = _strip_non_mesh()
        obj = _join_meshes()
        if obj is None:
            _fail("no_mesh_after_import", qa_path)

        s1 = _stage1_cleanup(obj, args.merge_distance)
        s2 = _stage2_bevel_or_smooth(
            obj, args.shading, args.bevel_mm, args.bevel_segments
        )
        s3 = _stage3_uv(obj, args.uv_per_inch)
        s4 = _stage4_scale_floor_rename(obj, target, material_map, merge_all_to)  # type: ignore[arg-type]
        exports = _export(obj, os.path.abspath(args.out_dir), args.sku)
        errors = _qa_check(s4, target, expected, s3)  # type: ignore[arg-type]
        payload = {
            "ok": len(errors) == 0,
            "sku": args.sku,
            "input": args.input,
            "stripped_objects": stripped,
            "stage1": s1,
            "stage2": s2,
            "stage3": s3,
            "stage4": s4,
            "exports": exports,
            "expected_usemtl": expected,
            "qa_errors": errors,
        }
        os.makedirs(os.path.dirname(qa_path) or ".", exist_ok=True)
        with open(qa_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        print("HUB3D_FINISHER_QA", json.dumps(payload))
        if errors:
            _fail(";".join(errors), qa_path, payload)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        _fail(f"{type(e).__name__}: {e}\n{traceback.format_exc()}", qa_path)


if __name__ == "__main__":
    main()
