import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  VALID_FILENAME_EXAMPLES,
  buildHelperFilename,
  crossCheckFilenameDimsAgainstBoundingBox,
  decideSketchUpCadMint,
  formatRevisionLabel,
  nextRevisionNumber,
  parseSketchUpFilename,
  resolveFilenameAgainstHubRoster,
} from "@/server/ecommerce/sketchup-filename-minter";
import {
  assertPromotionPreservesHubPricing,
  buildCadAuditEnvelope,
  buildVisualPromotionPatch,
  canApproveBom,
  canApproveVisuals,
  planBomApprovalUndo,
  planVisualApprovalUndo,
  sortStagedReviewQueue,
  type CadRevisionSnapshot,
} from "@/server/ecommerce/cad-staged-intake-pure";
import type { HubSkuRosterEntry } from "@/server/ecommerce/measurement-aware-sku-normalizer";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const hubRoster: HubSkuRosterEntry[] = [
  {
    globalSku: "FIN-BRV-ARM-SOF-72X34",
    productName: "Bravada Armless Sofa 72×34",
    steelMsrp: 2880,
    aluminumMsrp: 3875,
    aliases: ["FIN-BRV-ARM-SOF-72X34-ALU"],
    lengthIn: 72,
    depthIn: 34,
  },
];

function baseRevision(
  overrides: Partial<CadRevisionSnapshot> = {},
): CadRevisionSnapshot {
  return {
    id: "rev-1",
    canonicalSku: "FIN-BRV-ARM-SOF-72X34",
    assetKind: "product",
    revision: 1,
    fileSha256: "a".repeat(64),
    sourceFilename: "FIN-BRV-ARM-SOF-72X34.glb",
    daeUrl: null,
    glbUrl: "https://cdn.example/sofa.glb",
    usdzUrl: "https://cdn.example/sofa.usdz",
    renderUrls: ["https://cdn.example/render.jpg"],
    extractedBomJson: {
      cut_list: [{ profile: "SQ2-16", lengthIn: 72, qtyEa: 2 }],
    },
    visualStatus: "pending",
    bomStatus: "pending",
    uploadedByEmail: "mia@ccpatio.com",
    uploadedByName: "Mia",
    approvedVisualsBy: null,
    approvedBomBy: null,
    ...overrides,
  };
}

describe("sketchup-filename-sku-minter-and-staged-intake", () => {
  describe("filename SKU minting — base FIN-*", () => {
    it("parses FIN-BRV-ARM-SOF-72X34.dae", () => {
      const parsed = parseSketchUpFilename("FIN-BRV-ARM-SOF-72X34.dae");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.assetKind).toBe("product");
      expect(parsed.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
      expect(parsed.collectionCode).toBe("BRV");
      expect(parsed.typeOrCatCode).toBe("ARM-SOF");
      expect(parsed.dims.dimsToken).toBe("72X34");
      expect(parsed.extension).toBe("dae");
    });

    it("preserves SPEC tokens on FIN-OCN-TAB-30X12-BAR.glb", () => {
      const parsed = parseSketchUpFilename("FIN-OCN-TAB-30X12-BAR.glb");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.canonicalSku).toBe("FIN-OCN-TAB-30X12-BAR");
      expect(parsed.dims.specTokens).toEqual(["BAR"]);
    });

    it("rejects malformed filenames with plain-English examples", () => {
      const bad = parseSketchUpFilename("sofa export final.glb");
      expect(bad.ok).toBe(false);
      if (bad.ok) return;
      expect(bad.error).toMatch(/Spaces are not allowed|must start with FIN-/i);
      expect(bad.examples).toEqual(expect.arrayContaining([...VALID_FILENAME_EXAMPLES.slice(0, 2)]));
    });
  });

  describe("filename SKU minting — ADDON-*", () => {
    it("parses ADDON-BRV-PIL-SQB-17X17.glb", () => {
      const parsed = parseSketchUpFilename("ADDON-BRV-PIL-SQB-17X17.glb");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.assetKind).toBe("addon");
      expect(parsed.canonicalSku).toBe("ADDON-BRV-PIL-SQB-17X17");
      expect(parsed.collectionCode).toBe("BRV");
      expect(parsed.typeOrCatCode).toBe("PIL");
      expect(parsed.nameToken).toBe("SQB");
      expect(parsed.dims.dimsToken).toBe("17X17");
    });

    it("accepts ADDON-ALL collection for covers", () => {
      const parsed = parseSketchUpFilename("ADDON-ALL-COV-PRO-72X34.dae");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.collectionCode).toBe("ALL");
    });

    it("Filename Helper builds copy-ready names", () => {
      expect(
        buildHelperFilename({
          assetKind: "product",
          collectionCode: "BRV",
          typeOrCatCode: "ARM-SOF",
          widthIn: 72,
          depthIn: 34,
          extension: "dae",
        }),
      ).toBe("FIN-BRV-ARM-SOF-72X34.dae");
      expect(
        buildHelperFilename({
          assetKind: "addon",
          collectionCode: "BRV",
          typeOrCatCode: "PIL",
          nameToken: "SQB",
          widthIn: 17,
          depthIn: 17,
          extension: "glb",
        }),
      ).toBe("ADDON-BRV-PIL-SQB-17X17.glb");
    });
  });

  describe("SHA-256 duplicate blocking + revision bumping", () => {
    it("blocks identical SHA-256 re-uploads", () => {
      const sha = "b".repeat(64);
      const decision = decideSketchUpCadMint({
        filename: "FIN-BRV-ARM-SOF-72X34.glb",
        fileSha256: sha,
        existing: [
          {
            canonicalSku: "FIN-BRV-ARM-SOF-72X34",
            revision: 1,
            fileSha256: sha,
          },
        ],
        roster: hubRoster,
      });
      expect(decision.action).toBe("reject_sha_duplicate");
      if (decision.action !== "reject_sha_duplicate") return;
      expect(decision.message).toMatch(/Identical file already staged/i);
      expect(decision.message).toMatch(/v1/);
    });

    it("bumps revision when canonical SKU exists with a different SHA", () => {
      const decision = decideSketchUpCadMint({
        filename: "FIN-BRV-ARM-SOF-72X34.glb",
        fileSha256: "c".repeat(64),
        existing: [
          {
            canonicalSku: "FIN-BRV-ARM-SOF-72X34",
            revision: 1,
            fileSha256: "d".repeat(64),
          },
          {
            canonicalSku: "FIN-BRV-ARM-SOF-72X34",
            revision: 2,
            fileSha256: "e".repeat(64),
          },
        ],
        roster: hubRoster,
      });
      expect(decision.action).toBe("revise_existing");
      if (decision.action !== "revise_existing") return;
      expect(decision.revision).toBe(3);
      expect(decision.priorRevision).toBe(2);
      expect(formatRevisionLabel(decision.revision)).toBe("v3");
    });

    it("mints v1 for a brand-new SKU", () => {
      expect(nextRevisionNumber([])).toBe(1);
      const decision = decideSketchUpCadMint({
        filename: "FIN-OCN-TAB-30X12.glb",
        fileSha256: "f".repeat(64),
        existing: [],
        roster: hubRoster,
      });
      expect(decision.action).toBe("mint_new");
      if (decision.action !== "mint_new") return;
      expect(decision.revision).toBe(1);
      expect(decision.canonicalSku).toBe("FIN-OCN-TAB-30X12");
    });

    it("resolves Hub aliases / previous_skus without minting a duplicate product", () => {
      const hit = resolveFilenameAgainstHubRoster("FIN-BRV-ARM-SOF-72X34-ALU", hubRoster);
      expect(hit.action).toBe("alias");
      expect(hit.hubCanonical).toBe("FIN-BRV-ARM-SOF-72X34");
    });
  });

  describe("bounding-box dimension cross-check", () => {
    it("flags mismatches for review without blocking", () => {
      const parsed = parseSketchUpFilename("FIN-BRV-ARM-SOF-72X34.glb");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const check = crossCheckFilenameDimsAgainstBoundingBox(parsed.dims, {
        widthIn: 80,
        depthIn: 34,
      });
      expect(check.needsReview).toBe(true);
      expect(check.mismatches.some((m) => m.axis === "width")).toBe(true);
      expect(check.summary).toMatch(/Dimension mismatch/i);
    });
  });

  describe("dual approval gating", () => {
    it("allows independent visual vs BOM approval", () => {
      const rev = baseRevision();
      expect(canApproveVisuals(rev).ok).toBe(true);
      expect(canApproveBom(rev).ok).toBe(true);

      expect(canApproveVisuals({ visualStatus: "approved" }).ok).toBe(false);
      expect(
        canApproveBom({ bomStatus: "pending", extractedBomJson: null }).ok,
      ).toBe(false);
    });

    it("visual promotion never includes Hub SSOT price keys", () => {
      const promo = buildVisualPromotionPatch(baseRevision());
      expect(promo.listingPatch).toBeTruthy();
      const guard = assertPromotionPreservesHubPricing(
        promo.listingPatch as unknown as Record<string, unknown>,
      );
      expect(guard.ok).toBe(true);
      expect(promo.forbiddenPriceKeys).toEqual(
        expect.arrayContaining(["steel_msrp", "aluminum_msrp", "sale_price"]),
      );
      expect(
        assertPromotionPreservesHubPricing({
          model_3d_glb_url: "x",
          aluminum_msrp: 1,
        }).ok,
      ).toBe(false);
    });

    it("preserves FIN-BRV-ARM-SOF-72X34 Hub floors ($2,880 / $3,875) in roster fixture", () => {
      expect(hubRoster[0]!.steelMsrp).toBe(2880);
      expect(hubRoster[0]!.aluminumMsrp).toBe(3875);
      const promo = buildVisualPromotionPatch(baseRevision());
      expect(JSON.stringify(promo.listingPatch)).not.toMatch(/2880|3875|steel_msrp|aluminum_msrp/);
    });

    it("sorts pending dual-gate rows first", () => {
      const sorted = sortStagedReviewQueue([
        baseRevision({ id: "a", revision: 1, visualStatus: "approved", bomStatus: "approved" }),
        baseRevision({ id: "b", revision: 2, visualStatus: "pending", bomStatus: "pending" }),
      ]);
      expect(sorted[0]!.id).toBe("b");
    });
  });

  describe("portal_audit_log undo envelopes", () => {
    it("builds before/after with GHL actor_name + actor_email", () => {
      const env = buildCadAuditEnvelope({
        action: "cad_visuals_approved",
        revision: baseRevision({ visualStatus: "approved", approvedVisualsBy: "Mia" }),
        actorName: "Mia",
        actorEmail: "mia@ccpatio.com",
        before: {
          listings: [
            {
              global_sku: "FIN-BRV-ARM-SOF-72X34",
              model_3d_glb_url: null,
              steel_msrp_ssot: "2880.00",
              aluminum_msrp_ssot: "3875.00",
            },
          ],
        },
      });
      expect(env.undoable).toBe(true);
      expect(env.beforeState.actor_email).toBe("mia@ccpatio.com");
      expect(env.beforeState.actor_name).toBe("Mia");
      expect(env.afterState.actor_email).toBe("mia@ccpatio.com");
      expect(env.summary).toMatch(/Approved visuals/i);
    });

    it("visual / BOM undo plans never touch pricing", () => {
      const visualUndo = planVisualApprovalUndo({
        assetKind: "product",
        beforeListing: {
          model_3d_glb_url: null,
          model_3d_usdz_url: null,
          model_3d_poster_url: null,
          gallery_image_urls: [],
          cad_asset_lineage_id: null,
        },
      });
      expect(visualUndo.touchesPricing).toBe(false);
      expect(visualUndo.listingRestore).not.toHaveProperty("steel_msrp");
      expect(visualUndo.listingRestore).not.toHaveProperty("aluminum_msrp");

      const bomUndo = planBomApprovalUndo("pending");
      expect(bomUndo.touchesPricing).toBe(false);
      expect(bomUndo.bomStatus).toBe("pending");
    });
  });

  describe("additive schema + phase artifacts", () => {
    it("ships 0078 additive migration for cad_asset_revisions + lineage refs", () => {
      const sql = read("src/server/db/migrations/0078_cad_asset_lineage_staging.sql");
      expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "cad_asset_revisions"/);
      expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "cad_asset_lineage_id"/);
      expect(sql).not.toMatch(/\bDROP\b/i);
      expect(sql).not.toMatch(/drizzle-kit push/i);

      const schema = read("src/server/db/schema.ts");
      expect(schema).toMatch(/export const cad_asset_revisions/);
      expect(schema).toMatch(/cad_asset_lineage_id/);
    });

    it("wires portal audit CAD action types + undo restore", () => {
      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toMatch(/cad_upload_staged/);
      expect(audit).toMatch(/cad_visuals_approved/);
      expect(audit).toMatch(/cad_bom_approved/);
      expect(audit).toMatch(/restoreCadAssetLineage/);
      expect(audit).toMatch(/cad_asset_revisions/);
    });

    it("exposes CadIntakeStudio + dual approval actions in portal", () => {
      expect(existsSync(join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx"))).toBe(
        true,
      );
      const ui = read("src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx");
      expect(ui).toMatch(/Filename Helper/);
      expect(ui).toMatch(/Approve Visuals/);
      expect(ui).toMatch(/Approve Cut List \/ BOM/);

      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toMatch(/CadIntakeStudio/);

      const actions = read(
        "src/app/embed/admin/master-catalog/ecommerce/cad-intake-actions.ts",
      );
      expect(actions).toMatch(/stageCadAssetRevisionAction/);
      expect(actions).toMatch(/approveCadVisualsAction/);
      expect(actions).toMatch(/approveCadBomAction/);
      expect(actions).toMatch(/Hub pricing/i);
    });

    it("phase.lock targets this phase and forbids ledger mode flips in notes", () => {
      const lock = JSON.parse(read(".cursor/phase.lock"));
      expect(lock.phase_id).toBe("sketchup-filename-sku-minter-and-staged-intake");
      expect(lock.target_test).toMatch(
        /sketchup-filename-sku-minter-and-staged-intake\.test\.ts/,
      );
      expect(lock.notes).toMatch(/Hub SSOT/i);
      expect(read("BUILD_PLAN.md")).toMatch(/sketchup-filename-sku-minter-and-staged-intake/);
      expect(read("PROJECT_STATE.md")).toMatch(/sketchup-filename-sku-minter-and-staged-intake/);
      expect(read("src/server/ecommerce/two-tab-portal.ts")).toMatch(
        /SketchUp filename minting, CAD staging/,
      );
      expect(
        read("src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx"),
      ).toMatch(/3D &amp; CAD Intake/);
    });
  });
});
