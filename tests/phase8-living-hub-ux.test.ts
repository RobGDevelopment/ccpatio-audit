/**
 * Phase 8 — "breathing living machine" desktop Hub UX: System Pulse, Cascading Explorer,
 * Studio View cards, visual Lead-Time Studio, Live Production Actions zone, Walk Me Through
 * tour and the O-6 email scrub. Pure / static tests only: no network, no live database.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findInternalBrandLeak } from "../src/lib/brand/anvil-config";
import {
  ALL_COLLECTIONS_KEY,
  catalogReadinessMeter,
  DEFAULT_EXPLORER_SELECTION,
  deriveCategoryCards,
  deriveCollectionCards,
  deriveLensSegments,
  effectiveLens,
  familyChecksWaiting,
  familyReadinessDots,
  formatReadinessMeter,
  matchesExplorerSelection,
  matchesFurnitureType,
  readinessDotsFor,
  scopeForLens,
  selectCollection,
  startingMsrpLabel,
  type ExplorerRow,
} from "../src/lib/catalog/cascading-explorer";
import {
  buildLeadTimePickerOptions,
  buildShipPillLabel,
  familyScopeKeyFor,
  filterLeadTimePickerOptions,
  LEAD_TIME_PRESETS,
  LEAD_TIME_SCOPE_CARDS,
  shopperBadgePreview,
  type LeadTimeCatalogItem,
} from "../src/lib/catalog/lead-time-picker";
import { buildTourSteps, nextTourIndex, TOUR_TITLE, tourCopy, type TourStats } from "../src/lib/hub/interactive-tour";
import {
  actorDisplayName,
  countEmailAddresses,
  displayNameFromEmail,
  maskEmailsInText,
  scrubActorEmails,
  STAFF_DISPLAY_FALLBACK,
} from "../src/lib/privacy/actor-display-name";
import { liveActionConfirmText } from "../src/app/embed/admin/master-catalog/ecommerce/LiveProductionActionsZone";
import { maskLogEmails } from "./setup-mask-console-emails";
import { normalizeLeadTimeScopeKey, resolveLeadTime } from "../src/server/ecommerce/lead-time-rules-pure";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const PHASE7_SEAL = "1bf70f1";

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) out.push(...listFiles(rel));
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}

const row = (over: Partial<ExplorerRow> & Pick<ExplorerRow, "id" | "productName">): ExplorerRow => ({
  globalSku: `FIN-${over.id}`,
  collectionLabel: "Ocean",
  partnerBrand: null,
  isLive: true,
  miaCertified: true,
  hasPhoto: true,
  hasNetSizes: true,
  hasCopyAndPrice: true,
  ...over,
});

const ROWS: ExplorerRow[] = [
  row({ id: "1", productName: "Ocean Sofa 84" }),
  row({ id: "2", productName: "Ocean Side Table 36x36" }),
  row({ id: "3", productName: "Ocean Lounge Chair", miaCertified: false }),
  row({ id: "4", productName: "Ocean Daybed", hasPhoto: false, isLive: false, miaCertified: false }),
  row({ id: "5", productName: "Milan Dining Table", collectionLabel: "Milan", isLive: false }),
  row({ id: "6", productName: "Baja Lounge Chair", collectionLabel: "Tenjam", partnerBrand: "Tenjam" }),
  row({ id: "7", productName: "Baja Ottoman", collectionLabel: "Tenjam", partnerBrand: "Tenjam", hasCopyAndPrice: false }),
  row({ id: "8", productName: "Patio Umbrella", collectionLabel: "" }),
];

/* ---------------------------------------------------------------- cascading explorer */

describe("Phase 8 · Cascading Explorer (collection → type → readiness lens)", () => {
  it("collection cards: All first, biggest next, Uncategorized last, partner brands marked", () => {
    const cards = deriveCollectionCards(ROWS);
    expect(cards[0]).toMatchObject({ key: ALL_COLLECTIONS_KEY, kind: "all", count: 8 });
    expect(cards.map((c) => c.key)).toEqual([ALL_COLLECTIONS_KEY, "Ocean", "Tenjam", "Milan", "Uncategorized"]);
    expect(cards.find((c) => c.key === "Tenjam")?.kind).toBe("partner_brand");
    expect(cards.find((c) => c.key === "Ocean")).toMatchObject({ count: 4, completionPct: 50 });
  });

  it("category cards list only the types present in the chosen collection, with counts", () => {
    const ocean = deriveCategoryCards(ROWS, "Ocean");
    expect(ocean.map((c) => [c.key, c.count])).toEqual([
      ["all", 4],
      ["sofas", 1],
      ["chairs", 1],
      ["tables", 1],
      ["swings", 1],
    ]);
    expect(deriveCategoryCards(ROWS, "Tenjam").map((c) => c.key)).toEqual(["all", "chairs", "ottomans"]);
  });

  it("furniture type words keep the old filter rules and add daybeds under swings", () => {
    expect(matchesFurnitureType("Bravada Sectional Left", "sofas")).toBe(true);
    expect(matchesFurnitureType("Ocean Daybed", "swings")).toBe(true);
    expect(matchesFurnitureType("Cantilever Umbrella", "misc")).toBe(true);
    expect(matchesFurnitureType("Anything", "all")).toBe(true);
    expect(matchesFurnitureType("Coffee Table", "chairs")).toBe(false);
  });

  it("readiness lenses count over the scoped rows and hide empty warning segments", () => {
    const ocean = scopeForLens(ROWS, { collectionKey: "Ocean", furnitureType: "all" });
    expect(deriveLensSegments(ocean).map((s) => [s.key, s.count])).toEqual([
      ["all", 4],
      ["live", 3],
      ["ready_to_certify", 1],
      ["needs_attention", 1],
    ]);
    const sofas = scopeForLens(ROWS, { collectionKey: "Ocean", furnitureType: "sofas" });
    expect(deriveLensSegments(sofas).map((s) => s.key)).toEqual(["all", "live"]);
  });

  it("selection filters rows; a type missing from a new collection resets; an emptied lens falls back to All", () => {
    const sel = { collectionKey: "Ocean", furnitureType: "chairs" as const, lens: "ready_to_certify" as const };
    expect(ROWS.filter((r) => matchesExplorerSelection(r, sel)).map((r) => r.id)).toEqual(["3"]);
    expect(selectCollection(ROWS, { ...sel, furnitureType: "swings" }, "Tenjam").furnitureType).toBe("all");
    expect(selectCollection(ROWS, sel, "Tenjam").furnitureType).toBe("chairs");
    expect(effectiveLens(ROWS, { ...sel, furnitureType: "sofas" })).toBe("all");
    expect(ROWS.filter((r) => matchesExplorerSelection(r, DEFAULT_EXPLORER_SELECTION))).toHaveLength(8);
  });

  it("System Pulse readiness meter reads X Live · Y Mia Certified · Z Ready for Search & AI", () => {
    const m = catalogReadinessMeter(ROWS);
    expect(m).toEqual({ total: 8, live: 6, miaCertified: 6, readyForSearchAndAi: 4 });
    expect(formatReadinessMeter(m)).toBe("6 Live · 6 Mia Certified · 4 Ready for Search & AI");
  });

  it("Studio View card helpers: family dots, starting MSRP and checks waiting", () => {
    const dots = familyReadinessDots([readinessDotsFor(ROWS[0]!), readinessDotsFor(ROWS[3]!)]);
    expect(dots).toEqual({ photo: true, netSizes: true, copyAndPrice: true, miaCertified: false });
    expect(startingMsrpLabel([2450, null, 1890.5, 0])).toBe("$1,891");
    expect(startingMsrpLabel([null, undefined])).toBeNull();
    expect(
      familyChecksWaiting({
        issues: [
          { woo_product_id: 77, family_sku: null },
          { woo_product_id: null, family_sku: "fin-x-1" },
          { woo_product_id: 12, family_sku: "FIN-OTHER" },
        ],
        comments: [{ woo_product_id: null, family_sku: "FIN-X-2" }],
        childSkus: ["FIN-X-1", "FIN-X-2"],
        wooProductId: 77,
      }),
    ).toBe(3);
  });
});

/* ---------------------------------------------------------------- lead-time studio */

describe("Phase 8 · visual Lead-Time Studio (scope cards, picker, presets, badge preview)", () => {
  const CATALOG: LeadTimeCatalogItem[] = [
    { globalSku: "FIN-OCN-SID-TAB-36X36", productName: "Ocean Side Table 36x36", collectionLabel: "Ocean", familyTitle: "Ocean Side Table", familySkus: ["FIN-OCN-SID-TAB-36X36", "FIN-OCN-SID-TAB-24X24"] },
    { globalSku: "FIN-OCN-SID-TAB-24X24", productName: "Ocean Side Table 24x24", collectionLabel: "Ocean", familyTitle: "Ocean Side Table", familySkus: ["FIN-OCN-SID-TAB-36X36", "FIN-OCN-SID-TAB-24X24"] },
    { globalSku: "3P-TJM-BAJ-CHR", productName: "Baja Lounge Chair", collectionLabel: "Tenjam", vendorName: "Tenjam Baja Furniture" },
    { globalSku: "3P-TJM-BAJ-OTT", productName: "Baja Ottoman", collectionLabel: "Tenjam", vendorName: "Tenjam" },
  ];

  it("offers four scope cards broadest first and the three presets", () => {
    expect(LEAD_TIME_SCOPE_CARDS.map((c) => c.title)).toEqual(["Factory Default", "Partner Brand", "Product Family", "Single Product"]);
    expect(LEAD_TIME_PRESETS.map((p) => [p.label, p.minBusinessDays, p.maxBusinessDays])).toEqual([
      ["6–8 weeks (30–40 days)", 30, 40],
      ["4–6 weeks (20–30 days)", 20, 30],
      ["20 business days", 20, 20],
    ]);
  });

  it("factory defaults are picked by name, never typed as raw keys", () => {
    const opts = buildLeadTimePickerOptions("origin_default", []);
    expect(opts.map((o) => [o.value, o.label])).toEqual([
      ["in_house", "Built by CC Patio (In-House 6–8 wks)"],
      ["third_party", "Partner Brands (20 business days)"],
    ]);
  });

  it("partner brands collapse to the one public brand name", () => {
    const opts = buildLeadTimePickerOptions("vendor", CATALOG);
    expect(opts.map((o) => [o.value, o.detail])).toEqual([["Tenjam", "2 products"]]);
  });

  it("a family is keyed by its sorted-first member SKU, the same key the feeds resolve", () => {
    const opts = buildLeadTimePickerOptions("family_sku", CATALOG);
    expect(opts).toHaveLength(1);
    expect(opts[0]!.value).toBe(familyScopeKeyFor(["FIN-OCN-SID-TAB-36X36", "FIN-OCN-SID-TAB-24X24"]));
    expect(opts[0]!.value).toBe("FIN-OCN-SID-TAB-24X24");
    expect(opts[0]!.label).toBe("Ocean Side Table");
    const rule = {
      scopeType: "family_sku" as const,
      scopeKey: normalizeLeadTimeScopeKey("family_sku", opts[0]!.value),
      minBusinessDays: 20,
      maxBusinessDays: 30,
      customerLabel: "Built to order in 4–6 weeks",
      syncToWoo: true,
    };
    const resolved = resolveLeadTime(
      { globalSku: "FIN-OCN-SID-TAB-36X36", familySku: "FIN-OCN-SID-TAB-24X24", originKind: "in_house" },
      [rule],
    );
    expect(resolved.source).toBe("family_sku");
  });

  it("single products are searchable by name or SKU", () => {
    const opts = buildLeadTimePickerOptions("global_sku", CATALOG);
    expect(opts).toHaveLength(4);
    expect(filterLeadTimePickerOptions(opts, "baja").map((o) => o.value)).toEqual(["3P-TJM-BAJ-CHR", "3P-TJM-BAJ-OTT"]);
    expect(filterLeadTimePickerOptions(opts, "36x36").map((o) => o.value)).toEqual(["FIN-OCN-SID-TAB-36X36"]);
  });

  it("badge preview shows the shopper line and flags bad numbers; card pills read plainly", () => {
    expect(shopperBadgePreview({ minBusinessDays: 30, maxBusinessDays: 40, customerLabel: "Built to order in 6–8 weeks" })).toEqual({
      text: "Built to order in 6–8 weeks",
      businessDays: "30–40 business days",
      problem: null,
    });
    expect(shopperBadgePreview({ minBusinessDays: 40, maxBusinessDays: 30, customerLabel: "x" }).problem).toMatch(/Fastest/);
    expect(buildShipPillLabel({ minBusinessDays: 30, maxBusinessDays: 40, customerLabel: "Built to order in 6–8 weeks", originKind: "in_house" })).toBe(
      "6–8 weeks in-house",
    );
    expect(buildShipPillLabel({ minBusinessDays: 20, maxBusinessDays: 20, customerLabel: "Ships in 20 business days", originKind: "third_party" })).toBe(
      "20 business days partner",
    );
  });
});

/* ---------------------------------------------------------------- tour + brand boundary */

describe("Phase 8 · Walk Me Through tour and CC Patio brand boundary", () => {
  const STATS: TourStats = {
    products: 120,
    collections: 14,
    withPhoto: 110,
    missingPhoto: 10,
    curatedGalleries: 40,
    withAddOns: 22,
    leadTimeRules: 3,
    live: 96,
    miaCertified: 100,
    readyToCertify: 4,
    readyForSearchAndAi: 90,
  };

  it("has seven steps, each with what it does, who uses it, a live status and a Take Me There", () => {
    const steps = buildTourSteps(STATS);
    expect(steps.map((s) => s.id)).toEqual([
      "explorer",
      "photo-studio",
      "storefront-preview",
      "lead-time-studio",
      "mia-certification",
      "search-feeds",
      "phone-app",
    ]);
    steps.forEach((s, i) => {
      expect(s.number).toBe(i + 1);
      for (const field of [s.title, s.whatItDoes, s.whoUsesIt, s.status, s.takeMeThereLabel]) expect(field.trim().length).toBeGreaterThan(3);
    });
    expect(nextTourIndex(0, -1, 7)).toBe(0);
    expect(nextTourIndex(6, 1, 7)).toBe(6);
    expect(nextTourIndex(2, 1, 7)).toBe(3);
  });

  it("tour copy and the new header / explorer / studio / zone copy carry no internal brand", () => {
    expect(findInternalBrandLeak(tourCopy(buildTourSteps(STATS)))).toEqual([]);
    expect(findInternalBrandLeak(tourCopy(buildTourSteps({ ...STATS, missingPhoto: 0, readyToCertify: 0, leadTimeRules: 0 })))).toEqual([]);
    expect(TOUR_TITLE).toContain("CC Patio");
    for (const rel of [
      "src/app/embed/admin/master-catalog/ecommerce/HubSystemPulse.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/CascadingCatalogExplorer.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/HubInteractiveTourModal.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/LiveProductionActionsZone.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal.tsx",
      "src/components/embed/EmbedSystemStatus.tsx",
      "src/lib/hub/interactive-tour.ts",
      "src/lib/catalog/cascading-explorer.ts",
      "src/lib/catalog/lead-time-picker.ts",
    ]) {
      expect(findInternalBrandLeak(read(rel)), rel).toEqual([]);
    }
  });

  it("the tour dialog is keyboard-operable (Escape, arrows, focus trap) and React-state only", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/HubInteractiveTourModal.tsx");
    expect(src).toContain('data-testid="hub-interactive-tour"');
    expect(src).toContain('aria-modal="true"');
    expect(src).toContain('e.key === "Escape"');
    expect(src).toContain('"ArrowRight"');
    expect(src).toContain('e.key === "Tab"');
    expect(src).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });
});

/* ---------------------------------------------------------------- O-6 email scrub */

describe("Phase 8 · O-6 staff email → display name", () => {
  it("derives a first-name display name from the local part only", () => {
    expect(displayNameFromEmail("mia.smith+qa@hub.invalid")).toBe("Mia");
    expect(displayNameFromEmail("ops_team@hub.invalid")).toBe("Ops");
    expect(displayNameFromEmail("7@hub.invalid")).toBe(STAFF_DISPLAY_FALLBACK);
    expect(actorDisplayName(null)).toBeNull();
    expect(actorDisplayName("ecommerce:disabled")).toBe("ecommerce:disabled");
    expect(actorDisplayName("ecommerce:operator")).toBe("ecommerce:operator");
    expect(actorDisplayName("QA Floor")).toBe("QA Floor");
    expect(maskEmailsInText("by liz.r@hub.invalid and mia@hub.invalid")).toBe("by Liz and Mia");
  });

  it("scrubs every actor field in serialized page props to 0 email addresses", () => {
    const props = {
      initialAssets: [
        { sku: "FAB-CAN-WHI", uploadedBy: "mia.smith@hub.invalid", texture: "https://cdn.invalid/swatch@2x" },
        { sku: "FAB-OLD", uploadedBy: "ecommerce:disabled" },
      ],
      initialIntake: [{ id: "i1", certifiedBy: "liz@hub.invalid", certifiedAt: "2026-12-01T00:00:00.000Z" }],
      initialMiaResolutions: [{ sku: "FIN-1", resolved_by_email: "qa.owner@hub.invalid", notes: { author_email: "x.y@hub.invalid" } }],
      nested: { approvedBy: "Approver <approver@hub.invalid>", createdBy: "pat@hub.invalid", plain: "solo@hub.invalid" },
    };
    const out = scrubActorEmails(props);
    expect(countEmailAddresses(JSON.stringify(props))).toBeGreaterThan(0);
    expect(countEmailAddresses(JSON.stringify(out))).toBe(0);
    expect(out.initialAssets[0]!.uploadedBy).toBe("Mia");
    expect(out.initialAssets[0]!.texture).toBe("https://cdn.invalid/swatch@2x");
    expect(out.initialAssets[1]!.uploadedBy).toBe("ecommerce:disabled");
    expect(out.initialIntake[0]!.certifiedBy).toBe("Liz");
    expect(out.nested.approvedBy).toBe("Approver <Approver>");
    expect(props.initialAssets[0]!.uploadedBy).toBe("mia.smith@hub.invalid");
  });

  it("server loaders and the SSR page map actor emails before they reach the browser", () => {
    const page = read("src/app/embed/admin/master-catalog/page.tsx");
    for (const prop of ["finishes.assets", "intake.items", "miaRes.items", "addonsRes.addons"]) {
      expect(page).toContain(`scrubActorEmails(${prop})`);
    }
    expect(read("src/app/embed/admin/master-catalog/actions.ts")).toContain("uploadedBy: actorDisplayName(r.uploaded_by)");
    expect(read("src/server/ecommerce/finish-intake.ts")).toContain("certifiedBy: actorDisplayName(row.certified_by)");
    const studio = read("src/server/ecommerce/lead-time-studio.ts");
    expect(studio).toContain("updatedByEmail: null,");
    expect(studio).toContain("updatedByName: access.partner ? null : actorDisplayName(");
    const layout = read("src/app/embed/layout.tsx");
    expect(layout).toContain('data-testid="embed-topbar-user-email"');
    expect(layout).toContain("{displayNameFromEmail(signedInEmail)}");
    const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    expect(portal).not.toContain("({partnerIdentity.email})");
    expect(portal).not.toContain(['placeholder="john', 'example.com"'].join("@"));
    expect(portal).toContain("{allowedEmailsEditing ? (");
  });

  it("the Vitest log mask rewrites real-domain addresses to .invalid and leaves .invalid ones", () => {
    const realLooking = ["someone", "realdomain.com"].join("@");
    expect(maskLogEmails(`sent to ${realLooking} and qa@hub.invalid`)).toBe("sent to masked@qa.invalid and qa@hub.invalid");
    expect(read("vitest.config.ts")).toContain('"./tests/setup-mask-console-emails.ts"');
    const coloured = "\u001b[22m" + ["jo", "realdomain.com"].join("@");
    expect(maskLogEmails(coloured)).toBe("\u001b[22mmasked@qa.invalid");
    expect(read("vitest.config.ts")).toContain('import "./tests/setup-mask-console-emails";');
  });
});

/* ---------------------------------------------------------------- live actions + hooks */

describe("Phase 8 · Sync & Health live actions zone and preserved hooks", () => {
  const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");

  it("live pushes and the GAAP seed sit inside the collapsed zone, each behind a confirm", () => {
    const zoneStart = portal.indexOf("<LiveProductionActionsZone>");
    const zoneEnd = portal.indexOf("</LiveProductionActionsZone>");
    expect(zoneStart).toBeGreaterThan(-1);
    const zone = portal.slice(zoneStart, zoneEnd);
    for (const id of ["push-swatches-staging", "push-catalog-staging", "seed-arizona-gaap-btn"]) expect(zone).toContain(`data-testid="${id}"`);
    expect(zone.match(/confirmLiveAction\(/g)?.length).toBe(3);
    expect(portal.indexOf('data-testid="sync-safe-actions"')).toBeLessThan(zoneStart);
    const stackSeed = portal.slice(portal.indexOf('data-testid="stack-health-seed-arizona-gaap-btn"'));
    expect(stackSeed.slice(0, 600)).toContain("confirmLiveAction(");
    const zoneSrc = read("src/app/embed/admin/master-catalog/ecommerce/LiveProductionActionsZone.tsx");
    expect(zoneSrc).toContain("useState(defaultOpen)");
    expect(zoneSrc).toContain("defaultOpen = false");
    expect(zoneSrc).toContain('testId = "sync-live-actions-zone"');
    expect(liveActionConfirmText("Push", "Writes.")).toMatch(/live production action/);
  });

  it("keeps every existing hook the tests and QA scripts use", () => {
    for (const id of [
      "portal-header",
      "portal-lead-time-studio-btn",
      "portal-search-input",
      "portal-products-toolbar",
      "portal-category-select",
      "portal-readiness-select",
      "tab3-view-all",
      "tab3-view-families",
      "launch-phase-scope-toggle",
      "launch-phase-scope-phase1",
      "launch-phase-scope-all",
      "storefront-commerce-badge-legend",
      "stack-health-popover",
      "portal-activity-log-btn",
      "certified-gate-note",
      "test-woo-connection",
      "dry-run-payload",
      "download-woo-csv",
      "open-woo-harvest-diff-modal",
      "save-partner-policy-btn",
      "partner-allowed-domains-input",
      "partner-allowed-emails-input",
    ]) {
      expect(portal, id).toContain(`data-testid="${id}"`);
    }
    for (const id of ["hub-tour-launch-btn", "portal-advanced-filters"]) expect(portal).toContain(`data-testid="${id}"`);
    expect(portal).toContain("<HubSystemPulse");
    expect(portal).toContain("<CascadingCatalogExplorer");
    expect(portal).toContain("<HubInteractiveTourModal");
    expect(read("src/app/embed/admin/master-catalog/ecommerce/HubSystemPulse.tsx")).toContain('data-testid="hub-system-pulse"');
    expect(read("src/app/embed/admin/master-catalog/ecommerce/CascadingCatalogExplorer.tsx")).toContain('data-testid="cascading-catalog-explorer"');
    const modal = read("src/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal.tsx");
    for (const id of ["lead-time-studio-modal", "lead-time-save", "lead-time-read-only", "lead-time-message", "lead-time-drawer-control", "lead-time-badge-preview", "lead-time-scope-cards"]) {
      expect(modal, id).toContain(id);
    }
    expect(modal).toContain("saveLeadTimeRuleAction(");
    // Read-only viewers can explore the picker and preview, but Save / Send stay disabled (server re-checks).
    expect(modal).toContain("disabled={!scopeKey || !canEdit || busy}");
    expect(modal).toContain('data-testid="lead-time-preview-only"');
    expect(modal).not.toContain("<fieldset disabled=");
    expect(modal).toContain("syncLeadTimesToWooAction(");
  });

  it("Studio View is opt-in on WebsiteFamilyCards (the partner handoff keeps the classic card)", () => {
    const cards = read("src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx");
    expect(cards).toContain("studioMode = false");
    expect(cards).toContain("const showDetail = !studioMode || open;");
    expect(cards).toContain("SentinelCenterCard");
    expect(cards).toContain("if (loading && rows.length === 0)");
    expect(read("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx")).not.toContain("studioMode");
  });

  it("the breathing dot respects reduced motion", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("@keyframes hub-breathe");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.hub-breathe\s*\{\s*animation: none;/);
  });
});

/* ---------------------------------------------------------------- vault + hygiene */

describe("Phase 8 · zero-touch vault and hygiene vs the Phase 7 seal", () => {
  const git = (args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

  it("the WordPress plugin builder stays at v1.8.24 as sealed (v1.8.23 seal plus the W3D frame highlight clear)", () => {
    // The v1.8.23 Elementor lead-time fallback and the llms init/0 hook were added after the Phase 7
    // seal, before upload. v1.8.24 then changed only the version pins and the applySwatchTexture wrap
    // (the guard no longer swallows the call that clears the frame highlight); everything else it
    // added is additive. After the v1.8.24 seal no line is removed and the pins hold.
    const FILE = "src/server/shipping/woo-shipping-plugin-zip.ts";
    /** Plugin builder seal for v1.8.24 (W3D frame highlight clear). */
    const V1824_SEAL = "c5ce233";
    const lines = (diff: string, sign: "+" | "-") =>
      diff.split("\n").filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3)));
    const toSeal = git(["diff", "--unified=0", PHASE7_SEAL, V1824_SEAL, "--", FILE]);
    const removedToSeal = lines(toSeal, "-");
    expect(removedToSeal.length).toBeGreaterThan(0);
    for (const l of removedToSeal) {
      expect(/1\.8\.23|"applySwatchTexture"/.test(l), l).toBe(true);
    }
    const sinceSeal = git(["diff", "--unified=0", V1824_SEAL, "--", FILE]);
    expect(lines(sinceSeal, "-")).toEqual([]);
    expect(lines(sinceSeal, "+").some((l) => /1\.8\.(2[5-9]|[3-9]\d)/.test(l))).toBe(false);
    const added = lines(git(["diff", "--unified=0", PHASE7_SEAL, "--", FILE]), "+").join("\n");
    expect(added).toContain("ccpatio_hub_render_lead_time_badge_fallback");
    expect(added).toContain("add_action( 'init', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_llms_proxy' ); }, 0 );");
    expect(added).toContain("function ccpatio_hub_w3d_highlight_clear_js() {");
    expect(added).toContain(" * W3D frame highlight invariant (applies to every W3D footer hook below, both modes):");
  });

  it("vault, proxy, anvil-config, orders, package files, schema and migrations are untouched", () => {
    const paths = [
      "src/lib/brand/anvil-config.ts",
      "src/proxy.ts",
      "src/server/orders",
      "package.json",
      "package-lock.json",
      "src/server/db/schema.ts",
      "src/server/db/migrations",
      "src/app/api/auth/staff/members/route.ts",
      "src/app/(phone)/m/m-theme.css",
      "src/inngest/woo-order.ts",
      "src/app/api/webhooks/woocommerce/route.ts",
      "src/inngest/clover-sync.ts",
      "src/app/api/webhooks/clover/route.ts",
      "src/server/integrations/clover",
      "src/server/integrations/qbo",
      "src/server/ledger",
      "src/lib/qbo-queue.ts",
      "src/server/sre/saga.ts",
      "src/server/sre/saga-store.ts",
      "src/server/woocommerce/order-saga-claim.ts",
      "src/server/woocommerce/ledger-leg.ts",
      "src/server/woocommerce/woo-rest-client.ts",
      "src/server/katana/katana-throttle.ts",
      "src/server/ghl/ecom-order-upsert.ts",
      "src/server/ecommerce/ecom-fulfillment-actions.ts",
    ];
    expect(git(["diff", "--name-only", PHASE7_SEAL, "--", ...paths]).trim()).toBe("");
    expect(git(["status", "--porcelain", "--", "src/server/db/migrations", "src/server/db/schema.ts", "package.json"]).trim()).toBe("");
  });

  it("the anvil-config importer allow-list stays at 6 and no Phase 8 file imports it", () => {
    const importers = listFiles("src").filter((rel) => /from\s+["']@\/lib\/brand\/anvil-config["']/.test(read(rel)));
    expect(importers.length).toBeLessThanOrEqual(6);
    for (const rel of PHASE8_FILES) expect(read(rel), rel).not.toMatch(/anvil-config/);
  });

  it("no literal email beyond .invalid, no phone number, no AI attribution in Phase 8 files", () => {
    const emailRe = /[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*\.invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const phoneRe = /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/;
    for (const rel of [...PHASE8_FILES, "tests/phase8-living-hub-ux.test.ts", "tests/setup-mask-console-emails.ts"]) {
      const text = read(rel).replace(/@\/(?:server|lib|app|inngest|components)[^"']*/g, "");
      expect(emailRe.test(text), rel).toBe(false);
      expect(phoneRe.test(text), rel).toBe(false);
      expect(text, rel).not.toMatch(new RegExp(["co", "authored", "by"].join("-"), "i"));
    }
  });
});

const PHASE8_FILES = [
  "src/lib/privacy/actor-display-name.ts",
  "src/lib/catalog/cascading-explorer.ts",
  "src/lib/catalog/lead-time-picker.ts",
  "src/lib/hub/interactive-tour.ts",
  "src/components/embed/EmbedSystemStatus.tsx",
  "src/app/embed/layout.tsx",
  "src/app/embed/admin/master-catalog/page.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/HubSystemPulse.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/CascadingCatalogExplorer.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/HubInteractiveTourModal.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/LiveProductionActionsZone.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
  "scripts/qa/phase-8-qc-manifest.json",
];
