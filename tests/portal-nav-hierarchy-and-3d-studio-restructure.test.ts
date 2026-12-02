import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

describe("portal-nav-hierarchy-and-3d-studio-restructure", () => {
  it("exposes contextual sub-tabs per workspace and never cross-wires Orders", async () => {
    const {
      OPS_WORKSPACE_VIEWS,
      portalSubTabsForWorkspace,
      portalTabBelongsToWorkspace,
      catalogProductsEmptyState,
      workspaceViewFromPortalTab,
      defaultPortalTabForWorkspace,
    } = await import("@/server/ecommerce/two-tab-portal");

    expect(OPS_WORKSPACE_VIEWS.map((v) => v.id)).toEqual([
      "catalog",
      "studio3d",
      "orders",
      "sync",
    ]);
    expect(OPS_WORKSPACE_VIEWS.map((v) => v.label)).toEqual([
      "Catalog",
      "3D & Studio",
      "Orders & Fulfillment",
      "Sync & Health",
    ]);

    expect(portalSubTabsForWorkspace("catalog").map((t) => t.id)).toEqual([
      "products",
      "finishes",
      "needs_review",
    ]);
    expect(portalSubTabsForWorkspace("catalog").map((t) => t.label)).toEqual([
      "Products",
      "Finishes & Add-Ons",
      "Needs Review",
    ]);

    expect(portalSubTabsForWorkspace("studio3d").map((t) => t.id)).toEqual([
      "intake",
      "swatches_media",
    ]);
    expect(portalSubTabsForWorkspace("studio3d").map((t) => t.label)).toEqual([
      "SketchUp Upload & BOM",
      "Swatches & Media",
    ]);

    expect(portalSubTabsForWorkspace("orders")).toEqual([]);
    expect(portalSubTabsForWorkspace("sync").map((t) => t.id)).toEqual([
      "sync",
      "stack_health",
    ]);
    expect(portalSubTabsForWorkspace("sync").map((t) => t.label)).toEqual([
      "WooCommerce Sync",
      "Stack & Ledger Health",
    ]);

    expect(portalTabBelongsToWorkspace("products", "catalog")).toBe(true);
    expect(portalTabBelongsToWorkspace("intake", "catalog")).toBe(false);
    expect(portalTabBelongsToWorkspace("sync", "orders")).toBe(false);
    expect(portalTabBelongsToWorkspace("stack_health", "sync")).toBe(true);

    expect(workspaceViewFromPortalTab("swatches_media")).toBe("studio3d");
    expect(workspaceViewFromPortalTab("stack_health")).toBe("sync");
    expect(defaultPortalTabForWorkspace("studio3d")).toBe("intake");

    const empty = catalogProductsEmptyState({
      hasActiveFilters: true,
      listingsLoadedCount: 40,
    });
    expect(empty.cta).toBe("clear_filters");
    expect(empty.ctaLabel).toBe("Clear All Filters");
  });

  it("portal goTab never mutates workspace; studio panels are split", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("portalTabBelongsToWorkspace");
    expect(portal).toContain("portalSubTabsForWorkspace");
    expect(portal).toMatch(
      /Contextual sub-tab click — never mutates the top workspace selector/,
    );
    expect(portal).toContain('workspace === "studio3d" && tab === "intake"');
    expect(portal).toContain('workspace === "studio3d" && tab === "swatches_media"');
    expect(portal).toContain('workspace === "sync" && tab === "stack_health"');
    expect(portal).toContain("portal-panel-stack-health");
    const helpers = read("src/server/ecommerce/two-tab-portal.ts");
    expect(helpers).toContain('testId: "portal-tab-swatches-media"');
    expect(helpers).toContain('testId: "portal-tab-stack-health"');
    expect(helpers).toContain('testId: "portal-tab-intake"');
    // Split: SketchUp tab is Cad-only; Swatches tab hosts IntakeMediaStudio
    expect(portal).toContain('workspace === "studio3d" && tab === "intake"');
    expect(portal).toContain("<CadIntakeStudio");
    expect(portal).toContain('workspace === "studio3d" && tab === "swatches_media"');
    expect(portal).toContain("<IntakeMediaStudio");
    const intakeIdx = portal.indexOf('workspace === "studio3d" && tab === "intake"');
    const swatchIdx = portal.indexOf('workspace === "studio3d" && tab === "swatches_media"');
    const cadIdx = portal.indexOf("<CadIntakeStudio");
    const mediaIdx = portal.indexOf("<IntakeMediaStudio");
    expect(intakeIdx).toBeGreaterThan(-1);
    expect(swatchIdx).toBeGreaterThan(intakeIdx);
    expect(cadIdx).toBeGreaterThan(intakeIdx);
    expect(cadIdx).toBeLessThan(swatchIdx);
    expect(mediaIdx).toBeGreaterThan(swatchIdx);
  });

  it("CadIntakeStudio surfaces core naming + optional specs + upload status", () => {
    const studio = read(
      "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx",
    );
    expect(studio).toContain("SketchUp Upload");
    expect(studio).toContain("cad-optional-specs-toggle");
    expect(studio).toContain("cad-optional-specs-panel");
    expect(studio).toContain("cad-upload-status");
    expect(studio).toContain("cad-upload-status-idle");
    expect(studio).toContain("Piece Type");
    expect(studio).toContain("bom_stale");
    expect(studio).toContain("Approve Visuals");
    expect(studio).toContain("Approve Cut List / BOM");
  });

  it("SOP documents the new hierarchy", () => {
    const sop = read("docs/sop/OPS_WORKSPACE_VIEWS.md");
    expect(sop).toContain("Catalog");
    expect(sop).toContain("3D & Studio");
    expect(sop).toContain("SketchUp Upload & BOM");
    expect(sop).toContain("Swatches & Media");
    expect(sop).toContain("Stack & Ledger Health");
    expect(sop).toContain("Clear All Filters");
    expect(sop).toContain("never changes the top workspace");
  });
});
