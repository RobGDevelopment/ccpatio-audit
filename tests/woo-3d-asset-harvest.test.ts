import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildUsdzPairingMeta,
  discoverGlbUrlsFromWooProduct,
  discoverUsdzUrlsFromWooProduct,
  harvestedModelStoragePath,
  HUB_MATERIAL_SLOT_DEFS,
  mapMeshNamesToMaterialSlots,
  mergeMaterialSlots,
  preserveWpGalleryImages,
  sha256HexOfBytes,
  shouldSkipHarvest,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import { inspectGlbBytes } from "@/lib/intake/glb-mesh-inspect";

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

describe("storefront viewer + plugin shortcode wiring", () => {
  it("ships PhotorealisticProductViewer with ACES + HDRI + AR hooks", () => {
    const viewer = readFileSync(
      join(rootSafe(), "src/components/viewer/PhotorealisticProductViewer.tsx"),
      "utf8",
    );
    expect(viewer).toContain("ACESFilmicToneMapping");
    expect(viewer).toContain("Environment");
    expect(viewer).toContain("ContactShadows");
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

function rootSafe() {
  return process.cwd();
}
