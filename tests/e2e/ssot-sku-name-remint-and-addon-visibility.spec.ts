import { expect, test } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/**
 * Static E2E contract for Phase M — verifies Hub UI affordances are wired.
 * Live Woo/NMI cart proofs are operator gates in
 * docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md (never skipped here).
 */
test.describe("ssot-sku-name-remint-and-addon-visibility e2e contract", () => {
  test("portal drawer + finish drawer + addons manager expose remint/active controls", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    const finishes = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    const addons = read(
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    );

    expect(drawer).toContain('data-testid="portal-drawer-name-sku-banner"');
    expect(drawer).toContain('data-testid="portal-drawer-update-sku-to-match-name"');
    expect(finishes).toContain("finish-name-sku-banner-");
    expect(finishes).toContain("finish-update-sku-to-match-name-");
    expect(finishes).toContain("finish-roster-sku-locked-note-");
    expect(addons).toContain('data-testid="phase1-addons-assign-multiselect"');
    expect(addons).toContain("phase1-addon-active-toggle-");
    expect(addons).toContain("phase1-addon-edit-active-");
    // No single-select dropdown assigner for add-ons anymore.
    expect(addons).not.toContain('data-testid="phase1-addons-assign-addon"');
  });

  test("cutover SOP is present for staging E2E + production gates", () => {
    const sop = join(ROOT, "docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md");
    expect(existsSync(sop)).toBe(true);
    const body = read("docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md");
    expect(body).toContain("Phase O");
    expect(body).toContain("Phase P");
    expect(body).toContain("FedEx");
    expect(body).toContain("webhook");
  });
});
