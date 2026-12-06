import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectPollutedSwatchFrame,
  detectSwatchEdgeBorderOrSliver,
} from "../scripts/ops/lib/swatch-pollution-detect";
import { formatLightboxProvenance } from "@/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox";
import {
  buildInventoryMediaContext,
  resolveInventoryMedia,
} from "@/server/showroom/resolve-inventory-media";
import { filterProjectedSalesCards, type SalesStockCard } from "@/server/showroom/sales-projection";
import { sanitizeShowroomSyncWarning } from "@/server/stock/hub-sync-freshness";
import { SNAPSHOT_UPSERT_CHUNK_SIZE } from "@/server/stock/showroom-snapshot";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function makeSolidRgb(w: number, h: number, r: number, g: number, b: number): Buffer {
  const buf = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf;
}

describe("Strike F — WS1: Instant E-Commerce Portal Boot", () => {
  it("MasterCatalogPage does NOT call getExecutiveStackHealthAction during SSR and uses readOnly + embedToken + timeout", () => {
    const page = read("src/app/embed/admin/master-catalog/page.tsx");
    expect(page).not.toContain("getExecutiveStackHealthAction");
    expect(page).toContain("listFinishAssetsForPortal(auth.embedToken, { readOnly: true })");
    expect(page).toContain("listFinishIntakeAction({ embedToken: auth.embedToken, readOnly: true })");
    expect(page).toContain("listOpenMiaResolutions(auth.embedToken)");
    expect(page).toContain("listStorefrontAddonsAction(auth.embedToken)");
    expect(page).toContain("Promise.race");
  });

  it("MasterCatalogClient threads embedToken, avoids initial spinner block on SSR auth, detaches Woo badge, and exposes Retry", () => {
    const client = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");
    expect(client).toContain("useEmbedSession");
    expect(client).toContain("useState(!initialCanAccess)");
    expect(client).toContain("getEcommercePortalAccess(embedToken)");
    expect(client).toContain("getSystemHealthAction(embedToken)");
    expect(client).toContain("getEcommerceRoster(embedToken)");
    expect(client).toContain("getInitialEcommerceBundleAction(phase2Filter, embedToken)");
    expect(client).toContain("getPhase2PortalRows(phase2Filter, embedToken)");
    expect(client).toContain("getWooConnectionBadge({ fast: true })");
    expect(client).toContain("onRetryListings");

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("data-testid=\"portal-listings-retry\"");

    const strip = read(
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
    );
    expect(strip).toContain("useEmbedSession");
    expect(strip).toMatch(/getExecutiveStackHealthAction\(\s*embedToken/);
  });

  it("DB pool defaults to max=8, finish-intake supports readOnly, and testWooConnection supports fast=true (4s /products?per_page=1)", () => {
    const dbClient = read("src/server/db/client.ts");
    expect(dbClient).toMatch(/max:\s*Number\(process\.env\.POSTGRES_POOL_MAX\)\s*\|\|\s*8/);

    const intake = read("src/server/ecommerce/finish-intake.ts");
    expect(intake).toContain("readOnly?: boolean");
    expect(intake).toContain("if (!opts?.readOnly)");

    const woo = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(woo).toContain("fast?: boolean");
    expect(woo).toContain("const timeoutMs = fast ? 4_000 : 15_000");
    expect(woo).toContain('probe("/products?per_page=1")');

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("testWooConnection({ fast: true })");
    expect(actions).toContain("resolvePortalSession(embedToken)");
  });
});

describe("Strike F — WS2: Clean Swatch Pixels & Lightbox Provenance", () => {
  it("detectSwatchEdgeBorderOrSliver catches dark-fabric inset crop rings and right-edge white studio slivers while passing clean swatches", () => {
    const W = 256;
    // 1. Clean dark fabric (Canvas Black style)
    const cleanBlack = makeSolidRgb(W, W, 38, 40, 42);
    expect(detectSwatchEdgeBorderOrSliver(cleanBlack, W, W).flagged).toBe(false);
    expect(detectPollutedSwatchFrame(cleanBlack, W, W).polluted).toBe(false);

    // 2. Dark fabric with baked inset glow ring at ~4.5% inset (L~42 outer -> L~70 ring -> L~40 core)
    const ringBlack = makeSolidRgb(W, W, 40, 40, 42);
    const k0 = Math.round(W * 0.035);
    const k1 = Math.round(W * 0.06);
    for (let y = 0; y < W; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const d = Math.min(x, y, W - 1 - x, W - 1 - y);
        if (d >= k0 && d <= k1) {
          const idx = (y * W + x) * 3;
          ringBlack[idx] = 72;
          ringBlack[idx + 1] = 74;
          ringBlack[idx + 2] = 78;
        }
      }
    }
    const ringHit = detectSwatchEdgeBorderOrSliver(ringBlack, W, W);
    expect(ringHit.flagged).toBe(true);
    expect(ringHit.reason).toContain("inset_glow_ring");

    // 3. Striped Cabana Classic with right-edge white studio paper sliver (x >= W - 4)
    const cabanaSliver = makeSolidRgb(W, W, 28, 28, 30);
    for (let y = 0; y < W; y += 1) {
      for (let x = 0; x < W; x += 1) {
        // White stripe band in middle
        if (x >= Math.floor(W * 0.25) && x < Math.floor(W * 0.5)) {
          const idx = (y * W + x) * 3;
          cabanaSliver[idx] = 235;
          cabanaSliver[idx + 1] = 235;
          cabanaSliver[idx + 2] = 232;
        }
        // Studio background white sliver on right edge
        if (x >= W - 4) {
          const idx = (y * W + x) * 3;
          cabanaSliver[idx] = 248;
          cabanaSliver[idx + 1] = 248;
          cabanaSliver[idx + 2] = 248;
        }
      }
    }
    const sliverHit = detectSwatchEdgeBorderOrSliver(cabanaSliver, W, W);
    expect(sliverHit.flagged).toBe(true);
    expect(sliverHit.edgeSliverSide).toBe("right");
  });

  it("formatLightboxProvenance never leaks raw 'Showroom: studio_photo' or snake_case", () => {
    expect(formatLightboxProvenance("Showroom: studio_photo", "FAB-CAN-BLA")).toBe(
      "Studio Photo · Certified 2048px",
    );
    expect(formatLightboxProvenance("studio_photo", "FAB-CAN-WHI")).toBe(
      "Studio Photo · Certified 2048px",
    );
    expect(formatLightboxProvenance("synthetic_fallback", "FAB-BEA-ULT")).toBe(
      "Synthetic Reference",
    );
    expect(formatLightboxProvenance("Studio Photo · Fabrics/PV205061.JPG")).toBe(
      "Studio Photo · Fabrics/PV205061.JPG",
    );

    const card = read("src/app/showroom/stock/InventoryCard.tsx");
    expect(card).toContain("Studio Photo · Certified 2048px");
    expect(card).toContain("Showroom Inventory Photo");
  });
});

describe("Strike F — WS3: Strict Showroom E-Commerce Website Filter", () => {
  it("resolveInventoryMedia marks legacy showroom fabrics and unapproved listings as ecommerceCertified=false while certifying 32 finishes, Mia-approved products, and active addons", () => {
    const ctx = buildInventoryMediaContext({
      catalog: [
        { sku: "FIN-UNAPPROVED-1", imageUrl: "https://cdn/unapproved.jpg", seoTitle: null },
        { sku: "FIN-APPROVED-1", imageUrl: "https://cdn/approved.jpg", seoTitle: null },
      ],
      productAssetUrls: [],
      finishes: [
        {
          sku: "FAB-CAN-WHI",
          displayName: "Canvas White",
          category: "fabric",
          thumb: "https://cdn/FAB-CAN-WHI-512.jpg",
          texture: "https://cdn/FAB-CAN-WHI-2048.jpg",
          sourceFilename: "Fabrics/PV205061.JPG",
          uploadedBy: "ghl-embed@ccpatio.com",
        },
        {
          sku: "FAB-ACT-STO",
          displayName: "Action Stone",
          category: "fabric",
          thumb: "https://cdn/fabrics/fab-act-sto.jpg",
          texture: "https://cdn/fabrics/fab-act-sto.jpg",
          sourceFilename: null,
          uploadedBy: null,
        },
        {
          sku: "FAB-ADA-IND",
          displayName: "Adaptation Indigo",
          category: "fabric",
          thumb: "https://cdn/fabrics/fab-ada-ind.jpg",
          texture: "https://cdn/fabrics/fab-ada-ind.jpg",
          sourceFilename: null,
          uploadedBy: null,
        },
        {
          sku: "FAB-DUP-SAN",
          displayName: "Dupione Sand",
          category: "fabric",
          thumb: "https://cdn/fabrics/fab-dup-san.jpg",
          texture: "https://cdn/fabrics/fab-dup-san.jpg",
          sourceFilename: null,
          uploadedBy: null,
        },
      ],
      intakeVendorSkus: [],
      skuAliases: [],
      activeAddonSkus: ["ADD-PRO-COV"],
      listings: [
        {
          globalSku: "FIN-UNAPPROVED-1",
          wooSku: "FIN-UNAPPROVED-1",
          productName: "Unapproved Sofa",
          storefrontDisplayTitle: "Unapproved Sofa",
          katanaVariantId: 201,
          catalogImageUrl: "https://cdn/unapproved.jpg",
          miaApproved: false,
        },
        {
          globalSku: "FIN-APPROVED-1",
          wooSku: "FIN-APPROVED-1",
          productName: "Approved Sofa",
          storefrontDisplayTitle: "Approved Sofa",
          katanaVariantId: 202,
          catalogImageUrl: "https://cdn/approved.jpg",
          miaApproved: true,
        },
      ],
    });

    // Legacy 480x480 fabrics keep thumbnail for general showroom browsing, but NEVER certify
    const actSto = resolveInventoryMedia({ sku: "FAB-ACT-STO", name: "Action Stone" }, ctx);
    expect(actSto.imageUrl).toBe("https://cdn/fabrics/fab-act-sto.jpg");
    expect(actSto.ecommerceCertified).toBe(false);

    const adaInd = resolveInventoryMedia({ sku: "FAB-ADA-IND", name: "Adaptation Indigo" }, ctx);
    expect(adaInd.ecommerceCertified).toBe(false);

    const dupSan = resolveInventoryMedia({ sku: "FAB-DUP-SAN", name: "Dupione Sand" }, ctx);
    expect(dupSan.ecommerceCertified).toBe(false);

    const esti = resolveInventoryMedia({ sku: "FAB-EST-CRE", name: "Esti Cream" }, ctx);
    expect(esti.ecommerceCertified).toBe(false);

    // 32 canonical finishes certify
    const canWhi = resolveInventoryMedia({ sku: "FAB-CAN-WHI", name: "Canvas White" }, ctx);
    expect(canWhi.ecommerceCertified).toBe(true);

    // Unapproved listing stays false; Mia-approved listing and active addon certify
    const unapp = resolveInventoryMedia({ sku: "FIN-UNAPPROVED-1", variantId: 201 }, ctx);
    expect(unapp.ecommerceCertified).toBe(false);

    const app = resolveInventoryMedia({ sku: "FIN-APPROVED-1", variantId: 202 }, ctx);
    expect(app.ecommerceCertified).toBe(true);

    const addon = resolveInventoryMedia({ sku: "ADD-PRO-COV", name: "Protective Cover" }, ctx);
    expect(addon.ecommerceCertified).toBe(true);
  });

  it("filterProjectedSalesCards and SalesStockView enforce strict ecommerceCertified filtering across tabs", () => {
    const sampleCards: SalesStockCard[] = [
      {
        variantId: 1,
        sku: "FAB-CAN-WHI",
        name: "Canvas White",
        variantLabel: null,
        inStock: 10,
        committed: 0,
        expected: 0,
        available: 10,
        uom: "yards",
        imageUrl: "https://cdn/can-whi.jpg",
        locationName: "Factory",
        itemType: "Material / Fabric / Powder",
        category: "Cushion - Fabric",
        warehouses: [],
        heldQty: 0,
        holdBadges: [],
        salesTab: "fabrics",
        forceVisibleDueToHold: false,
        ecommerceCertified: true,
      },
      {
        variantId: 2,
        sku: "FAB-ACT-STO",
        name: "Action Stone",
        variantLabel: null,
        inStock: 15,
        committed: 0,
        expected: 0,
        available: 15,
        uom: "yards",
        imageUrl: null,
        locationName: "Factory",
        itemType: "Material / Fabric / Powder",
        category: "Cushion - Fabric",
        warehouses: [],
        heldQty: 0,
        holdBadges: [],
        salesTab: "fabrics",
        forceVisibleDueToHold: false,
        ecommerceCertified: false,
      },
    ];

    const allFabrics = filterProjectedSalesCards(sampleCards, {
      tab: "fabrics",
      inStockOnly: true,
      ecommerceWebsiteOnly: false,
    });
    expect(allFabrics.map((c) => c.sku)).toEqual(["FAB-CAN-WHI", "FAB-ACT-STO"]);

    const ecomOnly = filterProjectedSalesCards(sampleCards, {
      tab: "fabrics",
      inStockOnly: true,
      ecommerceWebsiteOnly: true,
    });
    expect(ecomOnly.map((c) => c.sku)).toEqual(["FAB-CAN-WHI"]);

    const viewSrc = read("src/app/showroom/stock/SalesStockView.tsx");
    expect(viewSrc).toContain("ecommerceWebsiteOnly ? cards.filter((c) => c.ecommerceCertified === true) : cards");
    expect(viewSrc).toContain("tabCounts[key]");
  });
});

describe("Strike F — WS4: Fast Bulk Katana Upsert, Calm Sync Polling & Showroom Skeleton", () => {
  it("showroom-snapshot.ts batches typed Drizzle upserts in 250-row chunks targeting (variant_id, location_id)", () => {
    expect(SNAPSHOT_UPSERT_CHUNK_SIZE).toBe(250);
    const snapSrc = read("src/server/stock/showroom-snapshot.ts");
    expect(snapSrc).toContain(".insert(katana_showroom_snapshot)");
    expect(snapSrc).toContain(".onConflictDoUpdate");
    expect(snapSrc).toContain("location_id: row.locationId ?? 0");
    expect(snapSrc).toContain("SNAPSHOT_UPSERT_CHUNK_SIZE = 250");
  });

  it("sanitizeShowroomSyncWarning suppresses raw timeout banners while preserving real warehouse alerts", () => {
    expect(sanitizeShowroomSyncWarning("Katana inventory sync timed out after 50000ms")).toBeNull();
    expect(sanitizeShowroomSyncWarning("Request timed out after 30000ms")).toBeNull();
    expect(sanitizeShowroomSyncWarning("Warehouse B is offline")).toBe("Warehouse B is offline");
  });

  it("SalesStockView uses calm background polling and /embed/showroom/loading.tsx exists with Metal-White skeleton", () => {
    const viewSrc = read("src/app/showroom/stock/SalesStockView.tsx");
    expect(viewSrc).toContain("Syncing live Katana stock in background");
    expect(viewSrc).toContain("data-testid=\"katana-background-sync-pill\"");
    expect(viewSrc).toContain("6_000");
    expect(viewSrc).toContain("90_000");

    const loadingSrc = read("src/app/embed/showroom/loading.tsx");
    expect(loadingSrc).toContain("showroom-loading-skeleton");
    expect(loadingSrc).toContain("bg-slate-100");
  });
});
