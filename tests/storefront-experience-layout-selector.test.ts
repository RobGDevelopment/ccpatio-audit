import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STOREFRONT_LAYOUT_POLICY,
  STOREFRONT_LAYOUT_BANNED_JARGON,
  STOREFRONT_LAYOUT_CONSEQUENCE_WARNING,
  STOREFRONT_LAYOUT_GUIDANCE,
  STOREFRONT_LAYOUT_IDS,
  STOREFRONT_LAYOUT_META_KEY,
  STOREFRONT_LAYOUT_POLICY_SERVICE_NAME,
  assertNoBannedJargon,
  buildAllLayoutPreviewDescriptors,
  buildLayoutPreviewProductDescriptor,
  buildPrimeViewLayoutDirectives,
  collectPlainEnglishLayoutCopy,
  findBannedJargonInText,
  guidedStepShowsDekton,
  isDaybedFlyTableSku,
  loadStorefrontLayoutPolicy,
  previewRequiresDekton,
  saveStorefrontLayoutPolicy,
  setStorefrontLayoutPolicyOverrideForTest,
  storefrontLayoutLabel,
  storefrontLayoutMetaValue,
  type StorefrontLayoutId,
} from "@/server/ecommerce/storefront-layout-policy";
import { FLY_TABLE_15X30_ADDON_SKU } from "@/server/ecommerce/storefront-addons";
import { FRAME_SECTION_LABEL } from "@/server/ecommerce/website-families";
import { portalSubTabsForWorkspace } from "@/server/ecommerce/two-tab-portal";
import { WOO_PULL_FEED_HUB_SSOT_KEYS } from "@/server/ecommerce/woo-pull-feed";
import {
  buildPartnerStorefrontLayoutHandoff,
  loadPartnerHandoffSsot,
} from "@/server/ecommerce/primeview-handoff-ssot";

const ROOT = process.cwd();

function readRepo(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("storefront-experience-layout-selector (Phase A6)", () => {
  beforeEach(() => {
    setStorefrontLayoutPolicyOverrideForTest(null);
  });

  it("defaults to stacked when no policy row exists", async () => {
    setStorefrontLayoutPolicyOverrideForTest(null);
    // Override null still hits DB; force empty via override of default shape without updatedAt.
    setStorefrontLayoutPolicyOverrideForTest({ ...DEFAULT_STOREFRONT_LAYOUT_POLICY });
    const policy = await loadStorefrontLayoutPolicy();
    expect(policy.layoutId).toBe("stacked");
    expect(STOREFRONT_LAYOUT_POLICY_SERVICE_NAME).toBe("storefront_layout_policy");
    expect(storefrontLayoutMetaValue(null)).toBe("stacked");
    expect(storefrontLayoutMetaValue(undefined)).toBe("stacked");
  });

  it("round-trips save/load for each layout id via test override", async () => {
    for (const layoutId of STOREFRONT_LAYOUT_IDS) {
      setStorefrontLayoutPolicyOverrideForTest({
        layoutId: "stacked",
        updatedAt: "",
        updatedByEmail: null,
      });
      const { after } = await saveStorefrontLayoutPolicy({
        layoutId,
        updatedByEmail: "mia@ccpatio.com",
      });
      expect(after.layoutId).toBe(layoutId);
      expect(after.updatedByEmail).toBe("mia@ccpatio.com");
      expect(after.updatedAt).toMatch(/^\d{4}-/);
      const loaded = await loadStorefrontLayoutPolicy();
      expect(loaded.layoutId).toBe(layoutId);
      expect(storefrontLayoutMetaValue(loaded)).toBe(layoutId);
    }
  });

  it("emits _ccpatio_storefront_layout meta helper + pull-feed hub key", () => {
    expect(STOREFRONT_LAYOUT_META_KEY).toBe("_ccpatio_storefront_layout");
    expect(WOO_PULL_FEED_HUB_SSOT_KEYS).toContain("_ccpatio_storefront_layout");
    expect(storefrontLayoutMetaValue({ layoutId: "guided", updatedAt: "", updatedByEmail: null })).toBe(
      "guided",
    );
    expect(storefrontLayoutMetaValue("showroom")).toBe("showroom");
    expect(storefrontLayoutMetaValue("nope" as StorefrontLayoutId)).toBe("stacked");
  });

  it("keeps plain-English guidance, consequence warning, and PrimeView directives free of banned jargon", () => {
    for (const layoutId of STOREFRONT_LAYOUT_IDS) {
      const copy = collectPlainEnglishLayoutCopy(layoutId);
      assertNoBannedJargon(copy, `layout ${layoutId}`);
      for (const token of STOREFRONT_LAYOUT_BANNED_JARGON) {
        expect(findBannedJargonInText(copy.join("\n"))).not.toContain(token);
      }
      const directive = buildPrimeViewLayoutDirectives(layoutId);
      expect(directive.label).toBe(storefrontLayoutLabel(layoutId));
      expect(directive.sectionOrder.length).toBeGreaterThanOrEqual(3);
      expect(directive.alwaysVisible.length).toBeGreaterThan(0);
      expect(directive.notesForPrimeView.length).toBeGreaterThan(0);
    }
    expect(STOREFRONT_LAYOUT_CONSEQUENCE_WARNING).toMatch(/PrimeView build/i);
    expect(STOREFRONT_LAYOUT_GUIDANCE).toHaveLength(3);
    expect(STOREFRONT_LAYOUT_GUIDANCE.map((g) => g.layoutId)).toEqual([
      "stacked",
      "guided",
      "showroom",
    ]);
  });

  it("exposes Layout Preview as a Catalog sub-tab", () => {
    const tabs = portalSubTabsForWorkspace("catalog");
    expect(tabs.some((t) => t.id === "layout_preview" && t.label === "Layout Preview")).toBe(
      true,
    );
  });

  it("Club Chair + Daybed option parity across Hub-backed descriptors for all three layouts", () => {
    const all = buildAllLayoutPreviewDescriptors();
    expect(all).toHaveLength(2);
    const club = buildLayoutPreviewProductDescriptor("club_chair");
    const daybed = buildLayoutPreviewProductDescriptor("daybed");

    expect(club.sku).toBe("FIN-BRV-CLB-CHA-34X34");
    expect(club.title).toBe("Bravada Club Chair");
    expect(daybed.sku).toBe("FIN-BRV-DAY-72X78");
    expect(daybed.title).toBe("Bravada Daybed");

    for (const product of [club, daybed]) {
      expect(product.frameSectionLabel).toBe(FRAME_SECTION_LABEL);
      expect(product.frames.map((f) => f.displayName).sort()).toEqual(
        ["Beige", "Black", "Bone", "Bronze", "Gray", "White"].sort(),
      );
      expect(product.sunbrella.length).toBeGreaterThanOrEqual(8);
      expect(product.ultraleather.length).toBe(4);
      expect(product.dekton.length).toBe(6);
      expect(product.addons.length).toBeGreaterThan(0);
      expect(product.addons.every((a) => a.priceLabel.includes("+$"))).toBe(true);
      expect(product.detailsCare.length).toBeGreaterThan(0);
      expect(product.productRequiresDekton).toBe(false);
      // Capability parity: every layout descriptor draws from the same Hub option set.
      for (const layoutId of STOREFRONT_LAYOUT_IDS) {
        const directive = buildPrimeViewLayoutDirectives(layoutId);
        expect(directive.sectionOrder.join(" ")).toMatch(/Powder-Coated Frames|Frame/i);
        expect(directive.alwaysVisible.join(" ") + directive.sectionOrder.join(" ")).toMatch(
          /Add To Cart/,
        );
        expect(
          directive.sectionOrder.join(" ") +
            directive.alwaysVisible.join(" ") +
            directive.movesIntoStepsOrTabs.join(" "),
        ).toMatch(/Dekton|add-on|Extras/i);
      }
    }

    const fly = daybed.addons.find((a) => isDaybedFlyTableSku(a.addonSku));
    expect(fly?.addonSku).toBe(FLY_TABLE_15X30_ADDON_SKU);
    expect(fly?.requiresDektonFinish).toBe(true);

    expect(
      previewRequiresDekton({
        productRequiresDekton: daybed.productRequiresDekton,
        selectedAddonSkus: [],
      }),
    ).toBe(false);
    expect(
      previewRequiresDekton({
        productRequiresDekton: daybed.productRequiresDekton,
        selectedAddonSkus: [FLY_TABLE_15X30_ADDON_SKU],
      }),
    ).toBe(true);
    expect(
      previewRequiresDekton({
        productRequiresDekton: club.productRequiresDekton,
        selectedAddonSkus: [],
      }),
    ).toBe(false);
  });

  it("guided Daybed Fly Table co-shows Dekton on the extras step (not only a prior step)", () => {
    const daybed = buildLayoutPreviewProductDescriptor("daybed");
    const flyOn = previewRequiresDekton({
      productRequiresDekton: daybed.productRequiresDekton,
      selectedAddonSkus: [FLY_TABLE_15X30_ADDON_SKU],
    });
    expect(flyOn).toBe(true);

    expect(guidedStepShowsDekton(1, flyOn)).toBe(false);
    expect(guidedStepShowsDekton(2, flyOn)).toBe(false);
    expect(guidedStepShowsDekton(3, flyOn)).toBe(true);
    expect(guidedStepShowsDekton(4, flyOn)).toBe(true);
    expect(guidedStepShowsDekton(4, false)).toBe(false);

    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    expect(preview).toContain("function guidedStepShowsDekton");
    expect(preview).toContain("guidedStep === 3 || guidedStep === 4");
    expect(preview).toMatch(/layout-preview-dekton/);
    expect(preview).toMatch(/layout-preview-addon-/);
    // Must stay type-only against the policy module so Next never ships postgres to the browser.
    expect(preview).toMatch(/import type \{[\s\S]*StorefrontLayoutPolicy[\s\S]*\} from "@\/server\/ecommerce\/storefront-layout-policy"/);
    expect(preview).not.toMatch(
      /import \{[^}]*guidedStepShowsDekton[^}]*\} from "@\/server\/ecommerce\/storefront-layout-policy"/,
    );

    const guided = buildPrimeViewLayoutDirectives("guided");
    expect(guided.movesIntoStepsOrTabs.join(" ")).toMatch(/Step 4/i);
    expect(guided.notesForPrimeView.join(" ")).toMatch(/beside the add-on|same step/i);
    assertNoBannedJargon(
      [
        guided.summary,
        ...guided.sectionOrder,
        ...guided.alwaysVisible,
        ...guided.movesIntoStepsOrTabs,
        ...guided.notesForPrimeView,
      ],
      "guided Daybed Dekton co-visibility copy",
    );
  });

  it("Partner handoff builder returns plain-English layout directives", async () => {
    setStorefrontLayoutPolicyOverrideForTest({
      layoutId: "guided",
      updatedAt: "2026-12-04T16:00:00.000Z",
      updatedByEmail: "mia@ccpatio.com",
    });
    const handoff = await buildPartnerStorefrontLayoutHandoff();
    expect(handoff.layoutId).toBe("guided");
    expect(handoff.label).toBe("Step-by-Step Guided Flow");
    expect(handoff.updatedByEmail).toBe("mia@ccpatio.com");
    expect(handoff.sectionOrder.length).toBeGreaterThanOrEqual(3);
    expect(handoff.alwaysVisible.length).toBeGreaterThan(0);
    expect(handoff.movesIntoStepsOrTabs.length).toBeGreaterThan(0);
    expect(handoff.notesForPrimeView.length).toBeGreaterThan(0);
    assertNoBannedJargon(
      [
        handoff.label,
        handoff.summary,
        ...handoff.sectionOrder,
        ...handoff.alwaysVisible,
        ...handoff.movesIntoStepsOrTabs,
        ...handoff.notesForPrimeView,
      ],
      "partner handoff",
    );
  });

  it("loadPartnerHandoffSsot includes storefront layout with every directive field", async () => {
    setStorefrontLayoutPolicyOverrideForTest({
      layoutId: "showroom",
      updatedAt: "2026-12-04T17:00:00.000Z",
      updatedByEmail: "mia@ccpatio.com",
    });
    const ssot = await loadPartnerHandoffSsot();
    expect(ssot.storefrontLayout.layoutId).toBe("showroom");
    expect(ssot.storefrontLayout.label).toBe("Split / Tabbed Showroom View");
    expect(ssot.storefrontLayout.sectionOrder.length).toBeGreaterThan(0);
    expect(ssot.storefrontLayout.alwaysVisible.length).toBeGreaterThan(0);
    expect(ssot.storefrontLayout.movesIntoStepsOrTabs.length).toBeGreaterThan(0);
    expect(ssot.storefrontLayout.notesForPrimeView.length).toBeGreaterThan(0);
    assertNoBannedJargon(
      [
        ssot.storefrontLayout.label,
        ssot.storefrontLayout.summary,
        ...ssot.storefrontLayout.sectionOrder,
        ...ssot.storefrontLayout.alwaysVisible,
        ...ssot.storefrontLayout.movesIntoStepsOrTabs,
        ...ssot.storefrontLayout.notesForPrimeView,
      ],
      "loadPartnerHandoffSsot layout",
    );
  });

  it("live partner path + PartnerHandoffClient consume all layout directive fields with zero banned jargon", () => {
    const partnerClient = readRepo(
      "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
    );
    const portal = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const actions = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );

    expect(partnerClient).toContain("PartnerStorefrontLayoutHandoffPanel");
    expect(partnerClient).toContain("sectionOrder");
    expect(partnerClient).toContain("alwaysVisible");
    expect(partnerClient).toContain("movesIntoStepsOrTabs");
    expect(partnerClient).toContain("notesForPrimeView");
    expect(partnerClient).toContain('data-testid="partner-storefront-layout-handoff"');
    expect(partnerClient).toContain('data-testid="partner-layout-section-order"');
    expect(partnerClient).toContain('data-testid="partner-layout-always-visible"');
    expect(partnerClient).toContain('data-testid="partner-layout-moves-into-steps"');
    expect(partnerClient).toContain('data-testid="partner-layout-notes"');

    expect(actions).toContain("getPartnerStorefrontLayoutHandoffAction");
    expect(actions).toContain("buildPartnerStorefrontLayoutHandoff");

    expect(portal).toContain("getPartnerStorefrontLayoutHandoffAction");
    expect(portal).toContain("PartnerStorefrontLayoutHandoffPanel");
    expect(portal).toContain("isPartnerLinkSession");
    expect(portal).toContain('data-testid="partner-live-layout-handoff"');
    expect(portal).toContain("partnerStorefrontLayout");

    // Panel chrome must stay jargon-free for Yardi & John.
    const panelStart = partnerClient.indexOf("export function PartnerStorefrontLayoutHandoffPanel");
    expect(panelStart).toBeGreaterThanOrEqual(0);
    const panelSlice = partnerClient.slice(panelStart, panelStart + 2800);
    assertNoBannedJargon(
      [
        "Storefront layout for the PrimeView build",
        "Section order",
        "Always keep visible",
        "What moves into steps or tabs",
        "Build notes for Yardi & John",
        "Chosen layout",
        "Nothing moves into steps or tabs — keep the full page in one scroll.",
      ],
      "partner layout panel chrome",
    );
    for (const token of STOREFRONT_LAYOUT_BANNED_JARGON) {
      const re = new RegExp(`\\b${token}\\b`);
      // Ignore type imports / prop names; ban only string literals in the panel UI.
      const stringLiterals = [...panelSlice.matchAll(/["'`]([^"'`\\]|\\.)*["'`]/g)].map(
        (m) => m[0],
      );
      for (const lit of stringLiterals) {
        if (re.test(lit) && !lit.includes("PartnerStorefrontLayout")) {
          expect(findBannedJargonInText(lit)).not.toContain(token);
        }
      }
    }
  });
});
