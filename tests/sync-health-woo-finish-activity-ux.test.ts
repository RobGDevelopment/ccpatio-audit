/**
 * Phase `sync-health-woo-finish-activity-ux` — Sync & Health punch-list polish.
 * Static + pure-helper guards (no ledger flips, no DB writes).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isRoutineActivityNoise } from "@/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("sync-health-woo-finish-activity-ux", () => {
  it("store audit uses live finish count, not hardcoded 32/32", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(src).toContain("woo-audit-readiness-count");
    expect(src).toContain(
      "${assets.length}/${ECOMMERCE_32_FINISH_COUNT} finishes",
    );
    expect(src).not.toContain(
      "{ECOMMERCE_32_FINISH_COUNT}/{ECOMMERCE_32_FINISH_COUNT} finishes",
    );
    expect(src).toContain("URL only — keys missing");
    expect(src).toContain("Unsaved form values");
  });

  it("Woo connect placeholders stay blank when unconfigured", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(src).toContain('wooConnConfig?.source !== "unconfigured"');
    expect(src).toContain("woo-audit-key-status");
  });

  it("getWooConnectionBadge hydrates portal-saved creds before resolve", () => {
    const src = read("src/app/embed/admin/master-catalog/actions.ts");
    const idx = src.indexOf("export async function getWooConnectionBadge");
    expect(idx).toBeGreaterThan(-1);
    const slice = src.slice(idx, idx + 900);
    expect(slice).toContain("hydrateWooConnectionFromDb");
    expect(slice.indexOf("hydrateWooConnectionFromDb")).toBeLessThan(
      slice.indexOf("resolveWooConnection()"),
    );
  });

  it("stack drawer busy state keeps action labels (no bare …)", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
    );
    expect(src).toContain("syncingLabel(a.id, a.label, busyLabel)");
    expect(src).toContain('aria-label={a.label}');
    expect(src).toContain("normal-case");
    expect(src).not.toMatch(/return\s+"…"/);
  });

  it("Activity Log defaults to hiding routine harvest/hydrate noise", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
    );
    expect(src).toContain("activity-hide-routine-noise");
    expect(src).toContain("Hide routine harvest / hydrate noise");
    expect(src).toContain(
      "const [hideRoutineNoise, setHideRoutineNoise] = useState(true)",
    );
    expect(src).toContain("catalog_hydrate_applied");
    expect(isRoutineActivityNoise({
      actionType: "woo_harvest_applied",
      summary: "Harvested hero image for FIN-BRV-ARM-SOF-72X34",
    })).toBe(true);
    expect(isRoutineActivityNoise({
      actionType: "catalog_hydrate_applied",
      summary: "Hydrated slug for FIN-BRV-ARM-SOF-72X34",
    })).toBe(true);
    expect(isRoutineActivityNoise({
      actionType: "product_saved",
      summary: "Saved FIN-BRV-ARM-SOF-72X34 MSRP",
    })).toBe(false);
  });

  it("does not flip ledger or mutation modes", () => {
    const files = [
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
      "src/app/embed/admin/master-catalog/actions.ts",
    ];
    // Assignment only (`=` / `+=`), not equality checks (`===`).
    const assignEnv =
      /process\.env\.(DOWNSTREAM_MUTATIONS|WOO_LEDGER_MODE|ORDER_PIPELINE_MODE|QBO_LEDGER_MODE|CLOVER_LEDGER_MODE|GHL_FACTORY_ORDERS)\s*=(?!=)/;
    for (const rel of files) {
      expect(read(rel)).not.toMatch(assignEnv);
    }
  });
});
