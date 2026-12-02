/**
 * Strike M1 — WP Pull & Sync v1.6.0 + safe hydrate + Woo harvest matcher.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  hubShippingPhpHasV151PullSyncArmor,
  hubShippingPhpHasV152VariationFirstArmor,
  hubShippingPhpHasV153NeverParentVariationsArmor,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { normalizeWooBaseUrl } from "@/server/woocommerce/woo-credentials-store";
import {
  canAutoFillWooMatch,
  isGenericProductName,
  pickBestWooMatch,
  scoreWooCandidate,
} from "@/server/ecommerce/woo-sku-matcher";
import {
  coalesceText,
} from "@/server/ecommerce/phase2-hydration";
import { isParentShellSku } from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("strike-m1-wp-sync-fix-and-safe-data-hydration", () => {
  describe("WS1 · WP plugin v1.6.0 Pull & Sync armor", () => {
    it("ships Version 1.6.0 in PHP + README", () => {
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.6.0");
      expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.6.0");
      expect(CCPATIO_HUB_SHIPPING_README).toContain("v1.6.0");
    });

    it("emergency fallback is $395.00 + Phoenix Will Call only (showrooms retired)", () => {
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("add_emergency_checkout_rates");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'default' => '395.00'");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
        "get_option( 'emergency_fallback_cost', '395.00' )",
      );
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
        "Estimated LTL Freight — Enter ZIP for Live Rate",
      );
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Hub unreachable");
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("396.00");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_willcall_factory_phoenix");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
        "Will Call — Factory Phoenix, Arizona (85043)",
      );
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Showroom Pickup — Scottsdale, AZ");
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Showroom Pickup — Solana Beach, CA");
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("ccpatio_pickup_scottsdale");
      expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("ccpatio_pickup_solana");
      expect(CCPATIO_HUB_SHIPPING_README).toContain("$395.00");
      expect(CCPATIO_HUB_SHIPPING_README).toContain(
        "Estimated LTL Freight — Enter ZIP for Live Rate",
      );
    });

    it("hubShippingPhpHasV153NeverParentVariationsArmor covers -PARENT skip + orphan cleanup", () => {
      expect(hubShippingPhpHasV153NeverParentVariationsArmor()).toBe(true);
      expect(hubShippingPhpHasV152VariationFirstArmor()).toBe(true);
      expect(hubShippingPhpHasV151PullSyncArmor()).toBe(true);
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ob_start()");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_resolve_product_id_by_sku");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_resolve_product_id_by_sku_candidates");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_catalog_sku_lookup_candidates");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("sku_match_log");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_adopt_variable_parent_for_children");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_find_variation_owned_by_variable");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_find_variable_parent_by_title");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_cleanup_duplicate_simple_products");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_cleanup_orphan_parent_variations");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("orphan_parent_variations_cleaned");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("preg_match( '/-PARENT$/i'");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("__dup_simple_");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("product_variation");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("dup_simple_cleaned");
      // Variation-first resolution must run before any WC_Product_Simple instantiation path.
      const variationFirstIdx = CCPATIO_HUB_SHIPPING_PHP.indexOf(
        "ccpatio_hub_find_variation_owned_by_variable",
      );
      const simpleIdx = CCPATIO_HUB_SHIPPING_PHP.indexOf("new WC_Product_Simple()");
      expect(variationFirstIdx).toBeGreaterThan(0);
      expect(simpleIdx).toBeGreaterThan(variationFirstIdx);
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("__trashed_");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("set_gallery_image_ids");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("parseAjaxJson");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Retry Batch");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Synced families");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'finishes'");
      expect(CCPATIO_HUB_SHIPPING_PHP).toContain("item_warnings");
    });

    it("pull-feed excludes -PARENT / synthetic grouping shells from variations[]", () => {
      expect(isParentShellSku("FIN-BRV-OTT-22X42-PARENT")).toBe(true);
      expect(isParentShellSku("fin-brv-ott-22x42-parent")).toBe(true);
      expect(isParentShellSku("FIN-BRV-OTT-22X42")).toBe(false);
      expect(isParentShellSku("FIN-BRV-OTT-22X42-LS")).toBe(false);
      expect(isParentShellSku(null)).toBe(false);
      const feedSrc = read("src/server/ecommerce/woo-pull-feed.ts");
      expect(feedSrc).toContain("isParentShellSku");
      expect(feedSrc).toContain("purchasableChildren");
      expect(feedSrc).toMatch(/!isParentShellSku\(ch\.globalSku\)/);
    });

    it("portal Sync tab labels plugin zip v1.6.0", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("v1.6.0");
      expect(portal).toContain("WooHarvestDiffModal");
      expect(portal).toContain("open-woo-harvest-diff-modal");
    });
  });

  describe("WS1 · Woo REST URL normalization", () => {
    it("strips wp-json / wp-admin / wc/v3 paths to clean origin", () => {
      expect(normalizeWooBaseUrl("https://ccpatiodev.primeview.com/wp-json/wc/v3/")).toBe(
        "https://ccpatiodev.primeview.com",
      );
      expect(
        normalizeWooBaseUrl("https://www.ccpatio.com/wp-admin/admin.php?page=wc-settings"),
      ).toBe("https://www.ccpatio.com");
      expect(normalizeWooBaseUrl("  ccpatio.com/wp-json/  ")).toBe("https://ccpatio.com");
      expect(normalizeWooBaseUrl("https://shop.example.com/store")).toBe(
        "https://shop.example.com/store",
      );
    });
  });

  describe("WS2 · Mia-work protection + batch undo contracts", () => {
    it("0068 migration adds portal_audit_log.batch_id", () => {
      const sql = read("src/server/db/migrations/0068_portal_audit_batch_id.sql");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS batch_id uuid");
      expect(sql).toContain("portal_audit_log_batch_id_idx");
      expect(sql).not.toMatch(/^\s*DROP\b/im);
      expect(sql).not.toMatch(/^\s*TRUNCATE\b/im);
    });

    it("schema + portal-audit-log expose batch_id and undoPortalAuditBatch", () => {
      const schema = read("src/server/db/schema.ts");
      expect(schema).toContain('batch_id: uuid("batch_id")');
      expect(schema).toContain("portal_audit_log_batch_id_idx");
      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toContain("undoPortalAuditBatch");
      expect(audit).toContain("createPortalAuditBatchId");
      expect(audit).toContain("batchId");
    });

    it("hydrate script enforces fill-blank-only + hard-locked Mia fields", () => {
      const src = read("scripts/ops/hydrate-all-existing-catalog-and-supplier-data.ts");
      expect(src).toContain("pre_strike_m1_mia_snapshot.json");
      expect(src).toContain("mia_phase1_approved");
      expect(src).toContain("HARD_LOCKED_LISTING_FIELDS");
      expect(src).toContain("Zero-Mia-Overwrite Verification");
      expect(src).toContain("process.exitCode");
      expect(src).toContain("setTimeout(() => process.exit(code), 150)");
      // Forbidden: synchronous exit immediately after closeDb/fetch (Windows UV_HANDLE_CLOSING).
      expect(src).not.toMatch(/await closeDb\(\);\s*process\.exit\(/);
    });

    it("coalesceText never overwrites non-empty Mia copy", () => {
      expect(coalesceText("Mia luxury copy", "Woo better copy")).toBe("Mia luxury copy");
      expect(coalesceText("", "Woo fill")).toBe("Woo fill");
      expect(coalesceText(null, "Woo fill")).toBe("Woo fill");
      expect(coalesceText("  ", "Woo fill")).toBe("Woo fill");
    });
  });

  describe("WS2/WS3 · matcher confidence tiers", () => {
    it("exact FIN-* SKU is tier 1 confidence 1", () => {
      const r = scoreWooCandidate(
        { globalSku: "FIN-WFT-FLY-BST-18X18", productName: "Fly Barstool" },
        { sku: "FIN-WFT-FLY-BST-18X18", name: "Fly Barstool" },
      );
      expect(r.tier).toBe(1);
      expect(r.confidence).toBe(1);
      expect(canAutoFillWooMatch(r)).toBe(true);
    });

    it("blocks generic Fly Table false-positive without collection+dims", () => {
      expect(isGenericProductName("Fly Table")).toBe(true);
      const r = pickBestWooMatch(
        {
          globalSku: "FIN-OCN-DIN-TAB-72X42",
          productName: "Ocean Dining Table 72x42",
          collectionLabel: "Ocean",
          lengthIn: 72,
          depthIn: 42,
        },
        [{ sku: "", name: "Fly Table", collection: "Waterfall" }],
      );
      expect(canAutoFillWooMatch(r)).toBe(false);
      expect(r.reason === "generic_name_blocked" || r.confidence < 0.92).toBe(true);
    });

    it("scored collection+dims >= 0.92 can auto-fill", () => {
      const r = scoreWooCandidate(
        {
          globalSku: "FIN-BRV-OTT-34X34",
          productName: "Bravada Ottoman 34x34",
          collectionLabel: "Bravada",
          lengthIn: 34,
          depthIn: 34,
          pieceType: "ottoman",
        },
        {
          sku: "",
          name: "Bravada Ottoman 34x34",
          collection: "Bravada",
          lengthIn: 34,
          depthIn: 34,
          pieceType: "ottoman",
        },
      );
      expect(r.tier).toBe(5);
      expect(r.confidence).toBeGreaterThanOrEqual(0.92);
      expect(canAutoFillWooMatch(r)).toBe(true);
    });
  });

  describe("WS3 · harvest catalog + diff modal", () => {
    it("woo-harvest-catalog + modal + route exist with fillEmptyOnly lock", () => {
      expect(existsSync(join(ROOT, "src/server/ecommerce/woo-harvest-catalog.ts"))).toBe(true);
      expect(
        existsSync(
          join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx"),
        ),
      ).toBe(true);
      const catalog = read("src/server/ecommerce/woo-harvest-catalog.ts");
      expect(catalog).toContain('fillEmptyOnly: true');
      expect(catalog).toContain("createPortalAuditBatchId");
      expect(catalog).toContain("loadPortalEditedFieldLocks");
      const modal = read(
        "src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx",
      );
      expect(modal).toContain("Fill Empty Only");
      expect(modal).toContain("undoPortalHarvestBatchAction");
      expect(modal).toContain("fillEmptyOnly = true");
      const route = read("src/app/api/ecommerce/woo-harvest-3d/route.ts");
      expect(route).toContain("runWooHarvestCatalog");
      expect(route).toContain("fieldGroups");
    });
  });
});
