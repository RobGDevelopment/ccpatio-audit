import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STOREFRONT_LAYOUT_POLICY,
  LAYOUT_PREVIEW_FEATURED_SKUS,
  LAYOUT_PREVIEW_MISSING_GALLERY_LABEL,
  LAYOUT_PREVIEW_MISSING_HERO_LABEL,
  LAYOUT_PREVIEW_MISSING_STORY_LABEL,
  LAYOUT_PREVIEW_QUICK_EDIT_LABEL,
  STOREFRONT_LAYOUT_BANNED_JARGON,
  STOREFRONT_LAYOUT_CONSEQUENCE_WARNING,
  STOREFRONT_LAYOUT_GUIDANCE,
  STOREFRONT_LAYOUT_IDS,
  STOREFRONT_LAYOUT_META_KEY,
  STOREFRONT_LAYOUT_PENDING_MIA_WARNING,
  STOREFRONT_LAYOUT_POLICY_SERVICE_NAME,
  assertNoBannedJargon,
  buildAllLayoutPreviewDescriptors,
  buildLayoutPreviewDescriptorFromCatalogRow,
  buildLayoutPreviewProductDescriptor,
  buildLayoutPreviewSpecRows,
  buildPrimeViewLayoutDirectives,
  collectPlainEnglishLayoutCopy,
  featuredIdForSku,
  findBannedJargonInText,
  guidedStepShowsDekton,
  isDaybedFlyTableSku,
  isStorefrontLayoutPendingMiaSave,
  loadStorefrontLayoutPolicy,
  previewRequiresDekton,
  saveStorefrontLayoutPolicy,
  setStorefrontLayoutPolicyOverrideForTest,
  sortLayoutPreviewPickerOptions,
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
    expect(isStorefrontLayoutPendingMiaSave(policy)).toBe(true);
    expect(STOREFRONT_LAYOUT_PENDING_MIA_WARNING).toMatch(/Clean Stacked Sections/i);
    expect(STOREFRONT_LAYOUT_PENDING_MIA_WARNING).toMatch(/Mia's final save/i);
    assertNoBannedJargon(
      [STOREFRONT_LAYOUT_PENDING_MIA_WARNING],
      "pending Mia warning",
    );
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
    expect(daybed.sku).toBe("FIN-BRV-DYB-72X72");
    expect(daybed.title).toBe("Bravada Daybed");
    expect(club.surfaceProfile).toBe("Cushion + Frame");
    expect(daybed.surfaceProfile).toBe("Cushion + Frame");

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
    expect(handoff.isDefaultPending).toBe(false);
    expect(handoff.sectionOrder.length).toBeGreaterThanOrEqual(3);
    expect(handoff.alwaysVisible.length).toBeGreaterThan(0);
    expect(handoff.movesIntoStepsOrTabs.length).toBeGreaterThan(0);
    expect(handoff.notesForPrimeView.length).toBeGreaterThan(0);
    expect(handoff.notesForPrimeView.join(" ")).toMatch(
      /bind the product page to Step-by-Step Guided Flow/i,
    );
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

  it("partner handoff flags default Clean Stacked Sections pending Mia's final save", async () => {
    setStorefrontLayoutPolicyOverrideForTest({ ...DEFAULT_STOREFRONT_LAYOUT_POLICY });
    const handoff = await buildPartnerStorefrontLayoutHandoff();
    expect(handoff.layoutId).toBe("stacked");
    expect(handoff.label).toBe("Clean Stacked Sections");
    expect(handoff.isDefaultPending).toBe(true);
    expect(isStorefrontLayoutPendingMiaSave(handoff)).toBe(true);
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
    expect(ssot.storefrontLayout.isDefaultPending).toBe(false);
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
    const partnerPanel = readRepo(
      "src/app/partner/primeview-handoff/PartnerStorefrontLayoutHandoffPanel.tsx",
    );
    const portal = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const actions = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );

    expect(partnerClient).toContain("PartnerStorefrontLayoutHandoffPanel");
    expect(partnerPanel).toContain("sectionOrder");
    expect(partnerPanel).toContain("alwaysVisible");
    expect(partnerPanel).toContain("movesIntoStepsOrTabs");
    expect(partnerPanel).toContain("notesForPrimeView");
    expect(partnerPanel).toContain("isDefaultPending");
    expect(partnerPanel).toContain('data-testid="partner-storefront-layout-handoff"');
    expect(partnerPanel).toContain('data-testid="partner-layout-section-order"');
    expect(partnerPanel).toContain('data-testid="partner-layout-always-visible"');
    expect(partnerPanel).toContain('data-testid="partner-layout-moves-into-steps"');
    expect(partnerPanel).toContain('data-testid="partner-layout-notes"');
    expect(partnerPanel).toContain('data-testid="partner-layout-status-badge"');
    expect(partnerPanel).toContain('data-testid="partner-layout-pending-warning"');
    expect(partnerClient).not.toMatch(/Hub SSOT/);
    expect(partnerClient).not.toMatch(/\bACF\b/);
    expect(partnerClient).not.toMatch(/v1\.6\.0/);

    expect(actions).toContain("getPartnerStorefrontLayoutHandoffAction");
    expect(actions).toContain("buildPartnerStorefrontLayoutHandoff");

    expect(portal).toContain("getPartnerStorefrontLayoutHandoffAction");
    expect(portal).toContain("PartnerStorefrontLayoutHandoffPanel");
    expect(portal).toContain("isPartnerLinkSession");
    expect(portal).toContain('data-testid="partner-live-layout-handoff"');
    expect(portal).toContain("partnerStorefrontLayout");
    expect(portal).not.toMatch(/buyer-options-ssot/);

    // Panel chrome must stay jargon-free for Yardi & John.
    const panelStart = partnerPanel.indexOf("export function PartnerStorefrontLayoutHandoffPanel");
    expect(panelStart).toBeGreaterThanOrEqual(0);
    const panelEnd = partnerPanel.indexOf("\nexport default", panelStart);
    const panelSlice = partnerPanel.slice(
      panelStart,
      panelEnd > panelStart ? panelEnd : panelStart + 4500,
    );
    assertNoBannedJargon(
      [
        "Storefront layout for the PrimeView build",
        "Section order",
        "Always keep visible",
        "What moves into steps or tabs",
        "Build notes for Yardi & John",
        "Mia's saved layout",
        "Default pending Mia's final save",
        "Default layout on file",
        "Nothing moves into steps or tabs — keep the full page in one scroll.",
        STOREFRONT_LAYOUT_PENDING_MIA_WARNING,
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

  it("any-product picker pins Bravada favorites and builds full visuals/specs from catalog rows", () => {
    expect(LAYOUT_PREVIEW_FEATURED_SKUS).toEqual([
      "FIN-BRV-CLB-CHA-34X34",
      "FIN-BRV-DYB-72X72",
    ]);
    expect(featuredIdForSku("FIN-BRV-CLB-CHA-34X34")).toBe("club_chair");
    expect(featuredIdForSku("FIN-BRV-DYB-72X72")).toBe("daybed");
    expect(featuredIdForSku("FIN-BRV-DAY-72X78")).toBeNull();
    expect(featuredIdForSku("FIN-OTHER-SKU")).toBeNull();

    const sorted = sortLayoutPreviewPickerOptions([
      {
        sku: "FIN-ZZZ-SOFA",
        title: "Zulu Sofa",
        listingId: "z",
        isFeatured: false,
        featuredId: null,
      },
      {
        sku: "FIN-BRV-DYB-72X72",
        title: "Bravada Daybed",
        listingId: "d",
        isFeatured: true,
        featuredId: "daybed",
      },
      {
        sku: "FIN-AAA-CHAIR",
        title: "Alpha Chair",
        listingId: "a",
        isFeatured: false,
        featuredId: null,
      },
      {
        sku: "FIN-BRV-CLB-CHA-34X34",
        title: "Bravada Club Chair",
        listingId: "c",
        isFeatured: true,
        featuredId: "club_chair",
      },
    ]);
    expect(sorted.map((o) => o.sku)).toEqual([
      "FIN-BRV-CLB-CHA-34X34",
      "FIN-BRV-DYB-72X72",
      "FIN-AAA-CHAIR",
      "FIN-ZZZ-SOFA",
    ]);

    const fromCatalog = buildLayoutPreviewDescriptorFromCatalogRow({
      listingId: "listing-1",
      sku: "FIN-AAA-CHAIR",
      productName: "Alpha Lounge Chair",
      storefrontDisplayTitle: "Alpha Lounge Chair",
      marketingDescription: "<p>Deep seat comfort for sunny patios.</p>",
      subheaderText: "Back Height: 31\"",
      aluminumMsrp: 2100,
      imageUrl: "https://cdn.example.com/alpha-hero.jpg",
      galleryImageUrls: [
        "https://cdn.example.com/alpha-hero.jpg",
        "https://cdn.example.com/alpha-side.jpg",
      ],
      overallWidthIn: 34,
      overallDepthIn: 36,
      overallHeightIn: 31,
      seatHeightIn: 17,
    });
    expect(fromCatalog.id).toBe("FIN-AAA-CHAIR");
    expect(fromCatalog.featuredId).toBeNull();
    expect(fromCatalog.title).toBe("Alpha Lounge Chair");
    expect(fromCatalog.heroImageUrl).toBe("https://cdn.example.com/alpha-hero.jpg");
    expect(fromCatalog.galleryImageUrls).toHaveLength(2);
    expect(fromCatalog.description).toMatch(/Deep seat comfort/i);
    expect(fromCatalog.specs.some((s) => s.label === "Dimensions")).toBe(true);
    expect(fromCatalog.specs.some((s) => s.label === "Surface profile")).toBe(true);
    expect(fromCatalog.activeNotes[0]).toMatch(/Back Height/i);
    expect(fromCatalog.frames.length).toBe(6);
    expect(fromCatalog.sunbrella.length).toBeGreaterThanOrEqual(8);

    const catalogSurfaceWinsForFavorite = buildLayoutPreviewDescriptorFromCatalogRow({
      sku: "FIN-BRV-CLB-CHA-34X34",
      productName: "Bravada Club Chair",
      attributes: { surface_profile: "Frame Only" },
    });
    expect(catalogSurfaceWinsForFavorite.surfaceProfile).toBe("Frame Only");

    const empty = buildLayoutPreviewDescriptorFromCatalogRow({
      sku: "FIN-EMPTY-1",
      productName: "Empty Demo",
    });
    expect(empty.heroImageUrl).toBeNull();
    expect(empty.galleryImageUrls).toEqual([]);
    expect(empty.description).toBe("");
    expect(buildLayoutPreviewSpecRows({ surfaceProfile: "Frame Only" })[0]?.value).toBe(
      "Frame Only",
    );
  });

  it("Layout Preview UI wires any-product picker, visuals, quick edit, and live roster refresh", () => {
    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    const portal = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const actions = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );

    expect(preview).toContain("layout-preview-product-picker");
    expect(preview).toContain("Choose a product to preview");
    expect(preview).toContain("Favorites");
    expect(preview).toContain("All Master Catalog products");
    expect(preview).toContain("layout-preview-hero");
    expect(preview).toContain("layout-preview-gallery-strip");
    expect(preview).toContain("layout-preview-product-description");
    expect(preview).toContain("layout-preview-product-specs");
    expect(preview).toContain("layout-preview-quick-edit");
    expect(preview).toContain(LAYOUT_PREVIEW_QUICK_EDIT_LABEL);
    expect(preview).toContain(LAYOUT_PREVIEW_MISSING_HERO_LABEL);
    expect(preview).toContain(LAYOUT_PREVIEW_MISSING_GALLERY_LABEL);
    expect(preview).toContain(LAYOUT_PREVIEW_MISSING_STORY_LABEL);
    expect(preview).toContain("getStorefrontLayoutPreviewProductAction");
    expect(preview).toContain("listingsSyncKey");
    expect(preview).toContain("onOpenProductEdit");
    expect(preview).toMatch(/layout-preview-shell-stacked/);
    expect(preview).toMatch(/layout-preview-shell-guided/);
    expect(preview).toMatch(/layout-preview-shell-showroom/);
    expect(preview).toContain('data-testid="layout-preview-guided-step3-empty"');
    expect(preview).toContain('surfaceProfile !== "Dekton Tabletop + Frame"');
    expect(preview).toContain('surfaceProfile !== "Frame Only"');
    expect(preview).toContain('clean.toLowerCase() === "fabric"');
    expect(preview).toContain("canSetLayout");
    expect(preview).toMatch(/!readOnly && canSetLayout/);

    expect(actions).toContain("getStorefrontLayoutPreviewProductAction");
    expect(actions).toContain("pickerOptions");
    expect(actions).toContain("loadLayoutPreviewPickerOptions");
    expect(actions).toContain("loadFeaturedLayoutPreviewDescriptors");

    expect(portal).toContain("onOpenProductEdit={onOpenProductEdit}");
    expect(portal).toContain("listings={listings}");

    assertNoBannedJargon(
      [
        LAYOUT_PREVIEW_QUICK_EDIT_LABEL,
        LAYOUT_PREVIEW_MISSING_HERO_LABEL,
        LAYOUT_PREVIEW_MISSING_GALLERY_LABEL,
        LAYOUT_PREVIEW_MISSING_STORY_LABEL,
        "Choose a product to preview",
        "Favorites",
        "All Master Catalog products",
        "Product story",
        "Product details",
        "Opened Edit Details — save there and this preview updates automatically.",
      ],
      "layout preview upgrade copy",
    );
  });

  it("mobile preview uses a true 390px frame and stacks without viewport-breakpoint squish", () => {
    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    expect(preview).toContain('data-testid="layout-preview-frame"');
    expect(preview).toContain("max-w-[390px]");
    expect(preview).toContain('data-mobile-frame={isMobile ? "390" : undefined}');
    // Compact/mobile path must force single-column specs (sm: still fires on desktop browsers).
    expect(preview).toContain('props.compact ? "grid-cols-1" : "sm:grid-cols-2"');
    expect(preview).toContain(
      'isMobile ? "space-y-3" : "grid gap-4 md:grid-cols-[1fr_240px]"',
    );
    expect(preview).toContain(
      'isMobile ? "space-y-4" : "grid gap-4 md:grid-cols-[280px_1fr]"',
    );
  });

  it("hides Developer details from the buyer-facing preview chrome", () => {
    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    expect(preview).not.toContain("Developer details");
    expect(preview).toContain("Details &amp; Care");
    expect(preview).toContain('data-testid="layout-preview-details-care"');
  });

  it("shows an immediate save confirmation naming the layout and timestamp", () => {
    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    expect(preview).toContain('data-testid="layout-preview-save-confirmation"');
    expect(preview).toContain("is now the storefront layout · Saved");
    expect(preview).toContain("setSaveConfirmation(notice)");
    expect(preview).toContain("aria-live=\"polite\"");
    // Confirmation stays inline — no scrollIntoView / focus jump after save.
    expect(preview).not.toContain("scrollIntoView");
  });

  it("keeps Option 1/2 preview selection from snapping back to Option 3 (showroom)", () => {
    const preview = readRepo(
      "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    );
    // Guard against late/re-run bundle loads overwriting a local card click.
    expect(preview).toContain("userPickedDraftLayoutRef");
    expect(preview).toContain("function selectDraftLayout");
    expect(preview).toContain("onClick={() => selectDraftLayout(card.layoutId)}");
    expect(preview).toContain("if (!userPickedDraftLayoutRef.current)");
    expect(preview).toContain("setDraftLayoutId(res.policy.layoutId)");
    // Card click must mark the draft as user-owned before setState.
    expect(preview).toMatch(
      /function selectDraftLayout\(layoutId: StorefrontLayoutId\) \{\s*userPickedDraftLayoutRef\.current = true;\s*setDraftLayoutId\(layoutId\);/,
    );
    // Reset + successful save are the only paths that clear the user-pick guard.
    expect(preview).toMatch(
      /function resetToSaved\(\) \{[\s\S]*?userPickedDraftLayoutRef\.current = false;/,
    );
    expect(preview).toMatch(
      /userPickedDraftLayoutRef\.current = false;\s*setSavedPolicy\(res\.policy\);/,
    );
    // Selecting stacked/guided must not hard-wire showroom as the draft.
    expect(preview).toContain('data-testid={`layout-preview-card-${card.layoutId}`}');
    expect(preview).toContain("draftLayoutId === card.layoutId");
  });
});
