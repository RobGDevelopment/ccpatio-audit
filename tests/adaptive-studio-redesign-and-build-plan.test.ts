import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  STUDIO_PHOTOS_MEDIA_FOLD,
  STUDIO_UPLOAD_TYPES,
  cadAssetKindForUploadType,
  cadLayoutForUploadType,
  isStudioUploadType,
  studioUploadTypeDef,
} from "@/server/ecommerce/studio-upload-types";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("adaptive-studio-redesign-and-build-plan", () => {
  it("exposes exactly four Step 1 types and folds Photos/Media", () => {
    expect(STUDIO_UPLOAD_TYPES.map((t) => t.id)).toEqual([
      "swatch",
      "product",
      "addon",
      "model3d",
    ]);
    expect(STUDIO_UPLOAD_TYPES.map((t) => t.label)).toEqual([
      "Swatch",
      "New Product",
      "New Add-On",
      "3D Model",
    ]);
    expect(STUDIO_PHOTOS_MEDIA_FOLD).toMatch(/no fifth Step 1/i);
    expect(isStudioUploadType("photos")).toBe(false);
    expect(studioUploadTypeDef("swatch")?.steps.length).toBeGreaterThan(0);
    expect(cadAssetKindForUploadType("addon")).toBe("addon");
    expect(cadAssetKindForUploadType("swatch")).toBeNull();
    expect(cadLayoutForUploadType("model3d")).toBe("dropzone_first");
    expect(cadLayoutForUploadType("product")).toBe("standard");
  });

  it("shell wires Step 1 selector, guide modal, and conditional panels", () => {
    const shell = read(
      "src/app/embed/admin/master-catalog/ecommerce/StudioUploadShell.tsx",
    );
    expect(shell).toContain("studio-upload-shell");
    expect(shell).toContain("studio-upload-type-selector");
    expect(shell).toContain("data-testid={t.testId}");
    expect(STUDIO_UPLOAD_TYPES.map((t) => t.testId)).toEqual([
      "studio-upload-type-swatch",
      "studio-upload-type-product",
      "studio-upload-type-addon",
      "studio-upload-type-model3d",
    ]);
    expect(shell).toContain("studio-panel-swatch");
    expect(shell).toContain("studio-panel-product");
    expect(shell).toContain("studio-panel-addon");
    expect(shell).toContain("studio-panel-model3d");
    expect(shell).toContain("studio-guide-open");
    expect(shell).toContain("StudioGuideModal");
    expect(shell).toContain('layout="dropzone_first"');
    expect(shell).toContain("lockAssetKind");

    const modal = read(
      "src/app/embed/admin/master-catalog/ecommerce/StudioGuideModal.tsx",
    );
    expect(modal).toContain("studio-guide-modal");
    expect(modal).toContain("studio-guide-photos-fold");
    expect(modal).toContain("role=\"dialog\"");
  });

  it("removes inline How-to-Add banner from IntakeMediaStudio", () => {
    const studio = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(studio).not.toContain("intake-howto-toggle");
    expect(studio).not.toContain("intake-howto-cards");
    expect(studio).not.toContain("? How to Add");
    expect(studio).not.toContain("HowToAddCards");
    expect(studio).toContain("hideInlineGuide");
    expect(studio).toContain("portal-panel-intake");
  });

  it("portal mounts StudioUploadShell for both studio3d sub-tabs", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("StudioUploadShell");
    expect(portal).toContain('tab === "swatches_media" ? "swatch" : null');
    expect(portal).not.toMatch(/workspace === "studio3d" && tab === "intake"\s*\?\s*\(\s*<CadIntakeStudio/);
    expect(portal).not.toMatch(/<IntakeMediaStudio[\s\S]{0,80}initialItems=\{intakeItems\}/);

    const helpers = read("src/server/ecommerce/two-tab-portal.ts");
    expect(helpers).toContain('label: "Upload Studio"');
    expect(helpers).toContain('label: "Swatch Queue"');
  });

  it("CadIntakeStudio keeps optional specs, upload status, bom_stale, dropzone-first", () => {
    const studio = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(studio).toContain("cad-optional-specs-toggle");
    expect(studio).toContain("cad-optional-specs-panel");
    expect(studio).toContain("cad-upload-status");
    expect(studio).toContain("cad-upload-status-idle");
    expect(studio).toContain("bom_stale");
    expect(studio).toContain("dropzone_first");
    expect(studio).toContain("lockAssetKind");
    expect(studio).toContain("cad-helper-kind-locked");
  });

  it("SOP documents Step 1 and Guide modal", () => {
    const sop = read("docs/sop/OPS_WORKSPACE_VIEWS.md");
    expect(sop).toContain("Upload Studio");
    expect(sop).toContain("Swatch Queue");
    expect(sop).toContain("Step 1");
    expect(sop).toContain("Guide");
    expect(sop).toMatch(/no fifth Step 1/i);
  });

  it("phase lock + build plan target this phase", () => {
    const lock = JSON.parse(read(".cursor/phase.lock")) as {
      phase_id: string;
      target_test: string;
    };
    expect(lock.phase_id).toBe("adaptive-studio-redesign-and-build-plan");
    expect(lock.target_test).toContain(
      "tests/adaptive-studio-redesign-and-build-plan.test.ts",
    );
    const plan = read("BUILD_PLAN.md");
    expect(plan).toContain("adaptive-studio-redesign-and-build-plan");
    expect(plan).toContain("Photos/Media");
  });
});
