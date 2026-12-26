import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canEditCatalogMerchandising,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS,
  isMiaApproverEmail,
  isTrustedLivePushOperatorEmail,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { isLiveCatalogPushAllowed } from "@/server/ecommerce/live-push-trust";
import {
  evaluateParentWooPublishGate,
  isCadPlaceholderHeroUrl,
  sanitizeOutboundWooGalleryUrls,
} from "@/server/ecommerce/woo-parent-publish-gate-pure";
import {
  formatConsumerVariationLabel,
  resolvePhase1CommerceShape,
} from "@/server/ecommerce/woo-variation-label-pure";
import {
  ARMS_VERBATIM_DESCRIPTION,
  CASTERS_VERBATIM_DESCRIPTION,
  DEKTON_SIDEARM_VERBATIM_DESCRIPTION,
  enforceIronwoodRequiresArms,
  FLY_TABLE_PRICE_USD,
  FLY_TABLE_VERBATIM_DESCRIPTION,
  IRONWOOD_ARMS_ACCENTS_VERBATIM_DESCRIPTION,
  ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS,
} from "@/server/ecommerce/storefront-addons";
import {
  isCantileverUmbrellaSku,
  resolveUmbrellaCantileverFinishManifest,
  UMBRELLA_CANTILEVER_CANOPY_COLORS,
  UMBRELLA_CANTILEVER_FRAME_COLORS,
  UMBRELLA_CANTILEVER_HELPER_COPY,
} from "@/server/ecommerce/umbrella-cantilever-finish-pure";
import {
  coastalFrameNoteMetaValue,
  coastalFrameNoteTextMeta,
  COASTAL_ALUMINUM_FRAME_NOTE,
} from "@/server/ecommerce/website-families";
import {
  HUB_SHIPPING_PLUGIN_PACKAGE_LABEL,
  HUB_SHIPPING_PLUGIN_VERSION,
} from "@/server/shipping/woo-shipping-plugin-zip";

describe("PR #18 — fail-closed Woo publish gate", () => {
  const base = {
    globalSku: "FIN-BRV-SOF-72X34",
    archivedAt: null,
    launchPhase: "phase_1" as const,
    miaApprovalStatus: "approved" as const,
    netLengthIn: 72,
    netWidthIn: 34,
    netDepthIn: 34,
    netHeightIn: 31,
    retailPrice: 4200,
    heroImageUrl: "https://www.ccpatio.com/wp-content/uploads/2026/05/sofa.jpg",
    variationLabel: '72" × 34" × 31"',
  };

  it("HARD BLOCKS when no active phase_1 rows (later-only family)", () => {
    const gate = evaluateParentWooPublishGate([
      { ...base, launchPhase: "later", miaApprovalStatus: "approved" },
    ]);
    expect(gate.canPublish).toBe(false);
    expect(gate.blockReasons.some((r) => /Not in Phase 1/i.test(r))).toBe(true);
  });

  it("HARD BLOCKS pending and needs_changes Mia status", () => {
    for (const status of ["pending", "needs_changes"] as const) {
      const gate = evaluateParentWooPublishGate([
        { ...base, miaApprovalStatus: status },
      ]);
      expect(gate.canPublish).toBe(false);
      expect(
        gate.blockReasons.some((r) =>
          r.includes(`Requires Mia Approval — current status: ${status}`),
        ),
      ).toBe(true);
    }
  });

  it("HARD BLOCKS raw CAD FIN-*.png hero placeholders", () => {
    const url =
      "https://nnvx.supabase.co/storage/v1/object/public/product-images/FIN-BRV-SOF-72X34.png";
    expect(isCadPlaceholderHeroUrl(url)).toBe(true);
    const gate = evaluateParentWooPublishGate([
      { ...base, heroImageUrl: url },
    ]);
    expect(gate.canPublish).toBe(false);
    expect(gate.blockReasons.some((r) => /CAD placeholder/i.test(r))).toBe(true);
  });

  it("strips later child variations from pushable phase1Rows (mixed family)", () => {
    const gate = evaluateParentWooPublishGate([
      { ...base, globalSku: "FIN-BRV-COF-TAB-28X42", variationLabel: '28" × 42" × 17"' },
      {
        ...base,
        globalSku: "FIN-BRV-COF-TAB-42X72",
        launchPhase: "later",
        variationLabel: '42" × 72" × 17"',
      },
      {
        ...base,
        globalSku: "FIN-BRV-COF-TAB-56X72",
        launchPhase: "later",
        variationLabel: '56" × 72" × 17"',
      },
    ]);
    expect(gate.phase1Rows.map((r) => r.globalSku)).toEqual([
      "FIN-BRV-COF-TAB-28X42",
    ]);
    expect(gate.strippedLaterSkus).toEqual([
      "FIN-BRV-COF-TAB-42X72",
      "FIN-BRV-COF-TAB-56X72",
    ]);
    expect(gate.canPublish).toBe(true);
  });

  it("allows approved + phase_1 + clean preflight", () => {
    const gate = evaluateParentWooPublishGate([base]);
    expect(gate.canPublish).toBe(true);
    expect(gate.blockReasons).toEqual([]);
  });

  it("never wipes live Woo gallery with empty / CAD-only arrays", () => {
    expect(sanitizeOutboundWooGalleryUrls([])).toBeNull();
    expect(
      sanitizeOutboundWooGalleryUrls([
        "https://cdn.example/FIN-BRV-SOF-72X34.png",
      ]),
    ).toBeNull();
    expect(
      sanitizeOutboundWooGalleryUrls([
        "https://www.ccpatio.com/wp-content/uploads/sofa-lifestyle.jpg",
        "https://cdn.example/FIN-BRV-SOF-72X34.png",
      ]),
    ).toEqual([
      "https://www.ccpatio.com/wp-content/uploads/sofa-lifestyle.jpg",
    ]);
  });
});

describe("PR #18 — Mia RBAC (mia in, @optimizex.com out)", () => {
  it("includes mia@ccpatio.com on SuperAdmin + Trusted Live Push + Mia Approver", () => {
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).toContain("mia@ccpatio.com");
    expect(isTrustedLivePushOperatorEmail("mia@ccpatio.com")).toBe(true);
    expect(isMiaApproverEmail("mia@ccpatio.com")).toBe(true);
    // Live (Production) pushes: Mia's own verified login is on the live-push list; a
    // partner_ecommerce claim carrying her address stays Staging-only.
    const mia = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.find((e) => e.startsWith("mia@"))!;
    expect(isLiveCatalogPushAllowed({ email: mia, ghl_role: null })).toBe(true);
    expect(isLiveCatalogPushAllowed({ email: mia, ghl_role: "partner_ecommerce" })).toBe(false);
    expect(
      isPartnerSession({
        email: "mia@ccpatio.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(false);
    expect(
      canEditCatalogMerchandising({
        email: "mia@ccpatio.com",
        role: "partner_ecommerce",
        partnerSession: isPartnerSession({
          email: "mia@ccpatio.com",
          ghl_role: "partner_ecommerce",
        }),
      }),
    ).toBe(true);
  });

  it("preserves PrimeView / Gmail aliases and removes unused @optimizex.com", () => {
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).toContain("yardi@primeview.com");
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).toContain("yardifox@gmail.com");
    expect(ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS).toContain("johns@primeview.com");
    expect(ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS).toContain("john@ccpatio.com");
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS as readonly string[]).not.toContain(
      "yardi@optimizex.com",
    );
    expect(ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS as readonly string[]).not.toContain(
      "john@optimizex.com",
    );
    expect(isTrustedLivePushOperatorEmail("yardi@optimizex.com")).toBe(false);
    expect(isTrustedLivePushOperatorEmail("john@optimizex.com")).toBe(false);
    // The trusted roster no longer opens Production: Rob, Mia and every Yardi alias push
    // live; John's aliases stay Staging-only.
    for (const email of ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS) {
      const expected =
        (ECOMMERCE_PORTAL_SUPERADMIN_EMAILS as readonly string[]).includes(email) || email.startsWith("yardi");
      expect(isLiveCatalogPushAllowed({ email }), "trusted roster entry").toBe(expected);
    }
    expect(ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.filter((email) => isLiveCatalogPushAllowed({ email }))).toHaveLength(5);
  });
});

describe("PR #18 — variation label disambiguation", () => {
  it("emits full L × W × H with LS/RS and Counter/Bar prefixes", () => {
    expect(
      formatConsumerVariationLabel({
        globalSku: "FIN-BRV-COR-SOF-84X34-LS",
        orientationMode: "LS",
        lengthIn: 84,
        widthIn: 34,
        heightIn: 31,
      }),
    ).toBe('Left-Side Facing — 84" × 34" × 31"');
    expect(
      formatConsumerVariationLabel({
        globalSku: "FIN-BRV-COR-SOF-84X34-RS",
        orientationMode: "RS",
        lengthIn: 84,
        widthIn: 34,
        heightIn: 31,
      }),
    ).toBe('Right-Side Facing — 84" × 34" × 31"');
    expect(
      formatConsumerVariationLabel({
        globalSku: "FIN-TAY-CNT-STO-18X18",
        heightTier: "Counter",
        lengthIn: 18,
        widthIn: 18,
        heightIn: 24,
      }),
    ).toBe('Counter Height — 18" × 18" × 24"');
    expect(
      formatConsumerVariationLabel({
        globalSku: "FIN-TAY-BAR-STO-18X18",
        heightTier: "Bar",
        lengthIn: 18,
        widthIn: 18,
        heightIn: 30,
      }),
    ).toBe('Bar Height — 18" × 18" × 30"');
  });

  it("single phase_1 → simple; multi → prune Select Size", () => {
    expect(resolvePhase1CommerceShape(1)).toEqual({
      productType: "simple",
      emitSelectConfiguration: false,
      pruneSelectSize: true,
    });
    expect(resolvePhase1CommerceShape(2).pruneSelectSize).toBe(true);
    expect(resolvePhase1CommerceShape(2).emitSelectConfiguration).toBe(true);
  });
});

describe("PR #18 — add-on copy, Fly Table $500, chaise Ironwood contingency", () => {
  it("Fly Table is $500 with verbatim description", () => {
    expect(FLY_TABLE_PRICE_USD).toBe(500);
    expect(FLY_TABLE_VERBATIM_DESCRIPTION).toBe(
      "Add a removable side table with metal hooks and custom Dekton surface",
    );
    expect(DEKTON_SIDEARM_VERBATIM_DESCRIPTION).toBe(
      "Convert one of your metal arms to a custom side table with Dekton insert",
    );
  });

  it("assigns Fly Table across Bravada sofa / loveseat / corner / armless", () => {
    for (const key of [
      "bravada loveseat",
      "bravada sofa",
      "bravada armless sofa",
      "bravada corner sofa",
    ] as const) {
      const rows = ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS[key] ?? [];
      expect(
        rows.some((r) => r.addonSku === "FIN-OCN-TAB-34X12" && r.priceOverride === 500),
      ).toBe(true);
    }
  });

  it("chaise flat $200 Arms/Casters/Ironwood + Headrest + Ironwood requires Arms", () => {
    expect(ARMS_VERBATIM_DESCRIPTION).toBe("Add metal arms");
    expect(CASTERS_VERBATIM_DESCRIPTION).toBe(
      "Add wheels to the back of the frame",
    );
    expect(IRONWOOD_ARMS_ACCENTS_VERBATIM_DESCRIPTION).toMatch(/oiled 1-2 times/i);

    const chaise = ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS["bravada single chaise lounge"]!;
    expect(chaise.some((r) => r.addonSku === "FIN-ESY-MIS-ARMS")).toBe(true);
    expect(chaise.some((r) => r.addonSku === "FIN-ESY-CHS")).toBe(true);
    expect(chaise.some((r) => r.addonSku === "ADDON-IRONWOOD-UPGRADE")).toBe(true);
    expect(chaise.some((r) => r.addonSku === "ADDON-HEADREST-FABRIC")).toBe(true);

    const enforced = enforceIronwoodRequiresArms([
      { addonSku: "FIN-ESY-MIS-ARMS", enabled: false },
      { addonSku: "ADDON-IRONWOOD-UPGRADE", enabled: true },
    ]);
    expect(enforced.find((a) => a.addonSku === "ADDON-IRONWOOD-UPGRADE")?.enabled).toBe(
      false,
    );
  });
});

describe("PR #18 — coastal strip + plugin v1.8.10 + cantilever umbrella", () => {
  it("removes coastal aluminum copy and ships plugin 1.8.10", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.13");
    expect(HUB_SHIPPING_PLUGIN_PACKAGE_LABEL).toBe("1.8.13");
    expect(COASTAL_ALUMINUM_FRAME_NOTE).toBe("");
    expect(coastalFrameNoteMetaValue("bravada sofa")).toBe("0");
    expect(coastalFrameNoteTextMeta("bravada sofa")).toBe("");
    const php = readFileSync(
      "src/server/shipping/woo-shipping-plugin-zip.ts",
      "utf8",
    );
    // Fallback coastal sentence must not remain as live UI/meta copy.
    expect(php).not.toMatch(
      /\$text = 'Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast\.'/,
    );
    expect(php).toContain("syncIronwoodRequiresArms");
    expect(php).toContain("ccpatio_hub_validate_ironwood_requires_arms");
  });

  it("defines cantilever umbrella finish profile (Phase II ready)", () => {
    expect(isCantileverUmbrellaSku("FIN-CAN-UMB")).toBe(true);
    const manifest = resolveUmbrellaCantileverFinishManifest({
      globalSku: "FIN-CAN-UMB",
      productName: "CANTILEVER UMBRELLA w/BASE",
    });
    expect(manifest?.profile).toBe("umbrella_cantilever");
    expect(manifest?.frameColors).toEqual([...UMBRELLA_CANTILEVER_FRAME_COLORS]);
    expect(manifest?.canopyColors).toEqual([...UMBRELLA_CANTILEVER_CANOPY_COLORS]);
    expect(manifest?.helperCopy).toBe(UMBRELLA_CANTILEVER_HELPER_COPY);
    expect(manifest?.useFurniture32Finishes).toBe(false);
  });
});

describe("PR #18 — schema + migration 0083 present", () => {
  it("wires mia_* columns into drizzle schema and ships migration 0083", () => {
    const schema = readFileSync("src/server/db/schema.ts", "utf8");
    expect(schema).toContain('mia_approval_status: text("mia_approval_status")');
    expect(schema).toContain('mia_notes: text("mia_notes")');
    expect(schema).toContain('mia_reviewed_by: text("mia_reviewed_by")');
    expect(schema).toContain('mia_reviewed_at: timestamp("mia_reviewed_at"');
    const sql = readFileSync(
      "src/server/db/migrations/0083_ecommerce_listings_mia_review.sql",
      "utf8",
    );
    expect(sql).toContain("mia_approval_status");
    expect(sql).toContain("ecommerce_listings_mia_approval_status_check");
  });
});
