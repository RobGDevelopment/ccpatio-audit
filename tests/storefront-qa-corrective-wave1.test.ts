import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyTopAddonMigrationAssignments,
  LARGE_LUMBAR_ADDON_SKU,
  mergeAddonCatalogWithTopMigration,
  topAddonMigrationCatalogViews,
  topAddonMigrationSeedRows,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  buildCcpatioHubShippingPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";
import {
  setStorefrontLayoutPolicyOverrideForTest,
} from "@/server/ecommerce/storefront-layout-policy";
import {
  buildPartnerStorefrontLayoutHandoff,
} from "@/server/ecommerce/primeview-handoff-ssot";
import {
  isPartnerSession,
  isTrustedLivePushSession,
} from "@/server/ecommerce/partner-portal-access";
import { isPartnerRestrictedInternalPath } from "@/lib/internal-route-guard";
import { resolveShippingQuoteSecret } from "@/server/shipping/woo-checkout-quote";
import {
  storefrontFinishDisplayName,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

const ROOT = process.cwd();

function source(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

afterEach(() => {
  setStorefrontLayoutPolicyOverrideForTest(null);
});

describe("Wave 1 storefront QA corrective", () => {
  it("allowlisted operator emails elevate; unknown partner_ecommerce stays partner (PR #17A)", () => {
    expect(
      isPartnerSession({
        email: "rjg.cal@gmail.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(false);
    // Partner claim on a partner-domain email never elevates (handoff check-in).
    expect(
      isPartnerSession({
        email: "yardi@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    // John stays partner-scoped (PR #18 ringfence) and, like every self-asserted
    // @primeview.com handoff check-in, is staging-only for live pushes.
    expect(
      isPartnerSession({
        email: "johns@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      isTrustedLivePushSession({
        email: "johns@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(false);
    expect(
      isPartnerSession({
        email: "vendor@example.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      isPartnerSession({
        email: "yardi@primeview.com",
        ghl_role: null,
      }),
    ).toBe(false);
  });

  it("marks partner-restricted internal paths without overmatching catalog routes", () => {
    for (const pathname of [
      "/embed/orders",
      "/embed/orders/123",
      "/embed/order-desk",
      "/embed/dispatch/live",
      "/embed/factory-bom",
      "/showroom/inventory",
      "/api/ecommerce/audit-log",
      "/api/embed/orders/fulfillment",
    ]) {
      expect(isPartnerRestrictedInternalPath(pathname), pathname).toBe(true);
    }
    expect(isPartnerRestrictedInternalPath("/embed/admin/master-catalog")).toBe(false);
    expect(isPartnerRestrictedInternalPath("/api/shipping/quote")).toBe(false);
  });

  it("requires the dedicated quote secret and never falls back to webhook auth", () => {
    expect(
      resolveShippingQuoteSecret({
        WOOCOMMERCE_WEBHOOK_SECRET: "must-not-be-used",
      }),
    ).toBe("");
    expect(
      resolveShippingQuoteSecret({
        WOO_SHIPPING_QUOTE_SECRET: " quote-only ",
        WOOCOMMERCE_WEBHOOK_SECRET: "webhook",
      }),
    ).toBe("quote-only");
    // Server-derived HMAC is allowed when WOO_SHIPPING_QUOTE_SECRET is unset,
    // but WOOCOMMERCE_WEBHOOK_SECRET must never be the baked/shared secret.
    const derived = resolveShippingQuoteSecret({
      HUB_INTERNAL_API_SECRET: "hub-internal-only",
      WOOCOMMERCE_WEBHOOK_SECRET: "webhook-must-not-be-used",
    });
    expect(derived).toBeTruthy();
    expect(derived).not.toBe("webhook-must-not-be-used");
    expect(derived).not.toBe("hub-internal-only");
  });

  it("mounts MasterCatalogClient on the partner page and quarantines the orphan client", () => {
    const page = source("src/app/partner/primeview-handoff/page.tsx");
    const portal = source(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const orphan = source(
      "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
    );
    expect(page).toContain("MasterCatalogClient");
    expect(page).toContain('getPhase1PortalRows("phase1_flat"');
    expect(page).not.toContain("getInitialEcommerceBundleAction");
    expect(page).not.toContain("import PartnerHandoffClient");
    expect(portal).toContain(
      "@/app/partner/primeview-handoff/PartnerStorefrontLayoutHandoffPanel",
    );
    expect(portal).not.toContain(
      "@/app/partner/primeview-handoff/PartnerHandoffClient",
    );
    expect(orphan).toContain("@deprecated QUARANTINED ORPHAN");
    expect(orphan).toContain('data-testid="partner-handoff-client-quarantined"');
  });

  it("persists the selected layout in product data and the site setting", () => {
    const php = buildCcpatioHubShippingPhp({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "test-secret",
      pullToken: "test-token",
    });
    expect(php).toContain(
      "$product->update_meta_data( '_ccpatio_storefront_layout', $layout );",
    );
    expect(php).toContain(
      "update_option( 'ccpatio_storefront_layout', $layout, false );",
    );
    expect(php).toContain(
      "in_array( $layout, array( 'stacked', 'guided', 'showroom' ), true )",
    );
  });

  it("adds only a valid storefront layout to surgical Woo product data", () => {
    const build = (storefrontLayout: "stacked" | "guided" | "showroom" | null) =>
      buildSurgicalWooPayload(
        {
          sku: "FIN-TEST-CHA-34X34",
          name: "Test Chair",
          status: "publish",
          storefrontLayout,
          variations: [
            {
              sku: "FIN-TEST-CHA-34X34",
              regularPrice: 2000,
              weightLb: 50,
              lengthIn: 34,
              widthIn: 34,
              heightIn: 32,
            },
          ],
        },
        { weightUnit: "lb", dimensionUnit: "in" },
      );

    const guidedMeta = build("guided").product.meta_data as Array<{
      key: string;
      value: string;
    }>;
    expect(guidedMeta).toContainEqual({
      key: "_ccpatio_storefront_layout",
      value: "guided",
    });
    const missingMeta = build(null).product.meta_data as Array<{ key: string }>;
    expect(missingMeta.some((row) => row.key === "_ccpatio_storefront_layout")).toBe(
      false,
    );
    const invalidMeta = build(
      "invalid" as "stacked" | "guided" | "showroom",
    ).product.meta_data as Array<{ key: string }>;
    expect(invalidMeta.some((row) => row.key === "_ccpatio_storefront_layout")).toBe(
      false,
    );
  });

  it("uses SKU-accurate pillow labels and the large-lumbar Katana override", () => {
    const bySku = new Map(
      topAddonMigrationCatalogViews().map((row) => [row.addonSku, row]),
    );
    expect(bySku.get("FIN-SQB-MIS-23X23")?.displayName).toBe(
      '23" × 23" Square Throw Pillow',
    );
    expect(bySku.get("FIN-SQB-MIS-17X17")?.displayName).toBe(
      '17" × 17" Square Throw Pillow',
    );
    expect(bySku.get("FIN-LMB-MIS-12X22")?.displayName).toBe(
      '12" × 22" Lumbar Throw Pillow',
    );
    expect(bySku.get(LARGE_LUMBAR_ADDON_SKU)).toMatchObject({
      displayName: '12" × 24" Pillow (Large Lumbar)',
      katanaMatchedSku: "FIN-CAB-MIS-12X24",
    });
  });

  it("keeps database rows authoritative and falls back to family defaults only when empty", () => {
    const inactive: StorefrontAddonView = {
      addonSku: "FIN-ESY-CHS",
      displayName: "Operator-disabled Casters",
      description: "Do not show",
      priceDelta: 210,
      pricingMode: "flat",
      applicableArchetypes: ["lounger"],
      katanaVariantId: null,
      katanaMatchedSku: null,
      katanaMatchedName: null,
      imageUrl: null,
      isActive: false,
      sortOrder: 20,
      updatedAt: "2026-12-04T00:00:00.000Z",
    };
    const merged = mergeAddonCatalogWithTopMigration([inactive]);
    expect(merged.find((row) => row.addonSku === inactive.addonSku)).toEqual(inactive);

    const existing = [{ addonSku: "FIN-ESY-CHS", enabled: false }];
    expect(
      applyTopAddonMigrationAssignments(existing, "bravada double chaise lounge"),
    ).toEqual([
      { addonSku: "FIN-ESY-CHS", enabled: false, priceOverride: null },
    ]);
    expect(
      applyTopAddonMigrationAssignments(null, "bravada double chaise lounge").length,
    ).toBeGreaterThan(1);
    // Empty stored Array is operator-owned: never re-seeded from the matrix.
    expect(
      applyTopAddonMigrationAssignments([], "bravada double chaise lounge"),
    ).toEqual([]);
  });

  it("provides idempotent seed definitions and an operator-gated insert action", () => {
    const rows = topAddonMigrationSeedRows();
    expect(rows.map((row) => row.addon_sku)).toEqual(
      expect.arrayContaining([
        "FIN-ESY-MIS-ARMS",
        "FIN-ESY-CHS",
        "FIN-OCN-TAB-34X12",
        "FIN-ESY-MIS-UMBHOLDER",
        LARGE_LUMBAR_ADDON_SKU,
      ]),
    );
    const actions = source("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("seedMissingTopStorefrontAddonsAction");
    expect(actions).toContain(".onConflictDoNothing({");
    expect(actions).toContain("syncAddonToSkuMappings(db, addon, session.email)");
  });

  it("loads inactive add-on rows so they suppress synthetic replacements", () => {
    const pullFeed = source("src/server/ecommerce/woo-pull-feed.ts");
    const queryStart = pullFeed.indexOf(".from(ecommerce_storefront_addons)");
    expect(queryStart).toBeGreaterThanOrEqual(0);
    const queryEnd = pullFeed.indexOf(".orderBy(", queryStart);
    const addonQuery = pullFeed.slice(queryStart, queryEnd);
    expect(addonQuery).not.toContain("is_active");
  });

  it("hands Yardi and John the saved field names and accepted layout choices", async () => {
    setStorefrontLayoutPolicyOverrideForTest({
      layoutId: "showroom",
      updatedAt: "2026-12-04T17:00:00.000Z",
      updatedByEmail: "mia@ccpatio.com",
    });
    const handoff = await buildPartnerStorefrontLayoutHandoff();
    expect(handoff.productMetaKey).toBe("_ccpatio_storefront_layout");
    expect(handoff.siteOptionKey).toBe("ccpatio_storefront_layout");
    expect(handoff.allowedValues).toEqual(["stacked", "guided", "showroom"]);
    expect(handoff.notesForPrimeView.join(" ")).toMatch(/Yardi and John/i);
  });

  it("uses the certified 32 roster as storefront finish-label SSOT", () => {
    expect(storefrontFinishDisplayName("DKT-EDORA", "Nilium")).toBe("Entzo");
    expect(storefrontFinishDisplayName("DKT-NILIUM", "Edora")).toBe("Nilium");
    expect(storefrontFinishDisplayName("PWD-WHITE", "Wild Rice")).toBe("White");
    expect(storefrontFinishDisplayName("PWD-CUSTOM", "Custom Powder")).toBe(
      "Custom Powder",
    );

    const actions = source("src/app/embed/admin/master-catalog/actions.ts");
    const pullFeed = source("src/server/ecommerce/woo-pull-feed.ts");
    const handoff = source("src/server/ecommerce/primeview-handoff-ssot.ts");
    const portal = source(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const drawer = source(
      "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    );

    expect(actions).toContain("storefrontFinishDisplayName(r.sku, r.display_name)");
    expect(actions).toContain("repairStorefrontFinishSsotAction");
    expect(actions).toContain("requireInternalCatalogOperator(embedToken)");
    expect(actions).toContain('["DKT-EDORA", "Entzo"]');
    expect(actions).toContain('["DKT-NILIUM", "Nilium"]');
    expect(actions).toContain("/^FAB-/i");
    expect(actions).toContain("/^[0-9A-F]{8}$/i");
    expect(actions).toContain("katana_variant_id: null");
    expect(actions).toContain("Operator must pick the true White variant");
    expect(actions).toContain("beforeState:");
    expect(actions).toContain("afterState:");
    expect(pullFeed).toContain("displayName: def.displayName");
    expect(pullFeed).toContain("display_name: def.displayName");
    expect(handoff).toContain("displayName: def.displayName");
    expect(handoff).toContain("display_name: def?.displayName ?? f.displayName");
    expect(portal).toContain("Certified roster label — read-only");
    expect(drawer).toContain("Certified roster label and SKU are read-only.");
  });

  it("computes the live-write safety banner on the server and threads its label", () => {
    const masterPage = source("src/app/embed/admin/master-catalog/page.tsx");
    const partnerPage = source("src/app/partner/primeview-handoff/page.tsx");
    const masterClient = source(
      "src/app/embed/admin/master-catalog/MasterCatalogClient.tsx",
    );
    const portal = source(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );

    expect(masterPage).toContain("stagingPushGuardrailMessage()");
    expect(partnerPage).toContain("stagingPushGuardrailMessage()");
    expect(masterPage).toContain("stagingGuardrail={stagingGuardrail}");
    expect(partnerPage).toContain("stagingGuardrail={stagingGuardrail}");
    expect(masterClient).toContain("stagingGuardrail={stagingGuardrail}");
    expect(portal).toContain("{stagingGuardrail.label}");
    expect(portal).not.toContain("stagingPushGuardrailMessage");
  });

  it("keeps layout preview controls trustworthy for surface profile and partner reads", () => {
    const policy = source("src/server/ecommerce/storefront-layout-policy.ts");
    const preview = source(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    const portal = source(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );

    expect(policy).toContain('sku: "FIN-BRV-DYB-72X72"');
    expect(policy).not.toContain('sku: "FIN-BRV-DAY-72X78"');
    expect(policy).not.toContain('surfaceProfile: "Frame Only"');
    expect(preview).toContain("layout-preview-guided-step3-empty");
    expect(preview).toContain("surfaceProfileSupportsUpholstery");
    expect(preview).toContain("upholsteryHeading");
    expect(preview).toMatch(/!readOnly && canSetLayout/);
    expect(portal).toContain("canSetLayout={!isPartnerLinkSession}");
    expect(portal).toContain("readOnly={isPartnerLinkSession}");
  });
});
