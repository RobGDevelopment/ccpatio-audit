import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyTuneToImageData,
  bakeOutputMime,
  DEFAULT_SWATCH_TUNE,
  hasSwatchTuneAdjustments,
  isSupportedSwatchImageFile,
  nextRotation90,
  normalizeSwatchTune,
  resetSwatchTune,
  swatchReplacePropagationSummary,
  swatchTuneCssFilter,
  totalRotationDeg,
} from "@/lib/swatch-visual-tune";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("swatch-update-tuning-and-failsafe-replace", () => {
  it("swatch-visual-tune pure helpers clamp, rotate, filter, and detect dirty state", () => {
    expect(hasSwatchTuneAdjustments(DEFAULT_SWATCH_TUNE)).toBe(false);
    expect(hasSwatchTuneAdjustments(resetSwatchTune())).toBe(false);
    const dirty = normalizeSwatchTune({ brightness: 20, rotation90: 90 });
    expect(hasSwatchTuneAdjustments(dirty)).toBe(true);
    expect(dirty.brightness).toBe(20);
    expect(dirty.rotation90).toBe(90);
    expect(normalizeSwatchTune({ brightness: 999 }).brightness).toBe(100);
    expect(normalizeSwatchTune({ fineAngleDeg: -40 }).fineAngleDeg).toBe(-15);
    expect(nextRotation90(0)).toBe(90);
    expect(nextRotation90(270)).toBe(0);
    expect(totalRotationDeg({ ...DEFAULT_SWATCH_TUNE, rotation90: 90, fineAngleDeg: 2.5 })).toBe(
      92.5,
    );
    expect(swatchTuneCssFilter(dirty)).toContain("brightness(");
    expect(bakeOutputMime("foo.png").ext).toBe("png");
    expect(bakeOutputMime("foo.jpg").mime).toBe("image/jpeg");
  });

  it("applyTuneToImageData mutates pixels without throwing on ImageData-like buffers", () => {
    const data = {
      width: 2,
      height: 2,
      data: new Uint8ClampedArray(2 * 2 * 4),
    };
    for (let i = 0; i < data.data.length; i += 4) {
      data.data[i] = 120;
      data.data[i + 1] = 120;
      data.data[i + 2] = 120;
      data.data[i + 3] = 255;
    }
    const out = applyTuneToImageData(
      data,
      normalizeSwatchTune({ brightness: 50, contrast: 10 }),
    );
    expect(out.width).toBe(2);
    expect(out.height).toBe(2);
    expect(out.data[0]).not.toBe(120);
  });

  it("isSupportedSwatchImageFile rejects empty / unsupported types", () => {
    expect(isSupportedSwatchImageFile(null)).toBe(false);
    expect(
      isSupportedSwatchImageFile(new File([new Uint8Array([1, 2, 3])], "x.gif", { type: "image/gif" })),
    ).toBe(false);
    expect(
      isSupportedSwatchImageFile(
        new File([new Uint8Array([1, 2, 3])], "x.jpg", { type: "image/jpeg" }),
      ),
    ).toBe(true);
  });

  it("propagation summary covers Hub SSOT, 3D/studio, and Woo cache-bust without mode flips", () => {
    const lines = swatchReplacePropagationSummary({
      sku: "FAB-TEST",
      slot: "texture_2k",
      kind: "finish_swatch",
    });
    expect(lines.some((l) => /Hub SSOT/i.test(l))).toBe(true);
    expect(lines.some((l) => /3D|studio/i.test(l))).toBe(true);
    expect(lines.some((l) => /WooCommerce|cache-bust/i.test(l))).toBe(true);
    expect(lines.join(" ")).toMatch(/DOWNSTREAM_MUTATIONS|ledger/i);
  });

  it("StagedMediaReplacePanel exposes tune controls, fail-safe confirm, load-existing, and AbortSignal", () => {
    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
    );
    expect(panel).toContain('data-testid="staged-media-replace-panel"');
    expect(panel).toContain('data-testid="staged-replace-tune-controls"');
    expect(panel).toContain('data-testid="staged-replace-rotate-90"');
    expect(panel).toContain('data-testid="staged-replace-reset-tune"');
    expect(panel).toContain('data-testid="staged-replace-preview-tile"');
    expect(panel).toContain('data-testid="staged-replace-load-existing"');
    expect(panel).toContain('data-testid="staged-replace-change-file"');
    expect(panel).toContain("Upload new replacement");
    expect(panel).toContain('data-testid="staged-replace-confirm-everywhere"');
    expect(panel).toContain('data-testid="staged-replace-go-back"');
    expect(panel).toContain('data-testid="staged-replace-propagation"');
    expect(panel).toContain("Yes, Replace Everywhere");
    expect(panel).toContain("Are you sure?");
    expect(panel).toContain("confirmLockRef");
    expect(panel).toContain("AbortController");
    expect(panel).toContain("bakeTunedSwatchFile");
    expect(panel).toContain("preferLoadExisting");
    expect(panel).toContain("sourceUrl");
    expect(panel).toContain("Cancel / Keep Current");
    expect(panel).toContain("Review & Confirm");
  });

  it("right-panel FinishRow / DarkFinishRow expose Update Swatch Image entry", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    expect(drawer).toContain("Update Swatch Image");
    expect(drawer).toContain("update-swatch-image-");
    expect(drawer).toContain("onUpdateSwatchImage");
    expect(drawer).toContain("preferLoadExisting");

    const ecc = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(ecc).toContain("Update Swatch Image");
    expect(ecc).toContain("onUpdateSwatchImage");
    expect(ecc).toContain("preferLoadExisting");

    const lightbox = read(
      "src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx",
    );
    expect(lightbox).toContain("Update Swatch Image");
    expect(lightbox).toContain('data-testid="lightbox-replace"');
  });

  it("commit-upload audit includes swatch_url + swatch_thumb_url and undo restore maps swatch_url safely", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain("swatch_url");
    expect(route).toContain("swatch_thumb_url");
    expect(route).toContain('actionType: "media_uploaded"');
    expect(route).toContain("undoable: true");
    expect(route).toContain("woo_cache_bust_ready");
    expect(route).toContain("ledger_mode_flips: false");

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    const restoreFinish = audit.slice(
      audit.indexOf("async function restoreFinishAssets"),
      audit.indexOf("async function restoreMiaResolution"),
    );
    expect(restoreFinish).toContain("swatch_thumb_url");
    expect(restoreFinish).toContain('if ("swatch_url" in row');
    expect(restoreFinish).toContain("texture_2k_url");
  });

  it("IntakeMediaStudio keeps certified re-crop and exposes Update Swatch Image button", () => {
    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(intake).toContain("showCertifiedRecrop");
    expect(intake).toContain("Re-Crop & Update Certified Swatch");
    expect(intake).toContain('data-testid="intake-update-swatch-image"');
    expect(intake).toContain("Update Swatch Image");
    expect(intake).not.toContain('data-testid="intake-update-swatch-hint"');
  });

  it("preserves FIN-BRV floors and does not flip ledger / mutation modes", () => {
    const plan = read("docs/cad_3d_bom_build_plan.md");
    expect(plan).toContain("swatch-update-tuning-and-failsafe-replace");
    expect(plan).toContain("FIN-BRV-ARM-SOF-72X34");
    expect(plan).toMatch(/\$2,?880/);
    expect(plan).toMatch(/\$3,?875/);
    expect(plan).toMatch(/DOWNSTREAM_MUTATIONS/);

    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx",
    );
    expect(panel).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(panel).not.toMatch(/WOO_LEDGER_MODE\s*=/);
  });
});
