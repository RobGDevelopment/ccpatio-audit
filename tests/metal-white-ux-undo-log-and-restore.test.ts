import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  diffBeforeAfter,
  keepBothPricesGuarantee,
  plainEnglishMiaTitle,
  resolvePortalActorLabel,
} from "@/server/ecommerce/portal-audit-log";
import {
  findFinSkuCollisions,
  isEphemeralOrLocalOrigin,
  resolveHubWebhookDeliveryUrl,
} from "@/server/ecommerce/woo-store-provisioner";
import { nonEmptyUrl } from "@/server/woocommerce/woo-catalog-sync";
import { PRODUCTION_WOO_WEBHOOK_URL } from "@/lib/primeview-handoff-auth";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("metal-white-ux-undo-log-and-restore", () => {
  describe("1 · schema + migration", () => {
    it("0065 migration creates portal_audit_log and before_snapshot", () => {
      const sql = read(
        "src/server/db/migrations/0065_portal_audit_log_and_resolution_undo.sql",
      );
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS "portal_audit_log"');
      expect(sql).toContain("before_state");
      expect(sql).toContain("after_state");
      expect(sql).toContain("undoable");
      expect(sql).toContain('ADD COLUMN IF NOT EXISTS "before_snapshot"');
    });

    it("drizzle schema exports portal_audit_log + before_snapshot", () => {
      const src = read("src/server/db/schema.ts");
      expect(src).toContain('export const portal_audit_log = pgTable');
      expect(src).toContain('before_snapshot: jsonb("before_snapshot")');
    });

    it("restore + apply ops scripts exist", () => {
      expect(
        existsSync(join(ROOT, "scripts/ops/apply-portal-audit-migration.ts")),
      ).toBe(true);
      expect(
        existsSync(join(ROOT, "scripts/ops/restore-accidental-mia-resolution.ts")),
      ).toBe(true);
      const restore = read("scripts/ops/restore-accidental-mia-resolution.ts");
      expect(restore).toContain("Restored accidentally clicked resolution card");
      expect(restore).toContain("prod-snapshot-2026-11-28T14-03-03-879Z.json");
      expect(restore).toContain("status != 'open'");
    });
  });

  describe("2 · portal audit engine", () => {
    it("resolvePortalActorLabel maps emails to Rob/Mia/Kian/Alejandra/Paula/System", () => {
      expect(resolvePortalActorLabel("mia@ccpatio.com")).toBe("Mia");
      expect(resolvePortalActorLabel("rob@ccpatio.com")).toBe("Rob");
      expect(resolvePortalActorLabel("kian@ccpatio.com")).toBe("Kian");
      expect(resolvePortalActorLabel("alejandra@ccpatio.com")).toBe("Alejandra");
      expect(resolvePortalActorLabel("paula@ccpatio.com", "Paula")).toBe("Paula");
      expect(resolvePortalActorLabel("ghl-embed@ccpatio.com")).toBe("System");
    });

    it("diffBeforeAfter only emits changed fields", () => {
      const rows = diffBeforeAfter(
        { aluminum_msrp: 100, title: "A" },
        { aluminum_msrp: 200, title: "A" },
      );
      expect(rows).toEqual([
        { field: "aluminum_msrp", before: "100", after: "200" },
      ]);
    });

    it("plainEnglishMiaTitle + keepBothPricesGuarantee are operator-safe", () => {
      const title = plainEnglishMiaTitle({
        conflictType: "price_mismatch",
        title: "Price mismatch: FIN-WFT-FLY-BST-18X18 siblings ($902 vs $935)",
        why: "raw",
        optionA: { sku: "FIN-WFT-FLY-BST-18X18", aluminum_msrp: 902 },
        optionB: { sku: "FIN-WFT-FLY-BST-24X24", aluminum_msrp: 935 },
        displayNameA: "Fly Bistro Table 18×18",
        dimsA: "18×18",
        dimsB: "24×24",
      });
      expect(title).toContain("Verify Sibling Size Pricing");
      expect(title).toContain("$902.00");
      expect(keepBothPricesGuarantee()).toMatch(/Never retire/i);
      expect(keepBothPricesGuarantee()).toMatch(/18×18/);
    });

    it("portal-audit-log.ts exports undo + write helpers", () => {
      const src = read("src/server/ecommerce/portal-audit-log.ts");
      expect(src).toContain("export async function writePortalAuditEntry");
      expect(src).toContain("export async function undoPortalAuditEntry");
      expect(src).toContain("export async function listPortalAuditEntries");
    });

    it("storefront addon undo restores image_url, pricing_mode, and 3D URLs", () => {
      const src = read("src/server/ecommerce/portal-audit-log.ts");
      expect(src).toContain("image_url");
      expect(src).toContain("pricing_mode");
      expect(src).toContain("model_3d_glb_url");
      expect(src).toContain("model_3d_usdz_url");
      expect(src).toContain("woo_discrepancy_resolved");
      const mig = read(
        "src/server/db/migrations/0076_storefront_addon_3d_urls.sql",
      );
      expect(mig).toContain('ADD COLUMN IF NOT EXISTS "model_3d_glb_url"');
      expect(mig).toContain('ADD COLUMN IF NOT EXISTS "model_3d_usdz_url"');
    });

    it("GET/POST /api/ecommerce/audit-log exists with auth", () => {
      const src = read("src/app/api/ecommerce/audit-log/route.ts");
      expect(src).toContain("export async function GET");
      expect(src).toContain("export async function POST");
      expect(src).toContain("getPimSession");
      expect(src).toContain("undoPortalAuditEntry");
    });
  });

  describe("3 · Mia confirm guardrail + Keep Both Prices", () => {
    it("MiaResolutionCards never resolves on first option click", () => {
      const src = read(
        "src/app/embed/admin/master-catalog/ecommerce/MiaResolutionCards.tsx",
      );
      expect(src).toContain("selectedChoice");
      expect(src).toContain("mia-confirm-modal");
      expect(src).toContain("mia-confirm-save");
      expect(src).toContain("Keep Both Prices (Valid Size Pricing — Dismiss Alert)");
      expect(src).toContain("mia-choose-c-");
      expect(src).toContain("mia-view-open");
      expect(src).toContain("mia-view-resolved");
      // Option click must set selection, not call resolve immediately in onClick of A/B
      expect(src).toMatch(/setSelectedChoice/);
      expect(src).toMatch(/Review &amp; Confirm Selection|Review & Confirm Selection/);
    });

    it("resolveMiaConflict accepts choice c without sku_aliases", () => {
      const src = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(src).toContain('choice: "a" | "b" | "c"');
      expect(src).toContain('input.choice !== "c"');
      expect(src).toContain("before_snapshot");
      expect(src).toContain("listResolvedMiaResolutions");
      expect(src).toContain("reopenMiaResolution");
      expect(src).toContain("mia_resolution_applied");
      expect(src).toContain("product_approval_changed");
      expect(src).toContain("product_saved");
    });
  });

  describe("4 · top-first navigation + single-row toolbar", () => {
    it("portal has Needs Review tab and Activity Log button at top", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("portalSubTabsForWorkspace");
      expect(portal).toContain("portal-activity-log-btn");
      expect(portal).toContain("portal-products-toolbar");
      expect(portal).toContain('"needs_review"');
      expect(portal).toContain("ActivityUndoDrawer");
      // Mia cards live only under Needs Review — never above Intake studio
      expect(portal).toMatch(/tab === "needs_review"[\s\S]*MiaResolutionCards/);
      const helpers = read("src/server/ecommerce/two-tab-portal.ts");
      expect(helpers).toContain('testId: "portal-tab-needs-review"');
      const intakePanel = portal.match(
        /workspace === "studio3d" && tab === "intake" \? \([\s\S]*?\) : null/,
      );
      if (intakePanel) {
        expect(intakePanel[0]).not.toContain("<MiaResolutionCards");
      }
    });

    it("IntakeMediaStudio sub-tabs at top; defaults away from empty pending", () => {
      const studio = read(
        "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
      );
      expect(studio).toMatch(/Pending Swatch Crops|all_pending/);
      expect(studio).toMatch(/Certified Swatches|recent_certified|photoshoot/);
      expect(studio).toContain("intake-studio-bar");
    });
  });

  describe("5 · minimalist metal-white theme", () => {
    it("GHL portal root is metal-white (no slate-950 wall)", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).not.toContain("bg-slate-950");
      expect(portal).not.toContain("bg-[#0b0f17]");
      expect(portal).toMatch(/bg-slate-100|bg-slate-50/);
      expect(portal).toContain("bg-slate-900"); // charcoal CTAs OK
    });

    it("Partner handoff is metal-white", () => {
      const client = read(
        "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
      );
      expect(client).not.toContain("bg-slate-950");
      expect(client).toContain("bg-slate-100");
      expect(client).toContain("text-slate-900");
    });

    it("ActivityUndoDrawer exists with undo confirm", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
      );
      expect(drawer).toContain("activity-undo-drawer");
      expect(drawer).toContain("activity-undo-btn");
      expect(drawer).toContain("Confirm Undo");
    });
  });

  describe("6 · Woo cutover watchouts + 3D preserve", () => {
    it("webhook resolver ignores ephemeral hosts", () => {
      expect(isEphemeralOrLocalOrigin("https://foo.vercel.app")).toBe(true);
      expect(isEphemeralOrLocalOrigin("http://localhost:3000")).toBe(true);
      const url = resolveHubWebhookDeliveryUrl({
        VERCEL_URL: "something.vercel.app",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      } as never);
      expect(url).toBe(PRODUCTION_WOO_WEBHOOK_URL);
    });

    it("FIN collision helper flags standalone simple child SKUs", () => {
      const hits = findFinSkuCollisions(
        [
          {
            id: 1,
            type: "simple",
            status: "publish",
            sku: "FIN-DEMO-CHILD",
            parent_id: 0,
            name: "Demo",
            meta_data: [{ key: "_ccpatio_glb_url", value: "https://cdn.example/a.glb" }],
          },
        ],
        new Set(["FIN-DEMO-CHILD"]),
      );
      expect(hits.length).toBeGreaterThan(0);
    });

    it("nonEmptyUrl omits blank 3D urls", () => {
      expect(nonEmptyUrl("")).toBeNull();
      expect(nonEmptyUrl("   ")).toBeNull();
      expect(nonEmptyUrl("https://cdn.example/a.glb")).toBe("https://cdn.example/a.glb");
    });

    it("woo-catalog-sync and harvest route preserve/harvest 3D", () => {
      const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
      expect(sync).toMatch(/nonEmptyUrl|_ccpatio_glb_url/);
      expect(existsSync(join(ROOT, "src/app/api/ecommerce/woo-harvest-3d/route.ts"))).toBe(
        true,
      );
    });
  });
});
