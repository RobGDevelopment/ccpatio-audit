import { expect, test } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/**
 * Static E2E contract for Phase O — Woo size variation grouping + parent sync UX.
 */
test.describe("woo-size-variation-grouping-and-parent-sync e2e contract", () => {
  test("product drawer exposes size-variation checkbox and parent picker", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain('data-testid="portal-drawer-size-variation-of-parent"');
    expect(drawer).toContain('data-testid="portal-drawer-size-parent-key"');
    expect(drawer).toContain('data-testid="portal-drawer-size-anchor-sku"');
    expect(drawer).toContain("Size variation of a base parent product");
    expect(drawer).toContain("wooSizeVariationOf");
    expect(drawer).toContain("wooSizeParentKey");
  });

  test("Hub vs Woo modal shows shape badge and duplicate-simple flag", () => {
    const views = read(
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    );
    expect(views).toContain("hub-woo-product-shape-");
    expect(views).toContain("productShapeLabel");
    expect(views).toContain("hub-woo-duplicate-simples-");
    expect(views).toContain("duplicateStandaloneWooPages");
    expect(views).toContain("archive/redirect after Variable push");
  });

  test("catalog readiness can render Variable · N sizes for size families", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("sizeVariationCount");
    expect(portal).toContain("sizeFamilyCounts");
    expect(portal).toContain("familyProductKind");
    expect(read("src/server/ecommerce/portal-readiness.ts")).toContain(
      "formatSizeVariableFacingLabel",
    );
  });

  test("phase lock + build plan + PROJECT_STATE reference this phase", () => {
    const lock = JSON.parse(read(".cursor/phase.lock")) as { phase_id: string };
    expect(lock.phase_id).toBe("woo-size-variation-grouping-and-parent-sync");
    expect(existsSync(join(ROOT, "BUILD_PLAN.md"))).toBe(true);
    expect(read("BUILD_PLAN.md")).toContain(
      "woo-size-variation-grouping-and-parent-sync",
    );
    expect(read("PROJECT_STATE.md")).toContain(
      "woo-size-variation-grouping-and-parent-sync",
    );
    expect(read("docs/cad_3d_bom_build_plan.md")).toContain(
      "woo-size-variation-grouping-and-parent-sync",
    );
  });
});
