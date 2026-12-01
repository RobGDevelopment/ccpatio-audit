import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyListingsByMiaPhase1Launch,
  countLaunchPhases,
  filterByLaunchPhaseScope,
  isMiaPhase1LaunchFamilyKey,
  isPhase1Launch,
  launchPhaseLabel,
  MIA_PHASE1_LAUNCH_FAMILY_LABELS,
  MIA_PHASE1_WEBSITE_FAMILY_KEYS,
  normalizeLaunchPhase,
  toggleLaunchPhase,
} from "@/server/ecommerce/launch-phase";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("catalog-phase1-launch-filter-and-toggle", () => {
  describe("launch-phase helpers", () => {
    it("normalizes and toggles phase_1 ↔ later", () => {
      expect(normalizeLaunchPhase("phase_1")).toBe("phase_1");
      expect(normalizeLaunchPhase("PHASE1")).toBe("phase_1");
      expect(normalizeLaunchPhase(null)).toBe("later");
      expect(isPhase1Launch("phase_1")).toBe(true);
      expect(isPhase1Launch("later")).toBe(false);
      expect(toggleLaunchPhase("phase_1")).toBe("later");
      expect(toggleLaunchPhase("later")).toBe("phase_1");
      expect(launchPhaseLabel("phase_1")).toBe("Phase 1");
      expect(launchPhaseLabel("later")).toBe("Later Phase");
    });

    it("filters Phase 1 Only by default and counts cohorts", () => {
      const rows = [
        { id: "a", launchPhase: "phase_1" },
        { id: "b", launchPhase: "later" },
        { id: "c", launchPhase: "phase_1" },
      ];
      expect(filterByLaunchPhaseScope(rows, "phase1_only").map((r) => r.id)).toEqual([
        "a",
        "c",
      ]);
      expect(filterByLaunchPhaseScope(rows, "all_phases")).toHaveLength(3);
      expect(countLaunchPhases(rows)).toEqual({ phase1: 2, later: 1, total: 3 });
    });
  });

  describe("Mia's 23 Initial Launch family mapping", () => {
    it("locks exactly 23 Mia family labels and website-family key coverage", () => {
      expect(MIA_PHASE1_LAUNCH_FAMILY_LABELS).toHaveLength(23);
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS.length).toBeGreaterThanOrEqual(23);
      // Single/Double chaise + Round Daybed are distinct keys
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain("bravada daybed");
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain("bravada round daybed");
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain(
        "bravada single chaise lounge",
      );
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain(
        "bravada double chaise lounge",
      );
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain(
        "ocean single chaise lounge",
      );
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain(
        "ocean double chaise lounge",
      );
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain("t table");
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain("fly table");
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain("lido umbrella");
      expect(MIA_PHASE1_WEBSITE_FAMILY_KEYS).toContain(
        "cantilever umbrella with base",
      );
    });

    it("accepts exact keys + Ocean Club / Cantilever / Chaise aliases", () => {
      expect(isMiaPhase1LaunchFamilyKey("bravada armless sofa")).toBe(true);
      expect(isMiaPhase1LaunchFamilyKey("bravada corner chaise")).toBe(true);
      expect(isMiaPhase1LaunchFamilyKey("ocean club chair with metal arm")).toBe(
        true,
      );
      expect(isMiaPhase1LaunchFamilyKey("ocean club chair")).toBe(true);
      expect(isMiaPhase1LaunchFamilyKey("cantilever umbrella")).toBe(true);
      expect(isMiaPhase1LaunchFamilyKey("ocean chaise lounge")).toBe(true);
      expect(isMiaPhase1LaunchFamilyKey("bravada chaise lounge")).toBe(true);
      // Explicitly NOT in Mia's 23
      expect(isMiaPhase1LaunchFamilyKey("bravada loveseat")).toBe(false);
      expect(isMiaPhase1LaunchFamilyKey("bravada swing")).toBe(false);
      expect(isMiaPhase1LaunchFamilyKey("brooklyn single chaise lounge")).toBe(
        false,
      );
      expect(isMiaPhase1LaunchFamilyKey("milan club chair")).toBe(false);
      expect(isMiaPhase1LaunchFamilyKey("fly leg barstool")).toBe(false);
    });

    it("classifies size / L-R / single-double variants under Mia families only", () => {
      const listings = [
        {
          id: "1",
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          productName: "Bravada Armless Sofa 72\"",
        },
        {
          id: "2",
          globalSku: "FIN-BRV-COR-SOF-72X34-LS",
          productName:
            'BRAVADA CORNER SOFA 72" x 34" x 31" BH (Left-Side Facing)',
        },
        {
          id: "3",
          globalSku: "FIN-BRV-DYB-84X84-RND",
          productName: 'BRAVADA ROUND DAYBED 84" DIAMETER',
        },
        {
          id: "4",
          globalSku: "FIN-BRV-DYB-72X72",
          productName: 'BRAVADA DAYBED 72" x 72" x 27" BH',
        },
        {
          id: "5",
          globalSku: "FIN-BRV-DOU-CHS-58X79",
          productName: "Bravada Double Chaise Lounge",
        },
        {
          id: "6",
          globalSku: "FIN-OCN-TAB-13X30",
          productName: "T Table",
        },
        {
          id: "7",
          globalSku: "FIN-OCN-TAB-34X12",
          productName: 'FLY TABLE 34" X 12"',
        },
        {
          id: "8",
          globalSku: "FIN-CAN-UMB",
          productName: "CANTILEVER UMBRELLA w/BASE",
        },
        {
          id: "9",
          globalSku: "FIN-TJM-UMB",
          productName: "LIDO UMBRELLA",
        },
        {
          id: "10",
          globalSku: "FIN-BRV-LOV-SOF-60X34",
          productName: "Bravada Loveseat",
        },
        {
          id: "11",
          globalSku: "FIN-BRK-SGL-CHS-38X79",
          productName: "Brooklyn Single Chaise Lounge",
        },
      ];

      const result = classifyListingsByMiaPhase1Launch(listings);
      const phase1Skus = result.phase1.map((r) => r.globalSku).sort();
      expect(phase1Skus).toEqual(
        [
          "FIN-BRV-ARM-SOF-72X34",
          "FIN-BRV-COR-SOF-72X34-LS",
          "FIN-BRV-DOU-CHS-58X79",
          "FIN-BRV-DYB-72X72",
          "FIN-BRV-DYB-84X84-RND",
          "FIN-CAN-UMB",
          "FIN-OCN-TAB-13X30",
          "FIN-OCN-TAB-34X12",
          "FIN-TJM-UMB",
        ].sort(),
      );
      expect(result.later.map((r) => r.globalSku).sort()).toEqual([
        "FIN-BRK-SGL-CHS-38X79",
        "FIN-BRV-LOV-SOF-60X34",
      ]);
      // Daybed vs Round Daybed stay distinct families
      expect(result.matchedFamilyKeys).toContain("bravada daybed");
      expect(result.matchedFamilyKeys).toContain("bravada round daybed");
      expect(result.matchedFamilyKeys).toContain("t table");
      expect(result.matchedFamilyKeys).toContain("fly table");
    });

    it("seed script only writes launch_phase (never prices / mia_approved)", () => {
      const seedSrc = read("scripts/ops/seed-ecommerce-listing-launch-phase.ts");
      expect(seedSrc).toContain("classifyListingsByMiaPhase1Launch");
      expect(seedSrc).toContain('launch_phase: "phase_1"');
      expect(seedSrc).toContain('launch_phase: "later"');
      expect(seedSrc).toMatch(/\.set\(\{\s*launch_phase:\s*"phase_1"/);
      expect(seedSrc).toMatch(/\.set\(\{\s*launch_phase:\s*"later"/);
      expect(seedSrc).not.toMatch(/\.set\(\{[^}]*aluminum_msrp/);
      expect(seedSrc).not.toMatch(/\.set\(\{[^}]*steel_msrp/);
      expect(seedSrc).not.toMatch(/\.set\(\{[^}]*mia_/);
    });
  });

  describe("wiring · migration + audit undo + UI + action", () => {
    it("0077 additive migration adds launch_phase with default later", () => {
      const sql = read(
        "src/server/db/migrations/0077_ecommerce_listing_launch_phase.sql",
      );
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS");
      expect(sql).toContain("launch_phase");
      expect(sql).toContain("DEFAULT 'later'");
      expect(sql).not.toMatch(/DROP\s+COLUMN/i);
      expect(sql).not.toMatch(/DROP\s+TABLE/i);
      const schema = read("src/server/db/schema.ts");
      expect(schema).toContain('launch_phase: text("launch_phase")');
      const journal = read("src/server/db/migrations/meta/_journal.json");
      expect(journal).toContain("0077_ecommerce_listing_launch_phase");
    });

    it("toggleListingLaunchPhaseAction writes before/after + restore whitelist", () => {
      const actions = read(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(actions).toContain(
        "export async function toggleListingLaunchPhaseAction",
      );
      expect(actions).toContain("listing_launch_phase_changed");
      expect(actions).toContain("writePortalAuditEntry");
      expect(actions).toContain("launch_phase: beforePhase");
      expect(actions).toContain("launch_phase: afterPhase");

      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toContain("listing_launch_phase_changed");
      expect(audit).toContain('"launch_phase"');
    });

    it("portal UI has Phase 1 filter toggle + row pill testids", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("launch-phase-scope-toggle");
      expect(portal).toContain("launch-phase-scope-phase1");
      expect(portal).toContain("launch-phase-scope-all");
      expect(portal).toContain("DEFAULT_LAUNCH_PHASE_SCOPE");
      expect(portal).toContain("toggle-phase1-${row.globalSku}");
      expect(portal).toContain("toggleListingLaunchPhaseAction");
      expect(portal).toContain("phaseScope: launchPhaseScope");
      expect(portal).toContain("filterByLaunchPhaseScope");

      const flat = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(flat).toContain("toggle-phase1-${row.globalSku}");
      expect(flat).toContain("toggleListingLaunchPhaseAction");
    });

    it("seed script exists", () => {
      expect(
        existsSync(
          join(ROOT, "scripts/ops/seed-ecommerce-listing-launch-phase.ts"),
        ),
      ).toBe(true);
    });
  });
});
