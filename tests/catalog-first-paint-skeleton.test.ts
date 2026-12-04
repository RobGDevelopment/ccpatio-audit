/**
 * Phase `catalog-first-paint-skeleton` — Master Catalog first-paint skeletons.
 * Static guards only (no ledger flips, no DB writes).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("catalog-first-paint-skeleton", () => {
  it("route loading.tsx uses structured Metal-White skeleton (not spinner-only)", () => {
    const loading = read("src/app/embed/admin/master-catalog/loading.tsx");
    const skeleton = read(
      "src/app/embed/admin/master-catalog/CatalogFirstPaintSkeleton.tsx",
    );

    expect(loading).toContain('testId="master-catalog-loading"');
    expect(loading).toContain("CatalogFirstPaintSkeleton");
    expect(loading).toContain("Loading E-Commerce Portal…");
    expect(loading).toContain("bg-slate-100");
    expect(loading).toContain("text-slate-700");
    expect(loading).not.toContain("bg-[#0b0f17]");
    expect(loading).not.toContain("animate-spin rounded-full border-2 border-amber-400");

    expect(skeleton).toContain("bg-slate-100");
    expect(skeleton).toContain("text-slate-700");
    expect(skeleton).not.toContain("bg-[#0b0f17]");
    expect(skeleton).toContain("animate-pulse");
    expect(skeleton).toContain("ProductsToolbarSkeleton");
    expect(skeleton).toContain("ProductRowsSkeleton");
    expect(skeleton).toContain("FamilyCardsSkeleton");
  });

  it("portal products loading keeps testid and certified catalog copy with row skeleton", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const loadingIdx = portal.indexOf('data-testid="portal-products-loading"');
    const familiesIdx = portal.indexOf("<WebsiteFamilyCards");
    const emptyIdx = portal.indexOf('testId="portal-products-empty"');

    expect(portal).toContain("CatalogProductRowsSkeleton");
    expect(portal).toContain("CatalogFamilyCardsSkeleton");
    expect(portal).toContain('data-testid="portal-products-loading"');
    expect(portal).toContain("Loading certified catalog…");
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(familiesIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeLessThan(familiesIdx);
    expect(loadingIdx).toBeLessThan(emptyIdx);
  });

  it("WebsiteFamilyCards loading uses family-card skeleton before empty state", () => {
    const families = read(
      "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
    );
    const loadingIdx = families.indexOf("if (loading && rows.length === 0)");
    const emptyIdx = families.indexOf("if (cards.length === 0)");
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeLessThan(emptyIdx);
    expect(families).toContain("CatalogFamilyCardsSkeleton");
    expect(families).toContain("Loading certified catalog…");
  });

  it("preserves interactive product toolbar testids outside the loading branch", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    for (const id of [
      "portal-products-toolbar",
      "portal-search-input",
      "portal-category-select",
      "portal-readiness-select",
      "portal-listings-error",
      "portal-listings-retry",
      "tab3-view-all",
      "tab3-view-families",
    ]) {
      expect(portal).toContain(`data-testid="${id}"`);
    }
    expect(portal).toContain('testId="portal-products-empty"');
  });

  it("does not flip ledger or mutation modes", () => {
    const files = [
      "src/app/embed/admin/master-catalog/loading.tsx",
      "src/app/embed/admin/master-catalog/CatalogFirstPaintSkeleton.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
    ];
    const assignEnv =
      /process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE|ORDER_PIPELINE_MODE|QBO_LEDGER_MODE|CLOVER_LEDGER_MODE|GHL_FACTORY_ORDERS)\s*=(?!=)/;
    for (const rel of files) {
      expect(read(rel)).not.toMatch(assignEnv);
    }
  });

  it("phase.lock targets catalog-first-paint-skeleton only", () => {
    const lock = JSON.parse(read(".cursor/phase.lock")) as {
      phase_id: string;
      allowed_files: string[];
      notes?: string;
    };
    expect(lock.phase_id).toBe("catalog-first-paint-skeleton");
    expect(lock.allowed_files).toContain(
      "src/app/embed/admin/master-catalog/CatalogFirstPaintSkeleton.tsx",
    );
    expect(lock.allowed_files).not.toContain(".env");
    expect(String(lock.notes ?? "")).toMatch(/No ledger|ledger-mode|No schema/i);
  });
});
