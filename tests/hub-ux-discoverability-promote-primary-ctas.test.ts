import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("hub-ux-discoverability-promote-primary-ctas", () => {
  it("P0-1: IntakeMediaStudio exposes Update Swatch Image button, not tip-only hint", () => {
    const intake = read(
      "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
    );
    expect(intake).toContain('data-testid="intake-update-swatch-image"');
    expect(intake).toContain("Update Swatch Image");
    expect(intake).toContain("onUpdateSwatchImage");
    expect(intake).not.toContain('data-testid="intake-update-swatch-hint"');
    expect(intake).toContain("Re-Crop & Update Certified Swatch");

    const shell = read(
      "src/app/embed/admin/master-catalog/ecommerce/StudioUploadShell.tsx",
    );
    expect(shell).toContain("onUpdateSwatchImage");
    expect(shell).toContain("onUpdateSwatchImage={onUpdateSwatchImage}");

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("onUpdateSwatchImage={(item) =>");
    expect(portal).toContain("setStagedReplace");
    expect(portal).toContain("preferLoadExisting");
    expect(portal).toContain("kind: \"finish_swatch\"");
  });

  it("P0-2: Hub vs Woo lives beside Edit Details, not under Advanced/diagnostics", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("HubWooRowSyncControls");
    expect(portal).toContain("edit-details-");
    expect(portal).not.toContain("product-row-advanced-");
    expect(portal).not.toContain("Advanced / diagnostics");

    const hubBlock = portal.slice(
      portal.indexOf("edit-details-${row.globalSku}"),
      portal.indexOf("archive-product-${row.globalSku}") + 80,
    );
    expect(hubBlock).toContain("HubWooRowSyncControls");
    expect(hubBlock).toContain("compact");
  });

  it("P0-3: finish rows keep Update Swatch primary with Quick pick file secondary DropButtons", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("finish-quick-pick-");
    expect(portal).toContain("Quick pick file");
    expect(portal).toContain("Update Swatch Image");
    expect(portal).toContain("upload-thumb-");
    expect(portal).toContain("upload-texture-");

    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    expect(drawer).toContain("finish-quick-pick-");
    expect(drawer).toContain("Quick pick file");
    expect(drawer).toContain("Update Swatch Image");
  });

  it("preserves FIN-BRV floors and does not flip ledger / mutation modes", () => {
    const plan = read("docs/cad_3d_bom_build_plan.md");
    expect(plan).toContain("hub-ux-discoverability-promote-primary-ctas");
    expect(plan).toContain("FIN-BRV-ARM-SOF-72X34");
    expect(plan).toMatch(/\$2,?880/);
    expect(plan).toMatch(/\$3,?875/);
    expect(plan).toMatch(/DOWNSTREAM_MUTATIONS/);

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(portal).not.toMatch(/WOO_LEDGER_MODE\s*=/);

    const lock = read(".cursor/phase.lock");
    expect(lock).toContain("hub-ux-discoverability-promote-primary-ctas");
  });
});
