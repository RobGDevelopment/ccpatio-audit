import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  familyRuleSkuAmong,
  indexLeadTimeRules,
  type LeadTimeRule,
} from "@/server/ecommerce/lead-time-rules-pure";
import { resolveLeadTimeMetaForPush } from "@/server/ecommerce/lead-time-service";
import { pullFeedLeadTimeMeta } from "@/server/ecommerce/woo-pull-feed";
import {
  buildSurgicalWooPayload,
  PartnerProductionWriteError,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  getLeadTimeStudioView,
  leadTimeEditAccess,
} from "@/server/ecommerce/lead-time-studio";
import {
  familyReadinessDots,
  studioReadinessLabel,
  type StudioCardMeta,
} from "@/lib/catalog/cascading-explorer";
import WebsiteFamilyCards from "@/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards";
import type { WebsiteFamilySourceRow } from "@/server/ecommerce/website-families";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { partnerWooWriteBlockReason } from "@/server/pipeline/ledger-mode";
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const leadTimeMocks = vi.hoisted(() => ({
  studioView: {
    status: 200,
    ok: true,
    tableStatus: "ready" as const,
    canEdit: true,
    isAdmin: false,
    pendingVendorRenameCount: null as number | null,
    readOnlyReason: null as string | null,
    websiteMode: "practice" as const,
    defaults: [],
    rules: [],
    notice: null,
  },
  normalizeResult: {
    status: 200,
    ok: true,
    changed: 3,
    message: "Brand names updated.",
  },
  normalizeCalls: [] as Array<string | null | undefined>,
}));

vi.mock("@/app/embed/admin/master-catalog/lead-time-actions", () => ({
  getLeadTimeStudioAction: vi.fn(async () => leadTimeMocks.studioView),
  getLeadTimeForSkuAction: vi.fn(async () => ({ status: 200, ok: true })),
  saveLeadTimeRuleAction: vi.fn(async () => ({ status: 200, ok: true, message: "Saved" })),
  syncLeadTimesToWooAction: vi.fn(async () => ({ status: 200, ok: true })),
  normalizeCatalogVendorNamesAction: vi.fn(async (token?: string | null) => {
    leadTimeMocks.normalizeCalls.push(token);
    return leadTimeMocks.normalizeResult;
  }),
}));

import { LeadTimeStudioModal } from "@/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal";

function installDom(): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://hub.ccpatio.invalid",
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
  });
}

function sampleParent(overrides: Partial<HubParentInput> = {}): HubParentInput {
  return {
    wooProductId: null,
    sku: "FIN-OCN-CHR-36X36-PARENT",
    productType: "variable",
    name: "Ocean Lounge Chair",
    status: "publish",
    variations: [
      {
        sku: "FIN-OCN-CHR-36X36",
        regularPrice: 1200,
        weightLb: 45,
        lengthIn: 36,
        widthIn: 36,
        heightIn: 32,
        sizeLabel: "36×36",
      },
    ],
    ...overrides,
  };
}

function sampleFamilyRow(over: Partial<WebsiteFamilySourceRow> = {}): WebsiteFamilySourceRow {
  return {
    id: "row-1",
    globalSku: "FIN-OCN-CHR-36X36",
    wooSku: "FIN-OCN-CHR-36X36",
    productName: "Ocean Lounge Chair 36x36",
    storefrontDisplayTitle: "Ocean Lounge Chair",
    collectionLabel: "Ocean",
    aluminumMsrp: "1200",
    buildDimsLabel: '36"×36"×32"',
    imageUrl: "https://cdn.ccpatio.invalid/ocean.jpg",
    miaApproved: true,
    ...over,
  };
}

afterEach(() => {
  cleanup();
});

describe("Wave 3 · O-8.1 unified family-rule lead-time key", () => {
  const familyRule: LeadTimeRule = {
    scopeType: "family_sku",
    scopeKey: "FIN-OCN-CHR-24X24",
    minBusinessDays: 14,
    maxBusinessDays: 18,
    customerLabel: "Built to order in 3–4 weeks",
    syncToWoo: true,
  };
  const index = indexLeadTimeRules([familyRule]);

  it("resolveLeadTimeMetaForPush resolves family rule across sibling SKUs via familyRuleSkuAmong", async () => {
    const meta = await resolveLeadTimeMetaForPush(
      {
        globalSku: "FIN-OCN-CHR-36X36",
        familySku: "FIN-OCN-CHR-36X36",
        familyMemberSkus: ["FIN-OCN-CHR-36X36", "FIN-OCN-CHR-24X24"],
      },
      {
        loadRules: async () => ({ status: "ready", rules: [familyRule], index }),
      },
    );
    expect(meta).toEqual({
      _ccpatio_lead_time_label: "Built to order in 3–4 weeks",
      _ccpatio_min_handling_days: "14",
      _ccpatio_max_handling_days: "18",
      _ccpatio_origin_kind: "in_house",
    });

    // Falls back to input.familySku / default when no family_sku rule matches any member.
    const fallback = await resolveLeadTimeMetaForPush(
      {
        globalSku: "FIN-BRV-SOF-84X36",
        familySku: "FIN-BRV-SOF-84X36",
        familyMemberSkus: ["FIN-BRV-SOF-84X36", "FIN-BRV-SOF-96X36"],
      },
      {
        loadRules: async () => ({ status: "ready", rules: [familyRule], index }),
      },
    );
    expect(fallback).toMatchObject({
      _ccpatio_min_handling_days: "30",
      _ccpatio_max_handling_days: "40",
      _ccpatio_origin_kind: "in_house",
    });
  });

  it("pullFeedLeadTimeMeta resolves family rule across sibling SKUs", () => {
    const meta = pullFeedLeadTimeMeta(
      { index, vendorBySku: new Map() },
      {
        globalSku: "FIN-OCN-CHR-36X36",
        familySku: "FIN-OCN-CHR-36X36",
        familyMemberSkus: ["FIN-OCN-CHR-36X36", "FIN-OCN-CHR-24X24"],
      },
    );
    expect(meta).toEqual({
      _ccpatio_lead_time_label: "Built to order in 3–4 weeks",
      _ccpatio_min_handling_days: "14",
      _ccpatio_max_handling_days: "18",
      _ccpatio_origin_kind: "in_house",
    });
    expect(familyRuleSkuAmong(["FIN-OCN-CHR-36X36", "FIN-OCN-CHR-24X24"], index)).toBe(
      "FIN-OCN-CHR-24X24",
    );
  });

  it("push builder and pull-feed builder pass familyMemberSkus and preserve galleryCurated lines", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain(
      "familyMemberSkus: [seed.globalSku, ...variationRows.map((r) => r.globalSku)]",
    );
    expect(actions).toContain("galleryCurated: isGalleryCuratedByOperator(r.operatorLockedFields)");
    expect(actions).toContain(
      "galleryCurated: [seed, ...variationRows].some((r) => r.galleryCurated === true)",
    );

    const pullFeed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(pullFeed).toContain("const familyMembersByAnchor = new Map<string, string[]>();");
    expect(pullFeed).toContain("familyMembersByAnchor.set(anchorSku.trim().toUpperCase(), childSkuList);");
    expect(pullFeed).toContain("familyMemberSkus: childSkuList,");
    expect(pullFeed).toContain("familyMembersByAnchor.get(anchor.trim().toUpperCase())");
  });
});

describe("Wave 3 · D-6 PartnerProductionWriteError fail-closed guard", () => {
  const prevWooUrl = process.env.WOOCOMMERCE_URL;

  beforeEach(() => {
    delete process.env.WOOCOMMERCE_URL;
  });

  afterEach(() => {
    if (prevWooUrl === undefined) delete process.env.WOOCOMMERCE_URL;
    else process.env.WOOCOMMERCE_URL = prevWooUrl;
  });

  it("throws PartnerProductionWriteError BEFORE payload validation or building when actor.partner targets Production", () => {
    process.env.WOOCOMMERCE_URL = "https://www.ccpatio.com";
    // Sub-floor price ($1) would trigger MakeFurniturePriceFloorError if payload building ran first.
    const subFloorParent = sampleParent({
      variations: [
        {
          sku: "FIN-OCN-CHR-36X36",
          regularPrice: 1,
          weightLb: 45,
          lengthIn: 36,
          widthIn: 36,
          heightIn: 32,
        },
      ],
    });
    expect(() =>
      buildSurgicalWooPayload(
        subFloorParent,
        { weightUnit: "lb", dimensionUnit: "in" },
        { actor: { partner: true } },
      ),
    ).toThrow(PartnerProductionWriteError);
  });

  it("allows partner actor on verified Staging and allows non-partner actor on Production", () => {
    process.env.WOOCOMMERCE_URL = "https://staging.primeview.com";
    const stagingBuilt = buildSurgicalWooPayload(
      sampleParent(),
      { weightUnit: "lb", dimensionUnit: "in" },
      { actor: { partner: true } },
    );
    expect(stagingBuilt.product).toBeDefined();

    process.env.WOOCOMMERCE_URL = "https://www.ccpatio.com";
    const staffBuilt = buildSurgicalWooPayload(
      sampleParent(),
      { weightUnit: "lb", dimensionUnit: "in" },
      { actor: { partner: false } },
    );
    expect(staffBuilt.product).toBeDefined();
  });

  it("pushSkuToWoo keeps partnerWooWriteBlockReason first and forwards partner actor to pushParentToWoo", () => {
    expect(
      partnerWooWriteBlockReason({
        activeHost: "www.ccpatio.com",
        requireVerifiedStaging: true,
      }),
    ).toBe(PARTNER_LIVE_PUSH_DENIED_MESSAGE);

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    const pushIdx = actions.indexOf("export async function pushSkuToWoo(");
    const nextExportIdx = actions.indexOf("export async function syncApprovedToWoo(", pushIdx);
    const body = actions.slice(pushIdx, nextExportIdx);
    const gateIdx = body.indexOf("partnerWooWriteBlockReason({");
    const pushCallIdx = body.indexOf("await pushParentToWoo(built.parent,");
    expect(gateIdx).toBeGreaterThan(0);
    expect(pushCallIdx).toBeGreaterThan(gateIdx);
    expect(body).toContain("actor: { partner: partnerActor }");
  });
});

describe("Wave 3 · Server-derived isPartnerPrincipal and O-5 copy", () => {
  it("getEcommercePortalAccess computes isPartnerPrincipal from session + effectiveRole and MasterCatalogClient consumes partnerUi", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    const fnStart = actions.indexOf("export async function getEcommercePortalAccess(");
    const fnBody = actions.slice(fnStart, fnStart + 1800);
    expect(fnBody).toContain("isPartnerPrincipal: boolean;");
    expect(fnBody).toContain("const isPartnerPrincipal = isPartnerSession({");
    expect(fnBody).toContain("isPartnerPrincipal,");

    expect(
      isPartnerSession({ email: ["yardi", "primeview.com"].join("@"), ghl_role: "partner_ecommerce" }),
    ).toBe(true);
    expect(
      isPartnerSession({ email: ["mia", "ccpatio.com"].join("@"), ghl_role: "partner_ecommerce" }),
    ).toBe(false);

    const client = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");
    expect(client).toContain("isPartnerPrincipal: boolean;");
    expect(client).toContain("const partnerUi = isPartnerLinkSession || portalAccess.isPartnerPrincipal;");
    expect(client).toContain("isPartnerLinkSession={partnerUi}");
    expect(client).toContain("canEditPrices={partnerUi ? false : initialCanEditPrices}");
    expect(client).toContain("partnerSession={partnerUi}");
  });

  it("O-5: removes literal staff email while keeping Limited to Mia opening and admin guidance", () => {
    const client = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");
    const auth = read("src/server/ecommerce/master-catalog-embed-auth.ts");
    const literalAdmin = ["rjg.cal", "gmail.com"].join("@");

    expect(client).not.toContain(literalAdmin);
    expect(auth).not.toContain(literalAdmin);
    expect(client).toContain("contact your CC Patio Hub administrator");
    expect(auth).toContain("contact your CC Patio Hub administrator");
    expect(client).toMatch(/Limited to Mia/i);
    expect(auth).toMatch(/Limited to Mia/i);
  });
});

describe("Wave 3 · O-8.5 Studio View 4/4 readiness label (D-2)", () => {
  it("shows Certified & Complete only at 4/4 and N of 4 checks complete below 4/4", () => {
    expect(
      studioReadinessLabel({ photo: true, netSizes: true, copyAndPrice: true, miaCertified: true }),
    ).toBe("Certified & Complete");
    expect(
      studioReadinessLabel({ photo: true, netSizes: true, copyAndPrice: false, miaCertified: true }),
    ).toBe("3 of 4 checks complete");
    expect(
      studioReadinessLabel({ photo: true, netSizes: false, copyAndPrice: false, miaCertified: true }),
    ).toBe("2 of 4 checks complete");
    expect(
      studioReadinessLabel({ photo: false, netSizes: false, copyAndPrice: false, miaCertified: false }),
    ).toBe("0 of 4 checks complete");
    expect(
      studioReadinessLabel(
        familyReadinessDots([{ photo: true, netSizes: true, copyAndPrice: false, miaCertified: true }]),
      ),
    ).toBe("3 of 4 checks complete");
  });

  it("renders studio readiness label in studioMode and preserves classic readinessLabel when studioMode=false", () => {
    const metaIncomplete: StudioCardMeta = {
      heroUrl: "https://cdn.ccpatio.invalid/ocean.jpg",
      netDims: '36"×36"×32"',
      startingMsrp: "$1,200",
      dots: { photo: true, netSizes: true, copyAndPrice: false, miaCertified: true },
      shipPill: "6–8 weeks in-house",
    };
    const metaComplete: StudioCardMeta = {
      ...metaIncomplete,
      dots: { photo: true, netSizes: true, copyAndPrice: true, miaCertified: true },
    };

    const studioIncompleteHtml = renderToStaticMarkup(
      React.createElement(WebsiteFamilyCards, {
        rows: [sampleFamilyRow({ miaApproved: true })],
        studioMode: true,
        studioMeta: () => metaIncomplete,
      }),
    );
    expect(studioIncompleteHtml).toContain("3 of 4 checks complete");
    expect(studioIncompleteHtml).not.toContain("Certified &amp; Complete");

    const studioCompleteHtml = renderToStaticMarkup(
      React.createElement(WebsiteFamilyCards, {
        rows: [sampleFamilyRow({ miaApproved: true })],
        studioMode: true,
        studioMeta: () => metaComplete,
      }),
    );
    expect(studioCompleteHtml).toContain("Certified &amp; Complete");

    const classicHtml = renderToStaticMarkup(
      React.createElement(WebsiteFamilyCards, {
        rows: [sampleFamilyRow({ miaApproved: true })],
        studioMode: false,
      }),
    );
    expect(classicHtml).toContain("Certified &amp; Complete");
  });
});

describe("Wave 3 · O-8.3 QC PDF shared EMAIL_RE", () => {
  it("shares one EMAIL_RE across all 4 checks and ignores @2x./@3x. retina asset names", () => {
    const src = read("scripts/qa/generate-phase-qc-pdf.ts");
    const match = src.match(/const EMAIL_RE = (\/.+\/[gimsuy]*);/);
    expect(match).not.toBeNull();
    const rx = new RegExp("[A-Za-z0-9._%+-]+@(?![23]x\\.)[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", "g");
    expect(match![1]).toBe(`/${rx.source}/g`);

    // Retina asset suffixes must not trigger false email leak alarms.
    expect("hero@2x.png and sofa@3x.webp and swatch@2x.jpg".match(rx)).toBeNull();
    // Actual email addresses still match.
    const sampleEmail = ["ops", "ccpatio.com"].join("@");
    expect(`Contact ${sampleEmail} or asset@2x.png`.match(rx)).toEqual([sampleEmail]);

    // Ensure the raw un-exempted email regex is no longer duplicated anywhere in the script.
    expect(src).not.toContain("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}");
    expect(src).toContain("new RegExp(EMAIL_RE.source)");
    expect(src).toContain("allBodies.match(EMAIL_RE)");
    expect(src).toContain("emailPattern: EMAIL_RE.source");
    expect(src).toContain("html.match(EMAIL_RE)");
  });
});

describe("Wave 3 · N-4 Admin-only confirm-gated Tenjam button", () => {
  const studioDeps = {
    loadRules: async () => ({ status: "ready" as const, rules: [], index: new Map() }),
    loadVendorRows: async () => [
      { globalSku: "3P-TJM-1", vendorName: "Tenjam Baja Furniture" },
      { globalSku: "3P-TJM-2", vendorName: "tenjam baja furniture" },
      { globalSku: "3P-TJM-3", vendorName: "Tenjam" },
    ],
    env: { CATALOG_PUBLISH_MODE: "log", WOO_CATALOG_PUBLISH_MODE: "log" },
  };

  it("getLeadTimeStudioView sets isAdmin=true only for internal admins and keeps canEdit=(!partner && (approver || admin))", async () => {
    const adminActor = { email: ["rjg.cal", "gmail.com"].join("@"), ghl_role: "SuperAdmin" };
    const approverOnlyActor = { email: ["mia", "ccpatio.com"].join("@"), ghl_role: null };
    const partnerActor = { email: ["agency", "primeview.com"].join("@"), ghl_role: "partner_ecommerce" };

    expect(leadTimeEditAccess(adminActor)).toMatchObject({ canEdit: true, isAdmin: true, partner: false });
    expect(leadTimeEditAccess(approverOnlyActor)).toMatchObject({ canEdit: true, isAdmin: false, partner: false });
    expect(leadTimeEditAccess(partnerActor)).toMatchObject({ canEdit: false, isAdmin: false, partner: true });

    const adminView = await getLeadTimeStudioView(adminActor, studioDeps);
    expect(adminView.status).toBe(200);
    expect(adminView.body).toMatchObject({
      ok: true,
      canEdit: true,
      isAdmin: true,
      pendingVendorRenameCount: 2,
    });

    const approverView = await getLeadTimeStudioView(approverOnlyActor, studioDeps);
    expect(approverView.body).toMatchObject({
      ok: true,
      canEdit: true,
      isAdmin: false,
      pendingVendorRenameCount: null,
    });

    const partnerView = await getLeadTimeStudioView(partnerActor, studioDeps);
    expect(partnerView.body).toMatchObject({
      ok: true,
      canEdit: false,
      isAdmin: false,
      pendingVendorRenameCount: null,
    });
  });

  it("LeadTimeStudioModal hides Tenjam button for non-admins and confirm-gates + toasts for admins", async () => {
    installDom();
    leadTimeMocks.normalizeCalls = [];

    // 1. Non-admin approver: button must NOT render.
    leadTimeMocks.studioView = {
      ...leadTimeMocks.studioView,
      canEdit: true,
      isAdmin: false,
      pendingVendorRenameCount: null,
    };
    const nonAdmin = render(
      React.createElement(LeadTimeStudioModal, {
        open: true,
        onClose: () => undefined,
        embedToken: "tok-approver",
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(nonAdmin.queryByTestId("lead-time-unify-tenjam")).toBeNull();
    nonAdmin.unmount();

    // 2. Admin: button renders, confirm cancel aborts, confirm accept calls action + toasts count.
    leadTimeMocks.studioView = {
      ...leadTimeMocks.studioView,
      canEdit: true,
      isAdmin: true,
      pendingVendorRenameCount: 4,
    };
    const toasts: string[] = [];
    const confirmSpy = vi.spyOn(window, "confirm");
    const adminRender = render(
      React.createElement(LeadTimeStudioModal, {
        open: true,
        onClose: () => undefined,
        embedToken: "tok-admin",
        onToast: (m) => toasts.push(m),
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    const btn = adminRender.getByTestId("lead-time-unify-tenjam");
    expect(btn.textContent).toContain("Unify vendor name to Tenjam");

    confirmSpy.mockReturnValueOnce(false);
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
    });
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("4 vendor row(s)"));
    expect(leadTimeMocks.normalizeCalls).toEqual([]);

    confirmSpy.mockReturnValueOnce(true);
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(leadTimeMocks.normalizeCalls).toEqual(["tok-admin"]);
    expect(toasts.at(-1)).toContain("Brand names updated.");
    expect(toasts.at(-1)).toContain("3 changed");
    confirmSpy.mockRestore();
  });
});
