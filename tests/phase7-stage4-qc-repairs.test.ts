/**
 * Phase 7 Stage 4 (adversarial QC) — regression tests for every repair made on top of the builder's
 * Phase 7 work. Pure / static only: no network, no live database, no Woo / WordPress calls.
 *
 *   R1  Woo push resolves the vendor from `thirdParty.vendorName` (vendor rules + 3P default apply).
 *   R2  A holding row needs curated copy (Copy ✓) before it can be promoted on a live push.
 *   R3  Public feeds publish `phase_1` rows only; a certified + pushed holding row waits for promotion.
 *   R4  "Tenjam Baja Furniture" spelled with no spaces / odd punctuation still prints "Tenjam".
 *   R5  Migration 0101 names every CHECK constraint like the Drizzle model.
 *   R6  The 3D texture guard never wraps a host twice, even after a third-party re-wrap.
 *   R7  The plugin's owner switches are autoloaded (no extra query per front-end request).
 *   R8  llms.txt keeps the "$" currency sign on prices.
 *   R9  `family_sku` lead-time rules apply in the public feeds (Merchant XML, JSON-LD, llms-full).
 *   R10 The 1-click website sync never echoes the push path's raw error text.
 *   R11 Product JSON-LD carries a BreadcrumbList (asserted in the R3 promotion test).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  familyRuleSkuAmong,
  indexLeadTimeRules,
  type LeadTimeRule,
} from "../src/server/ecommerce/lead-time-rules-pure";
import { LEAD_TIME_COPY, syncLeadTimesToWoo } from "../src/server/ecommerce/lead-time-studio";
import {
  applyCertifiedHoldingPromotion,
  evaluateParentWooPublishGate,
  isCertifiedHoldingPromotable,
  type PublishGateListingRow,
} from "../src/server/ecommerce/woo-parent-publish-gate-pure";
import {
  buildJsonLdForWooProduct,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildMerchantXml,
  buildPublicCatalogView,
  isCertifiedPushedHolding,
  publicFeedPath,
  type PublicCatalogRow,
} from "../src/server/seo/public-catalog-feeds";
import { normalizePublicVendorBrandName, vendorRuleKey } from "../src/server/seo/public-vendor-brand";
import { buildCcpatioHubShippingPhp } from "../src/server/shipping/woo-shipping-plugin-zip";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const PUBLIC_IMG = "https://www.ccpatio.com/wp-content/uploads/2026/01/chair.jpg";

function feedRow(over: Partial<PublicCatalogRow> = {}): PublicCatalogRow {
  return {
    globalSku: "FIN-QCA-CHR-36X36",
    wooSku: null,
    productName: "Ironwood Lounge Chair",
    storefrontDisplayTitle: null,
    slug: "ironwood-lounge-chair",
    productUrl: null,
    collectionLabel: "Ironwood",
    aluminumMsrp: "1200.00",
    launchPhase: "phase_1",
    marketingDescription: "A solid chair for the patio.",
    seoDescription: null,
    galleryImageUrls: [],
    faqs: [],
    videoUrl: null,
    isActive: true,
    archivedAt: null,
    wooProductId: "30001",
    vendorName: null,
    fgcImageUrl: PUBLIC_IMG,
    legacyLength: null,
    legacyDepth: null,
    legacyHeight: null,
    legacyWeight: null,
    overallWidthIn: "36",
    overallDepthIn: "34",
    overallHeightIn: "30",
    diameterIn: null,
    netWeightLbs: "55",
    shipLengthIn: "40",
    shipWidthIn: "40",
    shipHeightIn: "34",
    shipWeightLb: "75",
    freightAutoDerived: true,
    ...over,
  };
}

function gateRow(over: Partial<PublishGateListingRow> = {}): PublishGateListingRow {
  return {
    globalSku: "FIN-QCA-SOFA",
    archivedAt: null,
    launchPhase: "later",
    isActive: true,
    miaApprovalStatus: null,
    miaPhase1ApprovedAttr: null,
    netLengthIn: 80,
    netWidthIn: 80,
    netDepthIn: 36,
    netHeightIn: 30,
    retailPrice: 2400,
    heroImageUrl: "https://www.ccpatio.com/wp-content/uploads/2026/01/sofa.jpg",
    variationLabel: null,
    hasCuratedCopy: true,
    ...over,
  };
}

const rule = (over: Partial<LeadTimeRule>): LeadTimeRule => ({
  scopeType: "family_sku",
  scopeKey: "FIN-QCA-CHR-36X36",
  minBusinessDays: 12,
  maxBusinessDays: 14,
  customerLabel: "Ships in about 3 weeks",
  syncToWoo: true,
  ...over,
});

describe("Stage 4 R1 · Woo push reads the vendor from thirdParty.vendorName", () => {
  it("buildHubParentForFamilyPush passes seed.thirdParty?.vendorName (not a non-existent top-level field)", () => {
    const src = read("src/app/embed/admin/master-catalog/actions.ts").replace(/\r\n/g, "\n");
    const start = src.indexOf("leadTimeMeta: await (async () => {");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, src.indexOf("})(),", start));
    expect(block).toContain("vendorName: seed.thirdParty?.vendorName ?? null,");
    expect(block).not.toMatch(/\(seed as \{ vendorName/);
    // EcommerceListing really has no top-level vendorName (the vendor lives on thirdParty).
    const iface = src.slice(src.indexOf("export interface EcommerceListing {"), src.indexOf("export interface EcommerceRosterGap"));
    expect(iface).toMatch(/thirdParty: \{\n\s+vendorName: string \| null;/);
    expect(iface).not.toMatch(/\n  vendorName\??:/);
  });
});

describe("Stage 4 R2 · Copy ✓ is required before a holding row is promoted", () => {
  const approved = new Map([["FIN-QCA-SOFA", "approved"]]);

  it("no curated copy (or unknown) never promotes; with copy it does", () => {
    const blocked = new Set<string>();
    expect(isCertifiedHoldingPromotable(gateRow({ hasCuratedCopy: false }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow({ hasCuratedCopy: undefined }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow(), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(true);
    const gate = evaluateParentWooPublishGate(
      applyCertifiedHoldingPromotion([gateRow({ hasCuratedCopy: false })], { miaApprovalColumnBySku: approved, blockedSkus: blocked }),
    );
    expect(gate.canPublish).toBe(false);
    expect(gate.promotedHoldingSkus ?? []).toEqual([]);
  });

  it("an existing phase_1 row is not affected by the copy flag (no new gate on live products)", () => {
    const live = gateRow({ launchPhase: "phase_1", miaApprovalStatus: "approved", hasCuratedCopy: false });
    expect(evaluateParentWooPublishGate([live]).canPublish).toBe(true);
  });

  it("the family push sets hasCuratedCopy from the listing's marketing / SEO copy", () => {
    const src = read("src/app/embed/admin/master-catalog/actions.ts").replace(/\r\n/g, "\n");
    expect(src).toMatch(/hasCuratedCopy: Boolean\(\n\s+l\.marketingDescription\?\.trim\(\) \|\| \(l as \{ seoDescription\?: string \| null \}\)\.seoDescription\?\.trim\(\),/);
  });
});

describe("Stage 4 R3 · public feeds publish phase_1 only", () => {
  const holdingPushed = feedRow({
    globalSku: "FIN-QCA-HLD-72X12",
    slug: "qca-holding",
    launchPhase: "later",
    miaApprovalStatus: "approved",
    wooProductId: "30099",
    wooSyncStatus: "success",
    wooSyncedAt: "2026-12-09T00:00:00Z",
  });

  it("a Mia-approved holding row with a Woo id and an old channel_sync success stays out of every feed", () => {
    expect(isCertifiedPushedHolding(holdingPushed)).toBe(true);
    expect(publicFeedPath(holdingPushed)).toBeNull();
    const v = buildPublicCatalogView([holdingPushed], new Set());
    expect(v.items).toHaveLength(0);
    expect(v.excluded).toEqual([{ sku: "FIN-QCA-HLD-72X12", reason: "not_sold_online" }]);
    expect(buildMerchantXml(v.items)).not.toContain("FIN-QCA-HLD-72X12");
    expect(buildLlmsTxt(v.items)).not.toContain("qca-holding");
    expect(buildLlmsFullTxt(v.items)).not.toContain("qca-holding");
    expect(buildJsonLdForWooProduct(v.items, 30099)).toBeNull();
  });

  it("after promotion to phase_1 the same row publishes with a BreadcrumbList and the CC Patio brand", () => {
    const v = buildPublicCatalogView([{ ...holdingPushed, launchPhase: "phase_1" }], new Set());
    expect(v.items.map((i) => i.sku)).toEqual(["FIN-QCA-HLD-72X12"]);
    expect(v.items[0]?.brand).toBe("CC Patio");
    const graph = JSON.stringify(buildJsonLdForWooProduct(v.items, 30099));
    expect(graph).toContain('"BreadcrumbList"');
    expect(graph).toContain('"name":"CC Patio"');
  });

  it("the feed module no longer has a certified-holding publish branch", () => {
    const src = read("src/server/seo/public-catalog-feeds.ts");
    expect(src).not.toContain('"certified_pushed"');
    expect(src).toContain('return isPhase1Launch(row.launchPhase) ? "live_on_website" : null;');
  });
});

describe("Stage 4 R4 · Tenjam brand normalisation, any spacing", () => {
  it.each([
    "Tenjam Baja Furniture",
    "TENJAM  baja   furniture",
    "TenjamBaja Furniture",
    "tenjambajafurniture",
    "Tenjam_Baja Furniture",
    "Tenjam-Baja Furniture Co.",
    "Tenjam.",
    "\u00a0Tenjam\u00a0Baja\u00a0",
  ])("%j → Tenjam", (raw) => {
    expect(normalizePublicVendorBrandName(raw)).toBe("Tenjam");
    expect(vendorRuleKey(raw)).toBe("tenjam");
  });

  it("other brands are left alone", () => {
    expect(normalizePublicVendorBrandName("Tenjamin Outdoor")).toBe("Tenjamin Outdoor");
    expect(normalizePublicVendorBrandName("  Brown  Jordan ")).toBe("Brown Jordan");
    expect(normalizePublicVendorBrandName(null)).toBe("");
  });
});

describe("Stage 4 R5 · migration 0101 constraint names match the Drizzle model", () => {
  const sql = read("src/server/db/migrations/0101_catalog_lead_time_rules.sql");
  const schema = read("src/server/db/schema.ts");

  it.each([
    "catalog_lead_time_rules_scope_type_check",
    "catalog_lead_time_rules_min_business_days_check",
    "catalog_lead_time_rules_max_business_days_check",
    "catalog_lead_time_rules_scope_uidx",
  ])("%s is named in both", (name) => {
    expect(sql).toContain(`CONSTRAINT "${name}"`);
    expect(schema).toContain(`"${name}"`);
  });

  it("no unnamed inline CHECK remains (Postgres would auto-name the two-column one)", () => {
    const createBody = sql.slice(sql.indexOf("CREATE TABLE"), sql.indexOf(");--> statement-breakpoint"));
    for (const line of createBody.split("\n")) {
      if (/\bCHECK\b/.test(line) && !/^\s*--/.test(line)) expect(line).toMatch(/^\s+CONSTRAINT "catalog_lead_time_rules_[a-z_]+_check" CHECK /);
    }
    expect(sql).not.toMatch(/\b(GRANT|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/);
    expect(sql).not.toContain("\r");
  });
});

/* ------------------------------------------------------------------ plugin v1.8.23 */

const php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "stage4-test" });

/** JS of the texture guard (PHP single-quoted concatenation → plain JS). */
function guardJs(): string {
  const start = php.indexOf("echo '<script id=\"ccpatio-w3d-apply-texture-guard\"");
  const endMarker = "'})();</script>'";
  const end = php.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  const chunk = php.slice(start, end + endMarker.length);
  const parts: string[] = [];
  const re = /'((?:[^'\\]|\\.)*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk))) parts.push(m[1]!.replace(/\\(['\\])/g, "$1"));
  return parts.join("").replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
}

type Fn = ((...args: unknown[]) => unknown) & { __ccApplyTexGuard?: boolean };

describe("Stage 4 R6 · texture guard never double-wraps", () => {
  it("a later third-party re-wrap is not wrapped again on the next install tick; dedupe still holds; applySwatchTexture is left unwrapped", () => {
    const calls: string[] = [];
    const swatchCalls: string[] = [];
    const intervals: Array<() => void> = [];
    const raf: Array<() => void> = [];
    const swatchApply: Fn = (_v: unknown, url: unknown, slot: unknown) => {
      swatchCalls.push(`${String(slot)}:${String(url)}`);
      return true;
    };
    const W: { applyTexture: Fn; applySwatchTexture: Fn } = {
      applyTexture: (_m: unknown, url: unknown, mapProp: unknown) => {
        calls.push(`${String(mapProp)}:${String(url)}`);
        return true;
      },
      applySwatchTexture: swatchApply,
    };
    const win: Record<string, unknown> = {
      W3DViewer: W,
      requestAnimationFrame: (f: () => void) => raf.push(f),
      addEventListener: () => undefined,
    };
    const doc = { addEventListener: () => undefined };
    const run = new Function("window", "document", "setInterval", "clearInterval", "setTimeout", guardJs());
    run(win, doc, (f: () => void) => intervals.push(f), () => undefined, (f: () => void) => raf.push(f));
    expect(W.applyTexture.__ccApplyTexGuard).toBe(true);
    expect(W.applySwatchTexture).toBe(swatchApply);

    // A theme / legacy guard wraps the (already guarded) function afterwards, without our marker.
    const inner = W.applyTexture;
    let outerCalls = 0;
    const outer: Fn = function (this: unknown, ...args: unknown[]) {
      outerCalls += 1;
      return inner.apply(this, args);
    };
    W.applyTexture = outer;
    for (let i = 0; i < 5; i++) intervals.forEach((f) => f());
    expect(W.applyTexture).toBe(outer); // never re-wrapped (before the fix: guard(outer(guard(orig))))
    expect(W.applySwatchTexture).toBe(swatchApply); // install ticks never wrap the swatch apply

    const material = {};
    for (let i = 0; i < 4; i++) W.applyTexture(material, "https://x.invalid/a.jpg", "map");
    expect(outerCalls).toBe(4);
    expect(calls).toEqual(["map:https://x.invalid/a.jpg"]);
    W.applyTexture(material, "https://x.invalid/b.jpg", "map");
    expect(calls).toEqual(["map:https://x.invalid/a.jpg", "map:https://x.invalid/b.jpg"]);
    raf.splice(0).forEach((f) => f());
    W.applyTexture(material, "https://x.invalid/a.jpg", "map");
    expect(calls).toHaveLength(3);

    // Every swatch apply reaches the viewer, even identical ones inside one frame.
    const viewer = {};
    for (let i = 0; i < 4; i++) W.applySwatchTexture(viewer, "https://x.invalid/a.jpg", "cushion");
    expect(swatchCalls).toHaveLength(4);
  });

  it("the host marker is non-enumerable when possible and the legacy guard is untouched", () => {
    expect(php).toContain('var mk="__ccApplyTexGuardOn_"+name;');
    expect(php).toContain("Object.defineProperty(host,mk,{value:true,configurable:true})");
    expect(php).toContain("function ccpatio_hub_legacy_w3d_swatch_guard()");
  });
});

describe("Stage 4 R7 · owner switches are autoloaded", () => {
  it("the two v1.8.23 options are saved without autoload=false", () => {
    expect(php).toContain("update_option( 'ccpatio_hub_jsonld_live', ! empty( $_POST['ccpatio_hub_jsonld_live'] ) ? '1' : '0' );");
    expect(php).toContain("update_option( 'ccpatio_hub_llms_proxy', ! empty( $_POST['ccpatio_hub_llms_proxy'] ) ? '1' : '0' );");
    expect(php).not.toMatch(/update_option\( 'ccpatio_hub_(jsonld_live|llms_proxy)',[^\n]*, false \);/);
  });
});

describe("Stage 4 R8 · llms.txt keeps the dollar sign", () => {
  it("prices print as $1200.00", () => {
    const items = buildPublicCatalogView([feedRow()], new Set()).items;
    expect(buildLlmsTxt(items)).toContain("): CC Patio, $1200.00, Built to order in 6–8 weeks");
  });
});

describe("Stage 4 R9 · family_sku rules apply in the public feeds", () => {
  const anchor = feedRow({ globalSku: "FIN-QCA-CHR-36X36", wooSku: "FIN-QCA-CHR-36X36", slug: "qca-chair" });
  const sibling = feedRow({ globalSku: "FIN-QCA-CHR-48X36", wooSku: "FIN-QCA-CHR-48X36", slug: "qca-chair" });
  const other = feedRow({ globalSku: "FIN-QCB-TBL-60", wooSku: "FIN-QCB-TBL-60", slug: "qcb-table", wooProductId: "30002" });

  it("familyRuleSkuAmong finds the member that carries the family rule (and -PARENT normalises)", () => {
    const idx = indexLeadTimeRules([rule({ scopeKey: "FIN-QCA-CHR-36X36-PARENT" })]);
    expect(familyRuleSkuAmong(["FIN-QCA-CHR-48X36", "fin-qca-chr-36x36"], idx)).toBe("FIN-QCA-CHR-36X36");
    expect(familyRuleSkuAmong(["FIN-QCB-TBL-60"], idx)).toBeNull();
    expect(familyRuleSkuAmong([], idx)).toBeNull();
  });

  it("every member of the Woo parent gets the family window; other parents keep the default", () => {
    const v = buildPublicCatalogView([anchor, sibling, other], new Set(), indexLeadTimeRules([rule({})]));
    const bySku = new Map(v.items.map((i) => [i.sku, i.leadTime]));
    expect(bySku.get("FIN-QCA-CHR-36X36")).toMatchObject({ minBusinessDays: 12, maxBusinessDays: 14 });
    expect(bySku.get("FIN-QCA-CHR-48X36")).toMatchObject({ minBusinessDays: 12, maxBusinessDays: 14 });
    expect(bySku.get("FIN-QCB-TBL-60")).toMatchObject({ minBusinessDays: 30, maxBusinessDays: 40 });
    const xml = buildMerchantXml(v.items);
    expect(xml.match(/<g:min_handling_time>12<\/g:min_handling_time>/g)).toHaveLength(2);
    expect(JSON.stringify(buildJsonLdForWooProduct(v.items, 30001))).toContain('"minValue":12');
    expect(buildLlmsFullTxt(v.items)).toContain("Build and ship time: Ships in about 3 weeks (12–14 business days)");
  });

  it("a global_sku rule still wins over the family rule", () => {
    const v = buildPublicCatalogView(
      [anchor, sibling],
      new Set(),
      indexLeadTimeRules([
        rule({}),
        rule({ scopeType: "global_sku", scopeKey: "FIN-QCA-CHR-48X36", minBusinessDays: 5, maxBusinessDays: 6, customerLabel: "Ships in about a week" }),
      ]),
    );
    const bySku = new Map(v.items.map((i) => [i.sku, i.leadTime]));
    expect(bySku.get("FIN-QCA-CHR-48X36")).toMatchObject({ minBusinessDays: 5, maxBusinessDays: 6 });
    expect(bySku.get("FIN-QCA-CHR-36X36")).toMatchObject({ minBusinessDays: 12, maxBusinessDays: 14 });
  });
});

describe("Stage 4 R10 · website sync never echoes raw push errors", () => {
  it("a failed push answers the plain sync-failed copy", async () => {
    const res = await syncLeadTimesToWoo(
      { email: "qa-approver@ccpatio.invalid", ghl_role: "SuperAdmin" },
      { skus: ["FIN-QCA-CHR-36X36"] },
      {
        env: { CATALOG_PUBLISH_MODE: "live", WOO_CATALOG_PUBLISH_MODE: "live" },
        pushSku: async () => ({ ok: false, error: "WooCommerce REST 500: upstream stack trace at /var/www/secret" }),
      },
    );
    // Injected env + injected push: no real lock is lifted and nothing leaves the process.
    expect(res.status).toBe(200);
    const body = res.body as { results: Array<{ error?: string }> };
    expect(body.results[0]?.error).toBe(LEAD_TIME_COPY.syncFailed);
    expect(JSON.stringify(body)).not.toContain("upstream");
  });

  it("the studio core maps every failed result to LEAD_TIME_COPY.syncFailed", () => {
    const src = read("src/server/ecommerce/lead-time-studio.ts");
    expect(src).toContain("...(r.ok ? {} : { error: LEAD_TIME_COPY.syncFailed })");
    expect(src).not.toContain('r.error ?? "Push failed"');
  });
});
