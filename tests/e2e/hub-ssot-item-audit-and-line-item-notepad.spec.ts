import { expect, test } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/**
 * Static E2E contract for Phase N — Line-Item QC Notepad + Hub SSOT checklist wiring.
 */
test.describe("hub-ssot-item-audit-and-line-item-notepad e2e contract", () => {
  test("product/finish drawers mount QC notepad with Open/Resolved controls", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    const finishes = read(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );
    const notepad = read(
      "src/app/embed/admin/master-catalog/ecommerce/LineItemQcNotepad.tsx",
    );

    expect(drawer).toContain("LineItemQcNotepad");
    expect(finishes).toContain("finish-qc-notepad-wrap-");
    expect(notepad).toContain('data-testid={`${testPrefix}-draft`}');
    expect(notepad).toContain('data-testid={`${testPrefix}-add`}');
    expect(notepad).toContain("Resolve");
    expect(notepad).toContain("Reopen");
    expect(notepad).toContain("Show resolved");
  });

  test("catalog list exposes QC note indicator + Open QC Notes filter", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const phase1 = read(
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    );

    expect(portal).toContain('option value="open_qc"');
    expect(portal).toContain("Open QC Notes");
    expect(portal).toContain("product-qc-note-");
    expect(portal).toContain("listSkusWithOpenQcNotesAction");
    expect(phase1).toContain("live-row-qc-note-");
    expect(phase1).toContain("data-has-qc-note");
  });

  test("phase lock + build plan + PROJECT_STATE reference this phase", () => {
    const lock = JSON.parse(read(".cursor/phase.lock")) as { phase_id: string };
    expect(lock.phase_id).toBe("hub-ssot-item-audit-and-line-item-notepad");
    expect(existsSync(join(ROOT, "BUILD_PLAN.md"))).toBe(true);
    expect(read("BUILD_PLAN.md")).toContain("hub-ssot-item-audit-and-line-item-notepad");
    expect(read("PROJECT_STATE.md")).toContain("hub-ssot-item-audit-and-line-item-notepad");
    expect(read("docs/cad_3d_bom_build_plan.md")).toContain(
      "hub-ssot-item-audit-and-line-item-notepad",
    );
  });
});
