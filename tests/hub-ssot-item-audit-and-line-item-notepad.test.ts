import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  QC_NOTEPAD_PANEL,
  attributesHaveOpenQcNotes,
  countOpenQcNotes,
  qcStatusToStaff,
  staffStatusToQc,
} from "@/server/ecommerce/line-item-qc-notepad-pure";
import {
  ENTZO_NILIUM_SSOT,
  MIA_CHECKLIST_SKUS,
  auditAddonStorefrontVisibility,
  auditDektonConditionalAddons,
  auditFinishDisplaySsot,
  auditProductLineItemSsot,
  cornerChaiseFacingReady,
  daybedFlyTableUmbrellaReady,
  miniLoveseatHasErroneousBarHeight,
  singleChaiseArmAddonReady,
  stripErroneousBarHeightText,
} from "@/server/ecommerce/hub-ssot-item-audit";
import {
  COSENTINO_ENTZO_DISPLAY_NAME,
  COSENTINO_ENTZO_FINISH_SKU,
  NILIUM_DISPLAY_NAME,
  NILIUM_FINISH_SKU,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  isRemovedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("hub-ssot-item-audit-and-line-item-notepad", () => {
  describe("QC notepad pure helpers", () => {
    it("maps Open/Resolved ↔ staff_notes pending/completed", () => {
      expect(staffStatusToQc("pending")).toBe("open");
      expect(staffStatusToQc("acknowledged")).toBe("open");
      expect(staffStatusToQc("completed")).toBe("resolved");
      expect(qcStatusToStaff("open")).toBe("pending");
      expect(qcStatusToStaff("resolved")).toBe("completed");
      expect(QC_NOTEPAD_PANEL).toBe("line_item_qc");
    });

    it("counts open notes and reads attributes stamp", () => {
      expect(
        countOpenQcNotes([
          { status: "open" },
          { status: "resolved" },
          { status: "open" },
        ]),
      ).toBe(2);
      expect(attributesHaveOpenQcNotes({ qc_open_count: 2 })).toBe(true);
      expect(attributesHaveOpenQcNotes({ qc_open_count: 0 })).toBe(false);
      expect(attributesHaveOpenQcNotes({})).toBe(false);
    });
  });

  describe("Mia checklist SSOT verification", () => {
    it("keeps Entzo / Nilium display expectations", () => {
      expect(ENTZO_NILIUM_SSOT[COSENTINO_ENTZO_FINISH_SKU]).toBe(
        COSENTINO_ENTZO_DISPLAY_NAME,
      );
      expect(ENTZO_NILIUM_SSOT[NILIUM_FINISH_SKU]).toBe(NILIUM_DISPLAY_NAME);
      expect(
        auditFinishDisplaySsot({
          sku: COSENTINO_ENTZO_FINISH_SKU,
          displayName: "Edora",
        }).ok,
      ).toBe(false);
      expect(
        auditFinishDisplaySsot({
          sku: COSENTINO_ENTZO_FINISH_SKU,
          displayName: "Entzo",
        }).ok,
      ).toBe(true);
      expect(
        auditFinishDisplaySsot({
          sku: NILIUM_FINISH_SKU,
          displayName: "Nilium",
        }).ok,
      ).toBe(true);
    });

    it("flags Mini Loveseat erroneous Bar Height and strips it", () => {
      expect(
        miniLoveseatHasErroneousBarHeight({
          globalSku: "FIN-BRV-MIN-LOV-48X34",
          productName: "Bravada Mini Loveseat (Bar Height)",
        }),
      ).toBe(true);
      expect(
        miniLoveseatHasErroneousBarHeight({
          globalSku: "FIN-BRV-MIN-LOV-48X34",
          productName: "Bravada Mini Loveseat",
          configPill: "Arm options",
        }),
      ).toBe(false);
      expect(stripErroneousBarHeightText("Bravada Mini Loveseat (Bar Height)")).toBe(
        "Bravada Mini Loveseat",
      );
      const findings = auditProductLineItemSsot({
        globalSku: "FIN-BRV-MIN-LOV-48X34",
        productName: "Bravada Mini Loveseat Bar Height",
      });
      expect(findings.some((f) => f.code === "mini_loveseat_bar_height" && !f.ok)).toBe(
        true,
      );
    });

    it("verifies Single Chaise arm options, Corner Chaise facing, Daybed fly/umbrella", () => {
      expect(
        singleChaiseArmAddonReady({ globalSku: "FIN-BRV-SGL-CHS-30X79" }).ok,
      ).toBe(true);
      expect(
        cornerChaiseFacingReady({
          globalSku: "FIN-BRV-COR-CHS-84X34",
          childSkus: ["FIN-BRV-COR-CHS-84X34-LS", "FIN-BRV-COR-CHS-84X34-RS"],
        }).ok,
      ).toBe(true);
      const day = daybedFlyTableUmbrellaReady({
        globalSku: "FIN-BRV-DYB-84X84",
      });
      expect(day.ok).toBe(true);
      expect(day.supportsFlyTable).toBe(true);
      expect(day.supportsUmbrellaHolder).toBe(true);
    });

    it("suppresses ADD-PRO-COV / ADD-QDR-COR and keeps Dekton conditionals", () => {
      expect(isRemovedStorefrontAddon(MIA_CHECKLIST_SKUS.quickDry)).toBe(true);
      expect(
        auditAddonStorefrontVisibility({
          addonSku: "ADD-QDR-COR",
          isActive: true,
        }).ok,
      ).toBe(true);
      expect(
        auditAddonStorefrontVisibility({
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          isActive: false,
        }).ok,
      ).toBe(true);
      expect(
        auditAddonStorefrontVisibility({
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          isActive: true,
        }).ok,
      ).toBe(false);
      const dekton = auditDektonConditionalAddons();
      expect(dekton.every((f) => f.ok)).toBe(true);
    });
  });

  describe("wiring / phase lock", () => {
    it("Phase N remains CERTIFIED in PROJECT_STATE with notepad + audit files present", () => {
      const state = read("PROJECT_STATE.md");
      expect(state).toContain("hub-ssot-item-audit-and-line-item-notepad");
      expect(state).toMatch(
        /hub-ssot-item-audit-and-line-item-notepad.*CERTIFIED|CERTIFIED \(Phase N\)/i,
      );
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/line-item-qc-notepad-pure.ts")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/line-item-qc-notepad.ts")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "src/server/ecommerce/hub-ssot-item-audit.ts")),
      ).toBe(true);
      expect(
        existsSync(
          join(
            ROOT,
            "src/app/embed/admin/master-catalog/ecommerce/LineItemQcNotepad.tsx",
          ),
        ),
      ).toBe(true);
    });

    it("UI + actions expose QC notepad and Open QC Notes filter", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      const finishes = read(
        "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
      );
      const notepad = read(
        "src/app/embed/admin/master-catalog/ecommerce/LineItemQcNotepad.tsx",
      );
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      const phase1 = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      const cleanup = read("src/server/ecommerce/ssot-hub-data-cleanup.ts");

      expect(drawer).toContain("LineItemQcNotepad");
      expect(finishes).toContain("LineItemQcNotepad");
      expect(notepad).toContain("portal-qc-notepad-");
      expect(notepad).toContain("finish-qc-notepad-");
      expect(notepad).toContain("Resolve");
      expect(portal).toContain("open_qc");
      expect(portal).toContain("Open QC Notes");
      expect(portal).toContain("product-qc-note-");
      expect(phase1).toContain("live-row-qc-note-");
      expect(phase1).toContain("qcNotesOnly");
      expect(actions).toContain("addLineItemQcNoteAction");
      expect(actions).toContain("setLineItemQcNoteStatusAction");
      expect(actions).toContain("listLineItemQcNotesAction");
      expect(actions).toContain("scrubMiniLoveseat");
      expect(audit).toContain("qc_notepad_note_added");
      expect(cleanup).toContain("scrubMiniLoveseatBarHeightCopy");
    });

    it("cad build plan documents Phase N notepad + SSOT verification", () => {
      const planPath = "docs/cad_3d_bom_build_plan.md";
      expect(existsSync(join(ROOT, planPath))).toBe(true);
      const plan = read(planPath);
      expect(plan).toContain("hub-ssot-item-audit-and-line-item-notepad");
      expect(plan).toMatch(/QC Notepad|Line-Item Notes/i);
      expect(plan).toContain("ADD-PRO-COV");
    });
  });
});
