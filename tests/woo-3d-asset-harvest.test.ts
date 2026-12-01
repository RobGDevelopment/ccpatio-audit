import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertScaleResultDoesNotTouchFreight,
  buildUsdzPairingMeta,
  canonicalizeMaterialSlotKey,
  discoverGlbUrlsFromWooProduct,
  discoverUsdzUrlsFromWooProduct,
  floorPivotOffsetY,
  FREIGHT_DIM_FIELD_DENYLIST,
  harvestedModelStoragePath,
  HUB_MATERIAL_SLOT_DEFS,
  infer3dModelFormat,
  isFloorGrounded,
  mapMeshNamesToMaterialSlots,
  mapW3dPluginMaterialsToSlots,
  mergeMaterialSlots,
  preserveWpGalleryImages,
  resolveAssetUrlCommit,
  sha256HexOfBytes,
  shouldSkipHarvest,
  W3D_PLUGIN_META_KEYS,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import {
  inspectGlbBytes,
  metersToInches,
  validateMeshScaleAgainstDisplayDims,
} from "@/lib/intake/glb-mesh-inspect";
import { normalizeModelBytesToGlb } from "@/server/ecommerce/obj-to-glb";
import { applyFloorPivotToObject3D } from "@/server/ecommerce/glb-usdz-convert";
import {
  looksLikeFinishSku,
  viewerFinishPbrFromAsset,
} from "@/server/assets/finish-assets";

function buildMockGlb(jsonContent: object): Uint8Array {
  const jsonStr = JSON.stringify(jsonContent);
  const jsonBytes = new TextEncoder().encode(jsonStr);
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLength = jsonBytes.length + jsonPadding;
  const totalLength = 12 + 8 + jsonChunkLength;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonChunkLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  const uint8 = new Uint8Array(buffer);
  uint8.set(jsonBytes, 20);
  for (let i = 0; i < jsonPadding; i += 1) {
    uint8[20 + jsonBytes.length + i] = 0x20;
  }
  return uint8;
}

describe("discoverGlbUrlsFromWooProduct", () => {
  it("finds .GLB from known Hub meta keys, attachments, and description links", () => {
    const found = discoverGlbUrlsFromWooProduct({
      meta_data: [
        {
          key: "_ccpatio_glb_url",
          value: "https://cdn.example.com/models/chair.glb",
        },
        {
          key: "acf_3d_model_glb_url",
          value: { url: "https://cdn.example.com/models/chair-acf.glb" },
        },
        { key: "unrelated", value: "nope" },
      ],
      description:
        'See <a href="https://cdn.example.com/extra/ottoman.glb">3D</a>',
      downloads: [{ file: "https://cdn.example.com/dl/side.glb" }],
      images: [{ src: "https://cdn.example.com/photo.jpg" }],
    });
    const urls = found.map((f) => f.url);
    expect(urls).toContain("https://cdn.example.com/models/chair.glb");
    expect(urls).toContain("https://cdn.example.com/models/chair-acf.glb");
    expect(urls).toContain("https://cdn.example.com/extra/ottoman.glb");
    expect(urls).toContain("https://cdn.example.com/dl/side.glb");
    expect(urls.some((u) => u.endsWith(".jpg"))).toBe(false);
  });

  it("discovers paired .USDZ meta without mutating the product", () => {
    const usdz = discoverUsdzUrlsFromWooProduct({
      meta_data: [
        {
          key: "_ccpatio_usdz_url",
          value: "https://cdn.example.com/models/chair.usdz",
        },
      ],
      description: "also https://cdn.example.com/alt.usdz here",
    });
    expect(usdz).toEqual([
      "https://cdn.example.com/models/chair.usdz",
      "https://cdn.example.com/alt.usdz",
    ]);
  });

  it("discovers Yardi W3D plugin `_w3d_model_url` .obj (live PrimeView format)", () => {
    const found = discoverGlbUrlsFromWooProduct({
      meta_data: [
        { key: W3D_PLUGIN_META_KEYS.enabled, value: "yes" },
        {
          key: W3D_PLUGIN_META_KEYS.modelUrl,
          value:
            "https://ccpatiodev.primeview.com/wp-content/uploads/2026/05/2-BRAVADA-swivel-chair.obj",
        },
        { key: W3D_PLUGIN_META_KEYS.frameMaterial, value: "Frame" },
        { key: W3D_PLUGIN_META_KEYS.swatchMaterial, value: "Cushion" },
        { key: W3D_PLUGIN_META_KEYS.pillowMaterial, value: "Pillow" },
      ],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.metaKey).toBe("_w3d_model_url");
    expect(found[0]?.source).toBe("w3d_plugin");
    expect(found[0]?.format).toBe("obj");
    expect(found[0]?.url).toContain("2-BRAVADA-swivel-chair.obj");
    expect(infer3dModelFormat(found[0]!.url)).toBe("obj");
  });

  it("prefers .glb over .obj when both are present", () => {
    const found = discoverGlbUrlsFromWooProduct({
      meta_data: [
        {
          key: W3D_PLUGIN_META_KEYS.modelUrl,
          value: "https://cdn.example.com/chair.obj",
        },
        {
          key: "_ccpatio_glb_url",
          value: "https://cdn.example.com/chair.glb",
        },
      ],
    });
    expect(found[0]?.format).toBe("glb");
    expect(found[0]?.url).toContain(".glb");
  });
});

describe("Yardi W3D material meta → Hub slots", () => {
  it("maps _w3d_frame/swatch/pillow material names onto Hub slots", () => {
    const slots = mapW3dPluginMaterialsToSlots([
      { key: "_w3d_frame_material", value: "Frame" },
      { key: "_w3d_swatch_material", value: "Cushion" },
      { key: "_w3d_pillow_material", value: "Pillow" },
    ]);
    expect(slots.find((s) => s.slot === "frame_finish")?.mesh_name).toBe("Frame");
    expect(slots.find((s) => s.slot === "cushion_fabric")?.mesh_name).toBe(
      "Cushion",
    );
    expect(slots.find((s) => s.slot === "accent_accents")?.mesh_name).toBe(
      "Pillow",
    );
  });
});

describe("OBJ → GLB normalization", () => {
  it("converts a minimal Wavefront OBJ into a valid GLB", async () => {
    const obj = `
v 0 0 0
v 1 0 0
v 0 1 0
f 1 2 3
`;
    const result = await normalizeModelBytesToGlb({
      bytes: new TextEncoder().encode(obj),
      format: "obj",
      sourceUrl: "https://example.com/chair.obj",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.engine).toBe("three-gltf-exporter");
    expect(result.glb.byteLength).toBeGreaterThan(20);
    const magic = new DataView(
      result.glb.buffer,
      result.glb.byteOffset,
      result.glb.byteLength,
    ).getUint32(0, true);
    expect(magic).toBe(0x46546c67); // glTF
  }, 30_000);
});

describe("material-slot mapping", () => {
  it("maps mesh/material names onto the 4 Hub studio slots", () => {
    const mapped = mapMeshNamesToMaterialSlots([
      "Mesh_Frame_Powder",
      "Cushion_Fabric_Seat",
      "Dekton_TableTop",
      "Accent_Welt_Piping",
      "Noise_Object",
    ]);
    expect(HUB_MATERIAL_SLOT_DEFS).toHaveLength(4);
    expect(mapped.find((m) => m.slot === "frame_finish")?.mesh_name).toBe(
      "Mesh_Frame_Powder",
    );
    expect(mapped.find((m) => m.slot === "cushion_fabric")?.mesh_name).toBe(
      "Cushion_Fabric_Seat",
    );
    expect(mapped.find((m) => m.slot === "table_top")?.mesh_name).toBe(
      "Dekton_TableTop",
    );
    expect(mapped.find((m) => m.slot === "accent_accents")?.mesh_name).toBe(
      "Accent_Welt_Piping",
    );
    expect(mapped.every((m) => m.label.length > 0)).toBe(true);
  });

  it("merges harvested slots without wiping prior operator bindings", () => {
    const merged = mergeMaterialSlots(
      [{ slot: "frame_finish", mesh_name: "Operator_Frame" }],
      mapMeshNamesToMaterialSlots(["Cushion_Fabric_Only"]),
    );
    expect(merged.find((m) => m.slot === "frame_finish")?.mesh_name).toBe(
      "Operator_Frame",
    );
    expect(merged.find((m) => m.slot === "cushion_fabric")?.mesh_name).toBe(
      "Cushion_Fabric_Only",
    );
  });
});

describe("USDZ pairing metadata + idempotency", () => {
  it("builds pairing meta with GLB/USDZ digests and byte sizes", () => {
    const glb = new Uint8Array([1, 2, 3, 4]);
    const usdz = new Uint8Array([9, 8, 7]);
    const glbSha = sha256HexOfBytes(glb);
    const meta = buildUsdzPairingMeta({
      glbSha256: glbSha,
      glbByteSize: glb.byteLength,
      usdzBytes: usdz,
      usdzUrl: "https://hub.example/cad-models/x.usdz",
      boundsMeters: [1, 0.8, 1],
      unitsLookOdd: false,
    });
    expect(meta.glbSha256).toBe(glbSha);
    expect(meta.glbByteSize).toBe(4);
    expect(meta.usdzSha256).toBe(sha256HexOfBytes(usdz));
    expect(meta.usdzByteSize).toBe(3);
    expect(meta.usdzUrl).toContain(".usdz");
    expect(meta.pairedAt).toBeTruthy();
    expect(meta.boundsMeters).toEqual([1, 0.8, 1]);
  });

  it("skips harvest when Hub already has the same SHA with USDZ", () => {
    const sha = "abc123";
    expect(
      shouldSkipHarvest({
        hubGlbSha256: sha,
        incomingGlbSha256: sha,
        hubUsdzUrl: "https://hub/x.usdz",
      }).skip,
    ).toBe(true);
    expect(
      shouldSkipHarvest({
        hubGlbSha256: sha,
        incomingGlbSha256: sha,
        hubUsdzUrl: null,
        requireUsdz: true,
      }).skip,
    ).toBe(false);
    expect(
      shouldSkipHarvest({
        hubGlbSha256: "old",
        incomingGlbSha256: sha,
        hubUsdzUrl: "https://hub/x.usdz",
      }).reason,
    ).toBe("new_or_changed");
  });

  it("builds idempotent storage paths from SKU + SHA prefix", () => {
    const path = harvestedModelStoragePath(
      "FIN-BRV-CLB-CHA",
      "glb",
      "deadbeefcafebabe0123456789abcdef",
    );
    expect(path).toBe("harvested/FIN-BRV-CLB-CHA/deadbeefcafebabe.glb");
  });
});

describe("Preserve WP Gallery Images", () => {
  it("never clears existing gallery URLs during harvest", () => {
    const existing = [
      "https://wp.example/wp-content/uploads/a.jpg",
      "https://wp.example/wp-content/uploads/b.jpg",
    ];
    const result = preserveWpGalleryImages(existing);
    expect(result.preserved).toBe(true);
    expect(result.cleared).toBe(false);
    expect(result.galleryImageUrls).toEqual(existing);
  });

  it("returns empty array (not null) when gallery was already empty", () => {
    const result = preserveWpGalleryImages(null);
    expect(result.galleryImageUrls).toEqual([]);
    expect(result.cleared).toBe(false);
  });

  it("harvest CLI and commit-upload omit gallery_image_urls writes", () => {
    const root = process.cwd();
    const harvest = readFileSync(
      join(root, "scripts/ops/harvest-woo-3d-assets.ts"),
      "utf8",
    );
    const commit = readFileSync(
      join(root, "src/app/api/assets/commit-upload/route.ts"),
      "utf8",
    );
    expect(harvest).toContain("Preserve WP Gallery Images");
    expect(harvest).toContain("gallery_image_urls intentionally omitted");
    expect(harvest).toMatch(/GET-only|read-only/i);
    expect(harvest).toContain("_w3d_model_url");
    expect(harvest).toContain("normalizeModelBytesToGlb");
    expect(commit).toContain("Auto-convert .GLB");
    expect(commit).toContain("convertGlbToUsdz");
    // Must not assign gallery_image_urls in the harvest update .set({...}).
    expect(harvest).toContain("gallery_image_urls intentionally omitted");
    expect(harvest).not.toMatch(/model_3d_updated_at:[\s\S]{0,120}gallery_image_urls\s*:/);
  });
});

describe("GLB mesh inspect for slot harvest", () => {
  it("extracts material/mesh names and meter-scale bounds", () => {
    const bytes = buildMockGlb({
      asset: { version: "2.0" },
      materials: [{ name: "Frame_Powder_Coat" }, { name: "Cushion_Fabric" }],
      meshes: [{ name: "Mesh_Seat" }],
      nodes: [{ name: "Root_Frame", mesh: 0 }],
      accessors: [{ min: [-0.5, 0, -0.5], max: [0.5, 0.9, 0.5] }],
    });
    const inspect = inspectGlbBytes(bytes);
    expect(inspect.valid).toBe(true);
    expect(inspect.materialNames).toContain("Frame_Powder_Coat");
    expect(inspect.meshNames).toContain("Mesh_Seat");
    expect(inspect.boundsMeters?.[1]).toBeCloseTo(0.9, 5);
    expect(inspect.unitsLookOdd).toBe(false);
    const slots = mapMeshNamesToMaterialSlots(inspect.allNames);
    expect(slots.find((s) => s.slot === "frame_finish")?.mesh_name).toBeTruthy();
    expect(slots.find((s) => s.slot === "cushion_fabric")?.mesh_name).toBeTruthy();
  });
});

describe("real-world scale vs catalog display dims", () => {
  it("accepts mesh bounds that match display inches (axis order ignored)", () => {
    // ~34" W × 34" D × 35" H chair in meters
    const boundsMeters: [number, number, number] = [0.864, 0.889, 0.864];
    const scale = validateMeshScaleAgainstDisplayDims({
      boundsMeters,
      unitsLookOdd: false,
      displayDimsInches: { widthIn: 34, depthIn: 34, heightIn: 35 },
    });
    expect(scale.severity).toBe("ok");
    expect(scale.freightSafe).toBe(true);
    expect(scale.maxRatio).toBeLessThan(1.1);
    expect(assertScaleResultDoesNotTouchFreight(scale).ok).toBe(true);
    expect(FREIGHT_DIM_FIELD_DENYLIST).toContain("length_in");
  });

  it("warns on mild drift and rejects extreme mismatch vs display dims", () => {
    const warn = validateMeshScaleAgainstDisplayDims({
      boundsMeters: [1.1, 0.9, 1.1],
      displayDimsInches: { widthIn: 34, depthIn: 34, heightIn: 35 },
    });
    expect(warn.severity).toBe("warn");
    expect(warn.reason).toBe("mesh_vs_display_scale_drift");
    expect(warn.freightSafe).toBe(true);

    const reject = validateMeshScaleAgainstDisplayDims({
      boundsMeters: [3.5, 3.5, 3.5],
      displayDimsInches: { widthIn: 34, depthIn: 34, heightIn: 35 },
    });
    expect(reject.severity).toBe("reject");
    expect(reject.reason).toBe("mesh_vs_display_scale_mismatch");
    expect(metersToInches(3.5)).toBeCloseTo(137.8, 0);
  });

  it("rejects absolute non-patio spans without silently touching freight", () => {
    const tiny = validateMeshScaleAgainstDisplayDims({
      boundsMeters: [0.01, 0.01, 0.01],
    });
    expect(tiny.severity).toBe("reject");
    expect(tiny.reason).toBe("mesh_too_small_for_real_world");
    expect(tiny.freightSafe).toBe(true);
  });

  it("keeps prior GLB/USDZ URLs until the new pair verifies", () => {
    const incomplete = resolveAssetUrlCommit({
      previousGlbUrl: "https://hub/old.glb",
      previousUsdzUrl: "https://hub/old.usdz",
      nextGlbUrl: "https://hub/new.glb",
      nextUsdzUrl: null,
      nextGlbSha256: "abc",
      requireUsdzPair: true,
    });
    expect(incomplete.commit).toBe(false);
    expect(incomplete.glbUrl).toBe("https://hub/old.glb");
    expect(incomplete.usdzUrl).toBe("https://hub/old.usdz");

    const ready = resolveAssetUrlCommit({
      previousGlbUrl: "https://hub/old.glb",
      previousUsdzUrl: "https://hub/old.usdz",
      nextGlbUrl: "https://hub/new.glb",
      nextUsdzUrl: "https://hub/new.usdz",
      nextGlbSha256: "abc",
      nextUsdzSha256: "def",
    });
    expect(ready.commit).toBe(true);
    expect(ready.glbUrl).toBe("https://hub/new.glb");
    expect(ready.usdzUrl).toBe("https://hub/new.usdz");
  });
});

describe("Hub 4-slot PBR labels", () => {
  it("exposes the institutional material slot labels", () => {
    expect(HUB_MATERIAL_SLOT_DEFS.map((d) => d.label)).toEqual([
      "Frame Powder Coat",
      "Cushion Fabric",
      "Tabletop Stone (Dekton)",
      "Accent / Welt",
    ]);
  });
});

describe("storefront viewer + plugin shortcode wiring", () => {
  it("ships PhotorealisticProductViewer with ACES + HDRI + AR hooks", () => {
    const viewer = readFileSync(
      join(rootSafe(), "src/components/viewer/PhotorealisticProductViewer.tsx"),
      "utf8",
    );
    expect(viewer).toContain("ACESFilmicToneMapping");
    expect(viewer).toContain("Environment");
    expect(viewer).toContain("ContactShadows");
    expect(viewer).toContain('Environment preset="park"');
    expect(viewer).toContain("rel=\"ar\"");
    expect(viewer).toContain("scene-viewer");
    expect(viewer).toContain("frame_finish");
    expect(viewer).toContain("cushion_fabric");
    expect(viewer).toContain("table_top");
    expect(viewer).toContain("accent_accents");
  });

  it("registers [ccpatio_3d_viewer] shortcode in hub shipping plugin zip", () => {
    const php = readFileSync(
      join(rootSafe(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
      "utf8",
    );
    expect(php).toContain("ccpatio_3d_viewer");
    expect(php).toContain("/viewer/3d/");
    expect(php).toContain("ccpatio_hub_3d_viewer_shortcode");
    expect(php).toContain("xr-spatial-tracking");
  });
});

describe("Phase G3 photoreal PBR studio", () => {
  it("canonicalizes legacy material slot aliases onto Hub keys", () => {
    expect(canonicalizeMaterialSlotKey("frame_metal")).toBe("frame_finish");
    expect(canonicalizeMaterialSlotKey("stone_top")).toBe("table_top");
    expect(canonicalizeMaterialSlotKey("accent_pillow")).toBe("accent_accents");
    expect(canonicalizeMaterialSlotKey("cushion_fabric")).toBe("cushion_fabric");
    expect(canonicalizeMaterialSlotKey("nope")).toBeNull();

    const merged = mergeMaterialSlots(
      [
        { slot: "frame_metal", mesh_name: "Legacy_Frame" },
        { slot: "stone_top", mesh_name: "Dekton_Top" },
      ],
      mapMeshNamesToMaterialSlots(["Cushion_Fabric"]),
    );
    expect(merged.find((m) => m.slot === "frame_finish")?.mesh_name).toBe("Legacy_Frame");
    expect(merged.find((m) => m.slot === "table_top")?.mesh_name).toBe("Dekton_Top");
    expect(merged.find((m) => m.slot === "cushion_fabric")?.mesh_name).toBe("Cushion_Fabric");
  });

  it("computes floor-pivot offsets so AABB min.y lands at 0", () => {
    expect(floorPivotOffsetY(-0.12)).toBeCloseTo(0.12, 6);
    expect(floorPivotOffsetY(0)).toBe(0);
    expect(isFloorGrounded(0)).toBe(true);
    expect(isFloorGrounded(0.002)).toBe(false);
    const root = { position: { y: 0 }, updateMatrixWorld() {} };
    expect(applyFloorPivotToObject3D(root, -0.4)).toBeCloseTo(0.4, 6);
    expect(root.position.y).toBeCloseTo(0.4, 6);
  });

  it("binds finish vault PBR maps (texture/normal/roughness) not hex-only", () => {
    expect(looksLikeFinishSku("FAB-CAB-CLA")).toBe(true);
    expect(looksLikeFinishSku("#aabbcc")).toBe(false);
    expect(looksLikeFinishSku("rgb(1,2,3)")).toBe(false);

    const maps = viewerFinishPbrFromAsset({
      sku: "FAB-CAB-CLA",
      hex_code: "#c4b59a",
      texture_2k_url: "https://cdn.example/finishes/FAB-CAB-CLA/texture-2048.jpg",
      normal_map_url: "https://cdn.example/finishes/FAB-CAB-CLA/normal.jpg",
      roughness_map_url: "https://cdn.example/finishes/FAB-CAB-CLA/roughness.jpg",
      finish_category: "fabric",
      texture_sha256: "abc123",
    });
    expect(maps.texture_2k_url).toContain("texture-2048.jpg");
    expect(maps.texture_2k_url).toContain("abc123");
    expect(maps.normal_map_url).toContain("normal.jpg");
    expect(maps.roughness_map_url).toContain("roughness.jpg");
    expect(maps.hex).toBe("#c4b59a");
  });

  it("ships studio controls, demand frameloop, Raw vs Studio, and empty GLB state", () => {
    const viewer = readFileSync(
      join(rootSafe(), "src/components/viewer/PhotorealisticProductViewer.tsx"),
      "utf8",
    );
    expect(viewer).toContain('frameloop="demand"');
    expect(viewer).toContain("invalidate(");
    expect(viewer).toContain("Outdoor Patio");
    expect(viewer).toContain("Showroom Studio");
    expect(viewer).toContain("Soft Daylight");
    expect(viewer).toContain("3/4 View");
    expect(viewer).toContain("Raw vs. Studio PBR");
    expect(viewer).toContain("texture_2k_url");
    expect(viewer).toContain("normal_map_url");
    expect(viewer).toContain("roughness_map_url");
    expect(viewer).toContain("studioControlsEnabled");
    expect(viewer).toContain("disableY");
    expect(viewer).toContain("floorPivotOffsetY");

    const page = readFileSync(
      join(rootSafe(), "src/app/viewer/3d/[sku]/page.tsx"),
      "utf8",
    );
    expect(page).toContain("viewer-3d-empty-state");
    expect(page).toContain("3D model not ready");
    expect(page).not.toContain("notFound(");
    expect(page).toContain("resolveViewerFinishPbr");
    expect(page).toContain("3d_viewer_studio_controls");
    expect(page).toContain("studioControlsEnabled");

    const api = readFileSync(
      join(rootSafe(), "src/app/api/viewer/3d/[sku]/route.ts"),
      "utf8",
    );
    expect(api).toContain("finishPbr");
    expect(api).toContain("resolveViewerFinishPbr");
    expect(api).toContain("emptyState");

    const convert = readFileSync(
      join(rootSafe(), "src/server/ecommerce/glb-usdz-convert.ts"),
      "utf8",
    );
    expect(convert).toContain("floorPivotOffsetY");
    expect(convert).toContain("applyFloorPivotToObject3D");

    const lazy = readFileSync(
      join(rootSafe(), "src/components/viewer/PhotorealisticProductViewerLazy.tsx"),
      "utf8",
    );
    expect(lazy).toContain("studio control");
  });
});

function rootSafe() {
  return process.cwd();
}
