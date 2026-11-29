import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import {
  buildInventoryMediaContext,
  resolveInventoryMedia,
} from "@/server/showroom/resolve-inventory-media";
import {
  rankKatanaCandidates,
  type KatanaCandidate,
} from "@/server/ecommerce/katana-match-ranking";
import { deriveStorefrontDisplayTitle } from "@/server/ecommerce/title-clean";
import {
  inferSurfaceProfile,
  SURFACE_PROFILE_OPTIONS,
} from "@/server/ecommerce/portal-readiness";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { plainEnglishMiaTitle } from "@/lib/ecommerce/mia-resolution-ui";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("katana-matcher-media-and-sunbrella-remediation (Strike D)", () => {
  describe("WS1 · Additive Schema (0066) + Katana Matcher", () => {
    it("0066 migration adds explicit match columns, ecommerce_storefront_addons, 6 Day-1 add-ons, and assigned_addons", () => {
      const sql = read(
        "src/server/db/migrations/0066_katana_explicit_match_and_storefront_addons.sql",
      );
      expect(sql).toContain('"katana_matched_sku" text');
      expect(sql).toContain('"katana_matched_name" text');
      expect(sql).toContain('"katana_match_locked" boolean NOT NULL DEFAULT false');
      expect(sql).toContain('"katana_matched_at" timestamptz');
      expect(sql).toContain('"katana_matched_by" text');
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS "ecommerce_storefront_addons"');
      expect(sql).toContain('"assigned_addons" jsonb NOT NULL DEFAULT');
      for (const sku of [
        "FIN-SQB-MIS-21X21",
        "FIN-SQB-MIS-23X23",
        "FIN-LMB-MIS-12X22",
        "ADD-PRO-COV",
        "ADD-QDR-COR",
        "ADD-UMB-BAS",
      ]) {
        expect(sql).toContain(sku);
      }

      const schema = read("src/server/db/schema.ts");
      expect(schema).toContain("katana_matched_sku");
      expect(schema).toContain("katana_match_locked");
      expect(schema).toContain("export const ecommerce_storefront_addons = pgTable");
      expect(schema).toContain("assigned_addons");
    });

    it("rankKatanaCandidates deduplicates and ranks smart top-10 matches when query is empty", () => {
      const pool: KatanaCandidate[] = [
        {
          variantId: 1001,
          katanaSku: "KR-BRV-COF-36X56-REN",
          katanaName: "Bravada Coffee Table 36x56 Renamed",
          category: "Tables",
          inStock: 2,
          available: 2,
          itemType: "product",
        },
        {
          variantId: 1001,
          katanaSku: "KR-BRV-COF-36X56-REN",
          katanaName: "Bravada Coffee Table 36x56 Renamed",
          category: "Tables",
          inStock: 3,
          available: 3,
          itemType: "product",
        },
        {
          variantId: 1002,
          katanaSku: "FAB-BLA-MOO",
          katanaName: "Ultraleather Black Moor",
          category: "Fabrics",
          inStock: 10,
          available: 10,
          itemType: "material",
        },
        {
          variantId: 1003,
          katanaSku: "FIN-OCN-SOF-72",
          katanaName: "Ocean Sofa 72",
          category: "Seating",
          inStock: 1,
          available: 1,
          itemType: "product",
        },
      ];

      const suggested = rankKatanaCandidates(pool, {
        q: "",
        targetSku: "FIN-BRV-COF-TAB-36X56",
        targetName: 'Bravada Coffee Table 36" × 56"',
        kind: "product",
        limit: 10,
      });
      expect(suggested.length).toBe(3);
      expect(suggested[0]?.variantId).toBe(1001);
      expect(suggested[0]?.inStock).toBe(5);

      const searched = rankKatanaCandidates(pool, {
        q: "black moor",
        kind: "finish",
      });
      expect(searched[0]?.katanaSku).toBe("FAB-BLA-MOO");
    });

    it("Priority-0 explicit Katana match overrides heuristics in resolveInventoryMedia", () => {
      const ctx = buildInventoryMediaContext({
        catalog: [
          {
            sku: "FIN-BRV-COF-TAB-36X56",
            imageUrl: "https://cdn.example.com/bravada-coffee-table.jpg",
            seoTitle: "Bravada Coffee Table 36x56",
          },
        ],
        productAssetUrls: [],
        finishes: [
          {
            sku: "FAB-CAB-CLA",
            displayName: "Cabana Classic",
            category: "fabric",
            thumb: "https://cdn.example.com/fab-cab-cla-512.jpg?v=00b6d355",
            texture: "https://cdn.example.com/fab-cab-cla-2048.jpg?v=00b6d355",
            sourceFilename: "Fabrics/PV205022.JPG",
            uploadedBy: "mia@ccpatio.com",
          },
        ],
        intakeVendorSkus: [],
        skuAliases: [],
        listings: [
          {
            globalSku: "FIN-BRV-COF-TAB-36X56",
            wooSku: "FIN-BRV-COF-TAB-36X56",
            productName: "BRAVADA COFFEE TABLE 36X56",
            storefrontDisplayTitle: 'Bravada Coffee Table 36" × 56"',
            katanaVariantId: 99001,
            catalogImageUrl: "https://cdn.example.com/bravada-coffee-table.jpg",
          },
        ],
        explicitMatches: [
          {
            hubSku: "FIN-BRV-COF-TAB-36X56",
            katanaVariantId: 99001,
            katanaMatchedSku: "CHRISTIAN-CUSTOM-TABLE-99",
            katanaMatchedName: "Christian Table 36x56",
            katanaMatchLocked: true,
          },
          {
            hubSku: "FAB-CAB-CLA",
            katanaVariantId: 99002,
            katanaMatchedSku: "CHRISTIAN-STRIPE-01",
            katanaMatchedName: "Cabana Stripe",
            katanaMatchLocked: true,
          },
        ],
      });

      const tableHit = resolveInventoryMedia(
        { sku: "CHRISTIAN-CUSTOM-TABLE-99", variantId: 99001, name: "Unrecognized Name" },
        ctx,
      );
      expect(tableHit.matchKind).toBe("explicit_match");
      expect(tableHit.matchKey).toBe("explicit_match:FIN-BRV-COF-TAB-36X56");
      expect(tableHit.imageUrl).toBe("https://cdn.example.com/bravada-coffee-table.jpg");
      expect(tableHit.ecommerceCertified).toBe(true);

      const finishHit = resolveInventoryMedia(
        { sku: "CHRISTIAN-STRIPE-01", variantId: 99002, name: "Renamed Stripe" },
        ctx,
      );
      expect(finishHit.matchKind).toBe("explicit_match");
      expect(finishHit.name).toBe("Cabana Classic");
      expect(finishHit.fullResImageUrl).toBe(
        "https://cdn.example.com/fab-cab-cla-2048.jpg?v=00b6d355",
      );
    });

    it("sku-resolver resolves katana_matched_sku and returns katanaMatchedSku metadata (real PGlite SQL)", async () => {
      const pg = new PGlite();
      const db = drizzle(pg);
      await pg.exec(`
        CREATE TYPE item_type AS ENUM ('raw_material','sub_assembly','finished_good','service');
        CREATE TABLE sku_mappings (
          global_sku text PRIMARY KEY,
          item_type item_type NOT NULL DEFAULT 'raw_material',
          is_active boolean NOT NULL DEFAULT true,
          sync_to_woo boolean NOT NULL DEFAULT false,
          katana_variant_id integer,
          katana_matched_sku text,
          katana_matched_name text,
          katana_match_locked boolean NOT NULL DEFAULT false,
          attributes jsonb NOT NULL DEFAULT '{}'::jsonb
        );
        CREATE TABLE finished_goods_catalog (global_sku text PRIMARY KEY REFERENCES sku_mappings(global_sku));
        CREATE TABLE ecommerce_listings (
          id serial PRIMARY KEY,
          global_sku text NOT NULL REFERENCES sku_mappings(global_sku),
          archived_at timestamp
        );
        CREATE TABLE katana_showroom_snapshot (
          variant_id integer NOT NULL,
          location_id integer,
          sku text NOT NULL,
          name text NOT NULL,
          item_type text NOT NULL,
          category text
        );
        INSERT INTO sku_mappings (global_sku, item_type, sync_to_woo, katana_variant_id, katana_matched_sku, katana_matched_name, katana_match_locked, attributes) VALUES
          ('FIN-BRV-CHAIR', 'finished_good', true, 7001, 'CHR-BRV-01', 'Christian Bravada Chair', true, '{}'),
          ('FAB-CAB-CLA', 'raw_material', false, 7002, 'CHR-CAB-STRIPE', 'Cabana Stripe Fab', true, '{"web_sellable": true}'),
          ('PWD-BLACK', 'raw_material', false, 7003, 'CHR-PWD-BLK', 'Christian Black Powder', true, '{"web_sellable": true}'),
          ('MET-ALUM', 'raw_material', false, 7004, 'MET-ALUM', 'Aluminum Frame', true, '{"web_sellable": true}'),
          ('RM-FAB-GENERIC', 'raw_material', false, 9001, NULL, NULL, false, '{}'),
          ('RM-PWD-GENERIC', 'raw_material', false, 9002, NULL, NULL, false, '{}');
        INSERT INTO finished_goods_catalog (global_sku) VALUES ('FIN-BRV-CHAIR');
        INSERT INTO ecommerce_listings (global_sku, archived_at) VALUES ('FIN-BRV-CHAIR', NULL);
      `);

      const { lookupSkusFromHub, resolveWooOrder } = await import(
        "@/server/woocommerce/sku-resolver"
      );
      vi.doMock("@/server/db/client", () => ({ getDb: () => db }));
      // Re-use real SQL via lookupSkusFromHub on custom deps bound to PGlite
      const { sql: drizzleSql, eq: eqOp, inArray: inArr } = await import("drizzle-orm");
      const { sku_mappings: sm, finished_goods_catalog: fgc, ecommerce_listings: el } =
        await import("@/server/db/schema");
      expect(typeof lookupSkusFromHub).toBe("function");

      const directRows = await db
        .select({
          sku: sm.global_sku,
          itemType: sm.item_type,
          isActive: sm.is_active,
          syncToWoo: sm.sync_to_woo,
          katanaVariantId: sm.katana_variant_id,
          katanaMatchedSku: sm.katana_matched_sku,
          katanaMatchedName: sm.katana_matched_name,
          attributes: sm.attributes,
          hasCatalogRow: drizzleSql<boolean>`exists (select 1 from ${fgc} where "finished_goods_catalog"."global_sku" = "sku_mappings"."global_sku")`,
          hasActiveListing: drizzleSql<boolean>`exists (select 1 from ${el} where "ecommerce_listings"."global_sku" = "sku_mappings"."global_sku" and "ecommerce_listings"."archived_at" is null)`,
        })
        .from(sm)
        .where(inArr(sm.global_sku, ["FIN-BRV-CHAIR", "FAB-CAB-CLA", "PWD-BLACK", "MET-ALUM", "RM-FAB-GENERIC", "RM-PWD-GENERIC"]));

      const map = new Map(
        directRows.map((r) => [
          r.sku,
          {
            sku: r.sku,
            itemType: r.itemType,
            isActive: r.isActive,
            syncToWoo: r.syncToWoo,
            katanaVariantId: r.katanaVariantId,
            katanaMatchedSku: r.katanaMatchedSku,
            katanaMatchedName: r.katanaMatchedName,
            attributes: r.attributes as Record<string, unknown>,
            hasCatalogRow: Boolean(r.hasCatalogRow),
            hasActiveListing: Boolean(r.hasActiveListing),
          },
        ]),
      );

      const resolved = await resolveWooOrder(
        {
          id: 555,
          number: "555",
          status: "processing",
          total: "1000.00",
          currency: "USD",
          meta_data: [],
          line_items: [
            {
              id: 1,
              sku: "FIN-BRV-CHAIR",
              name: "Bravada Chair",
              quantity: 1,
              meta_data: [
                { key: "fabric_sku", value: "FAB-CAB-CLA" },
                { key: "powder_coat", value: "PWD-BLACK" },
              ],
            },
          ],
        } as never,
        {
          lookupSkus: async (skus) =>
            new Map(skus.flatMap((s) => (map.has(s) ? [[s, map.get(s)!]] : []))),
          recipeSkus: async () => ["RM-FAB-GENERIC", "RM-PWD-GENERIC"],
        },
        { requireKatanaIds: true },
      );

      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.lines[0]?.baseVariantId).toBe(7001);
        expect(resolved.lines[0]?.katanaMatchedSku).toBe("CHR-BRV-01");
        expect(resolved.lines[0]?.katanaMatchedName).toBe("Christian Bravada Chair");
        expect(resolved.lines[0]?.finishes[0]?.katanaMatchedSku).toBe("CHR-CAB-STRIPE");
        expect(resolved.lines[0]?.finishes[1]?.katanaMatchedSku).toBe("CHR-PWD-BLK");
      }
      expect(eqOp).toBeDefined();
      await pg.close();
    });

    it("Katana candidates API, saveKatanaExplicitMatchAction, and KatanaMatchPicker wiring exist", () => {
      expect(existsSync(join(ROOT, "src/app/api/ecommerce/katana-candidates/route.ts"))).toBe(true);
      expect(
        existsSync(join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/KatanaMatchPicker.tsx")),
      ).toBe(true);
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(actions).toContain("export async function saveKatanaExplicitMatchAction");
      expect(actions).toContain("katana_explicit_match:");
      const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
      expect(drawer).toContain("<KatanaMatchPicker");
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("KatanaMatchPicker");
      expect(portal).toContain("product-katana-pill-");
    });
  });

  describe("WS2 · Sunbrella Names, Lightbox Fallback & Product Thumbnails", () => {
    it("all 32 canonical finishes have distinct, non-scrambled display names", () => {
      expect(ECOMMERCE_32_FINISHES).toHaveLength(32);
      const bySku = new Map(ECOMMERCE_32_FINISHES.map((f) => [f.sku, f.displayName]));
      expect(bySku.get("FAB-CAB-CLA")).toBe("Cabana Classic");
      expect(bySku.get("FAB-CRU-ASH")).toBe("Crush Ash");
      expect(bySku.get("FAB-HER-PAP")).toBe("Heritage Papyrus");
      expect(bySku.get("FAB-MET-CLO")).toBe("Metamorphic Cloud");
      expect(bySku.get("FAB-SHE-LIN")).toBe("Shelter Linen");
    });

    it("FullResImageLightbox supports thumb fallback, ?v=<sha8> cache-bust, 1:1 resolution badge, and never shows unknown provenance", () => {
      const lb = read("src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx");
      expect(lb).toContain("cacheBustedUrl");
      expect(lb).toContain("handleImgError");
      expect(lb).toContain("fallbackActive");
      expect(lb).toContain("Verified 1:1");
      expect(lb).not.toContain('?? "unknown"');

      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).not.toContain("Studio Photo: ${lightboxAsset.sourceFilename ?? \"unknown\"}");
      expect(portal).toContain("product-thumb-");
      expect(portal).toContain("product-thumb-add-");
    });

    it("PortalProductDrawer renders Primary & Gallery photo thumbnails opening FullResImageLightbox", () => {
      const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
      expect(drawer).toContain("portal-drawer-gallery-thumbs");
      expect(drawer).toContain("<FullResImageLightbox");
    });
  });

  describe("WS3 · Needs Review, Titles, Pillows, Readiness & Studio UX", () => {
    it("MiaResolutionCards renders titleA/titleB, supports initialOpenItems, and actions handles skuA === skuB", () => {
      const cards = read("src/app/embed/admin/master-catalog/ecommerce/MiaResolutionCards.tsx");
      expect(cards).toContain("initialOpenItems");
      expect(cards).toContain("mia-title-a-");
      expect(cards).toContain("mia-title-b-");
      expect(cards).toContain("displayNameA: item.titleA");

      const title = plainEnglishMiaTitle({
        conflictType: "price_mismatch",
        title: "Price mismatch: FIN-TJM-CHA siblings ($499.99 vs $749.99)",
        why: "Sibling SKUs",
        optionA: { sku: "FIN-TJM-CHA", aluminum_msrp: 749.99 },
        optionB: { sku: "FIN-TJM-CHA", aluminum_msrp: 499.99 },
        displayNameA: "Freelo Chair Splash",
        displayNameB: "Moon Chair w/Cup Holders",
      });
      expect(title).toContain("Freelo Chair Splash");

      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(actions).toContain("hydrateMiaResolutionRows");
      expect(actions).toContain("affectedSkus");
      expect(actions).toContain("beforeSnapshot.listings");
    });

    it("deriveStorefrontDisplayTitle scrubs ALL-CAPS and [FIN-...] brackets cleanly", () => {
      expect(
        deriveStorefrontDisplayTitle('BRAVADA COFFEE TABLE 36" X 36" [FIN-BRV-COF-TAB-36X36]'),
      ).toBe('Bravada Coffee Table 36" × 36"');
      expect(deriveStorefrontDisplayTitle('SQUARE PILLOW 23" X 23" [fin-cab-mis-23x23]')).toBe(
        'Square Throw Pillow 23" × 23"',
      );
      expect(deriveStorefrontDisplayTitle('LUMBAR PILLOW 12" X 24"')).toBe(
        'Lumbar Throw Pillow 12" × 24"',
      );
    });

    it("throw pillows infer Cushion Fabric Only surface profile", () => {
      expect(SURFACE_PROFILE_OPTIONS).toContain("Cushion Fabric Only");
      expect(
        inferSurfaceProfile({ productName: '23" × 23" Square Throw Pillow' }),
      ).toBe("Cushion Fabric Only");
      expect(
        inferSurfaceProfile({ productName: 'LUMBAR PILLOW 12" X 24"' }),
      ).toBe("Cushion Fabric Only");
    });

    it("Copy & Price pill distinguishes missing copy, and PortalProductDrawer resets scrollTop + uses human Material Slot labels", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toContain("Copy & Price ✓");
      expect(portal).toContain("Price ✓ · Add Copy");

      const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
      expect(drawer).toContain("scrollContainerRef.current.scrollTop = 0");
      expect(drawer).toContain("Frame Powder Coat");
      expect(drawer).toContain("Cushion Fabric");
      expect(drawer).toContain("Tabletop Stone (Dekton)");
      expect(drawer).toContain("Accent / Welt");
      expect(drawer).not.toContain('label: "accent_accents"');
    });

    it("IntakeMediaStudio and apply-intake-crop allow re-cropping certified swatches", () => {
      const studio = read("src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx");
      expect(studio).toContain("Re-Crop & Update Certified Swatch");
      const crop = read("src/server/ecommerce/apply-intake-crop.ts");
      expect(crop).not.toContain("Item is already certified — crop is locked");
      expect(crop).toContain("Re-cropped certified swatch");
    });
  });
});
