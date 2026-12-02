import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  clampPanOffset,
  DEFAULT_ON_PRODUCT_LIGHTING,
  DEFAULT_SWATCH_PAN,
  isZoomPannable,
  onProductLightingConfig,
  onProductMaterialLabel,
  resolveOnProductMaterialClass,
  resetSwatchZoomPan,
  SWATCH_TILE_2X2_BACKGROUND_SIZE,
  SWATCH_ZOOM_SCALE,
  swatchCompareTransform,
  zoomModeScale,
} from "@/lib/swatch-on-product-preview";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("swatch-side-by-side-zoom-and-on-product-preview", () => {
  it("zoom helpers expose Fit/1x/2x/4x scales and lockstep pan clamps", () => {
    expect(zoomModeScale("fit")).toBe(1);
    expect(zoomModeScale("1x")).toBe(SWATCH_ZOOM_SCALE["1x"]);
    expect(zoomModeScale("2x")).toBe(2);
    expect(zoomModeScale("4x")).toBe(4);
    expect(isZoomPannable("fit")).toBe(false);
    expect(isZoomPannable("2x")).toBe(true);
    expect(clampPanOffset({ x: 9999, y: -9999 }, { max: 400 })).toEqual({
      x: 400,
      y: -400,
    });
    const reset = resetSwatchZoomPan();
    expect(reset.zoomMode).toBe("fit");
    expect(reset.pan).toEqual(DEFAULT_SWATCH_PAN);
    const fit = swatchCompareTransform("fit", { x: 10, y: 10 });
    expect(fit.objectFit).toBe("contain");
    expect(fit.transform).toBe("none");
    const zoomed = swatchCompareTransform("2x", { x: 12, y: -8 });
    expect(zoomed.objectFit).toBe("none");
    expect(zoomed.transform).toContain("scale(2)");
    expect(zoomed.transform).toContain("translate(12px, -8px)");
    expect(SWATCH_TILE_2X2_BACKGROUND_SIZE).toBe("50% 50%");
  });

  it("maps finish category / SKU / name to fabric, powder, or stone meshes", () => {
    expect(resolveOnProductMaterialClass({ finishCategory: "fabric" })).toBe("fabric");
    expect(resolveOnProductMaterialClass({ finishCategory: "powder" })).toBe("powder");
    expect(resolveOnProductMaterialClass({ finishCategory: "dekton" })).toBe("stone");
    expect(resolveOnProductMaterialClass({ sku: "FAB-SUN-001" })).toBe("fabric");
    expect(resolveOnProductMaterialClass({ sku: "PWD-ALU-BLK" })).toBe("powder");
    expect(resolveOnProductMaterialClass({ sku: "DKT-DOM-01" })).toBe("stone");
    expect(
      resolveOnProductMaterialClass({ displayName: "Sunbrella Canvas Charcoal" }),
    ).toBe("fabric");
    expect(
      resolveOnProductMaterialClass({ displayName: "Aluminum Powder Bronze" }),
    ).toBe("powder");
    expect(resolveOnProductMaterialClass({ displayName: "Dekton Tabletop" })).toBe("stone");
    expect(onProductMaterialLabel("fabric")).toMatch(/Fabric/i);
    expect(onProductMaterialLabel("powder")).toMatch(/Powder|metal/i);
    expect(onProductMaterialLabel("stone")).toMatch(/Dekton|stone/i);
  });

  it("lighting presets are non-destructive inspection knobs with distinct intensities", () => {
    expect(DEFAULT_ON_PRODUCT_LIGHTING).toBe("showroom_daylight");
    const day = onProductLightingConfig("showroom_daylight");
    const warm = onProductLightingConfig("warm_indoor");
    const sun = onProductLightingConfig("direct_sun");
    expect(day.keyColor).toBeTruthy();
    expect(warm.key).not.toBe(day.key);
    expect(sun.key).toBeGreaterThan(day.key);
  });

  it("StagedMediaReplacePanel wires sync zoom, Tile 2x2, on-product host, and inspection reset", () => {
    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
    );
    expect(panel).toContain('data-testid="staged-replace-zoom-controls"');
    expect(panel).toContain("staged-replace-zoom-${z.id}");
    expect(panel).toContain('data-testid="staged-replace-zoom-reset"');
    expect(panel).toContain('testId="staged-replace-current-zoom"');
    expect(panel).toContain('testId="staged-replace-new-zoom"');
    expect(panel).toContain("data-testid={testId}");
    expect(panel).toContain('id: "fit"');
    expect(panel).toContain('id: "1x"');
    expect(panel).toContain('id: "2x"');
    expect(panel).toContain('id: "4x"');
    expect(panel).toContain("Tile 2×2");
    expect(panel).toContain("SWATCH_TILE_2X2_BACKGROUND_SIZE");
    expect(panel).toContain("SwatchOnProductPreviewLazy");
    expect(panel).toContain('data-testid="staged-replace-on-product-host"');
    expect(panel).toContain("resetInspectionTools");
    expect(panel).toContain("finishCategory");
    expect(panel).toContain("confirmLockRef");
    expect(panel).toContain("AbortController");
    expect(panel).toContain("bakeTunedSwatchFile");
    expect(panel).toMatch(/never baked into the exported swatch/i);
    expect(panel).toMatch(/Intentionally omits zoom\/pan\/lighting/i);
    // Bake opts stay crop/tune/file only — zoom/pan/lighting stay out of the signature block
    const bakeOpts = panel.match(
      /async function bakeTunedSwatchFile\(opts: \{([\s\S]*?)\}\): Promise<File>/,
    );
    expect(bakeOpts?.[1] ?? "").toMatch(/tune:\s*SwatchTuneAdjustments/);
    expect(bakeOpts?.[1] ?? "").not.toMatch(/zoomMode|lightingPreset|pan:/);
    expect(panel).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(panel).not.toMatch(/WOO_LEDGER_MODE\s*=/);
  });

  it("On-Product preview exposes lighting presets and material-class testids", () => {
    const preview = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchOnProductPreview.tsx",
    );
    const helpers = read("src/lib/swatch-on-product-preview.ts");
    expect(preview).toContain('data-testid="staged-replace-on-product"');
    expect(preview).toContain('data-testid="staged-replace-lighting-presets"');
    expect(preview).toContain("staged-replace-lighting-${p.id}");
    expect(preview).toContain("ON_PRODUCT_LIGHTING_PRESETS");
    expect(helpers).toContain("showroom_daylight");
    expect(helpers).toContain("warm_indoor");
    expect(helpers).toContain("direct_sun");
    expect(preview).toContain('data-testid="staged-replace-on-product-class"');
    expect(preview).toContain("buildTunedPreviewCanvas");
    expect(preview).toContain("FabricCushion");
    expect(preview).toContain("PowderFrame");
    expect(preview).toContain("StoneSlab");
    expect(preview).toMatch(/inspection only/i);
  });

  it("phase docs lock FIN-BRV floors, add-on isolation, and no silent mode flips", () => {
    const plan = read("docs/cad_3d_bom_build_plan.md");
    expect(plan).toContain("swatch-side-by-side-zoom-and-on-product-preview");
    expect(plan).toContain("FIN-BRV-ARM-SOF-72X34");
    expect(plan).toContain("$2,880");
    expect(plan).toContain("$3,875");
    expect(plan).toMatch(/CAD\/3D\/BOM remains a toggleable add-on/i);
    expect(plan).toMatch(/DOWNSTREAM_MUTATIONS/i);
    const lock = read(".cursor/phase.lock");
    expect(lock).toContain("swatch-side-by-side-zoom-and-on-product-preview");
    expect(lock).toContain("StagedMediaReplacePanel.tsx");
    expect(lock).toContain("swatch-on-product-preview.ts");
  });
});
