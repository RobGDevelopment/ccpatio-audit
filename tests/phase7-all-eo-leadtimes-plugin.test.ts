/**
 * Phase 7 — all-EO lead times, Tenjam brand unification, strict live feed gate, certified holding
 * promotion and WordPress plugin v1.8.23. Pure / static tests only: no network, no live database.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEAD_TIMES,
  formatBusinessDays,
  indexLeadTimeRules,
  leadTimeLabelProblem,
  normalizeLeadTimeScopeKey,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  validateLeadTimeRuleInput,
  wooLeadTimeMeta,
  type LeadTimeRule,
} from "../src/server/ecommerce/lead-time-rules-pure";
import {
  isLeadTimeSchemaDrift,
  loadLeadTimeRules,
  resetLeadTimeProbeCacheForTests,
  resolveLeadTimeMetaForPush,
  upsertLeadTimeRule,
} from "../src/server/ecommerce/lead-time-service";
import {
  getLeadTimeStudioView,
  leadTimeEditAccess,
  normalizeCatalogVendorNames,
  planVendorNameNormalization,
  saveLeadTimeRule,
  syncLeadTimesToWoo,
} from "../src/server/ecommerce/lead-time-studio";
import {
  applyCertifiedHoldingPromotion,
  evaluateParentWooPublishGate,
  holdingSkusToPromoteAfterPush,
  isCertifiedHoldingPromotable,
  type PublishGateListingRow,
} from "../src/server/ecommerce/woo-parent-publish-gate-pure";
import {
  buildJsonLdForWooProduct,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildMerchantXml,
  buildPublicCatalogView,
  FEED_EXCLUSION_REASON_COPY,
  isCertifiedPushedHolding,
  merchantHandlingDays,
  type PublicCatalogRow,
} from "../src/server/seo/public-catalog-feeds";
import { normalizePublicVendorBrandName, TENJAM_PUBLIC_BRAND } from "../src/server/seo/public-vendor-brand";
import { BANNED_STAFF_UI_JARGON, M_COPY } from "../src/lib/m/m-copy";
import { buildSurgicalWooPayload, type HubParentInput } from "../src/server/woocommerce/woo-catalog-sync";
import {
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV1823AllEoBridge,
  hubShippingZipContainsPhp,
} from "../src/server/shipping/woo-shipping-plugin-zip";
import * as clientVersion from "../src/server/shipping/hub-shipping-plugin-version";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function listFiles(rel: string): string[] {
  const abs = join(ROOT, rel);
  const out: string[] = [];
  for (const name of readdirSync(abs)) {
    const child = join(rel, name).replace(/\\/g, "/");
    if (statSync(join(ROOT, child)).isDirectory()) out.push(...listFiles(child));
    else if (/\.(ts|tsx)$/.test(name)) out.push(child);
  }
  return out;
}

const PUBLIC_IMG = "https://www.ccpatio.com/wp-content/uploads/2026/01/chair.jpg";

function row(over: Partial<PublicCatalogRow> = {}): PublicCatalogRow {
  return {
    globalSku: "FIN-TST-CHR-36X36",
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

const view = (rows: PublicCatalogRow[], rules: LeadTimeRule[] = []) =>
  buildPublicCatalogView(rows, new Set(), indexLeadTimeRules(rules));

const tenjamRow = row({
  globalSku: "3P-TJM-BAJA-SOFA",
  productName: "Baja Sofa",
  slug: "baja-sofa",
  wooProductId: "40100",
  vendorName: "Tenjam Baja Furniture",
});

/* ---------------------------------------------------------------- migration 0101 + schema */

describe("Phase 7 · migration 0101, journal and Drizzle model", () => {
  const sql = read("src/server/db/migrations/0101_catalog_lead_time_rules.sql");
  const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
    entries: Array<{ idx: number; when: number; tag: string; breakpoints: boolean }>;
  };

  it("is additive, LF, RLS-on, revoked, and carries no DML / GRANT / DROP", () => {
    expect(sql).not.toContain("\r");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "catalog_lead_time_rules"/);
    expect(sql).toMatch(/ALTER TABLE "catalog_lead_time_rules" ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON (?:TABLE )?"catalog_lead_time_rules" FROM PUBLIC/);
    expect(sql).toMatch(/UNIQUE \("scope_type", "scope_key"\)/);
    expect(sql).toMatch(/CHECK \("scope_type" IN \('origin_default', 'vendor', 'family_sku', 'global_sku'\)\)/);
    expect(sql).toMatch(/"max_business_days" >= "min_business_days"/);
    const code = sql.replace(/--[^\n]*\n/g, "\n");
    expect(code).not.toMatch(/\b(GRANT|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
  });

  it("is journaled as idx 103 with a strictly later timestamp", () => {
    const last = journal.entries[journal.entries.length - 1]!;
    const prev = journal.entries[journal.entries.length - 2]!;
    expect(last).toMatchObject({ idx: 103, tag: "0101_catalog_lead_time_rules", breakpoints: true });
    expect(prev.tag).toBe("0100_all_eo_attribution_shadow_log");
    expect(last.when).toBeGreaterThan(prev.when);
  });

  it("the Drizzle model enables RLS and mirrors the unique + check constraints", () => {
    const schema = read("src/server/db/schema.ts");
    const start = schema.indexOf('export const catalog_lead_time_rules = pgTable(');
    expect(start).toBeGreaterThan(-1);
    const block = schema.slice(start, schema.indexOf(".enableRLS()", start) + 12);
    expect(block).toContain('unique("catalog_lead_time_rules_scope_uidx").on(table.scope_type, table.scope_key)');
    expect(block).toContain("catalog_lead_time_rules_max_business_days_check");
    expect(block.endsWith(".enableRLS()")).toBe(true);
  });
});

/* ---------------------------------------------------------------- 42P01 fallback */

function driftDb(code = "42P01") {
  const fail = () => {
    const err = Object.assign(new Error(`relation "catalog_lead_time_rules" does not exist`), { code });
    const chain: Record<string, unknown> = {};
    for (const k of ["from", "where", "orderBy", "values", "onConflictDoUpdate"]) chain[k] = () => chain;
    chain.limit = () => Promise.reject(err);
    chain.then = (_ok: unknown, bad: (e: unknown) => unknown) => Promise.reject(err).then(undefined, bad);
    return chain;
  };
  return { select: fail, insert: fail } as never;
}

describe("Phase 7 · lead-time store before 0101 is applied (42P01)", () => {
  it("loads defaults-only with status pending_migration and never throws", async () => {
    resetLeadTimeProbeCacheForTests();
    const loaded = await loadLeadTimeRules(driftDb());
    expect(loaded.status).toBe("pending_migration");
    expect(loaded.rules).toEqual([]);
    expect(isLeadTimeSchemaDrift({ code: "42P01" })).toBe(true);
  });

  it("writes answer pending_migration (the studio maps it to HTTP 503)", async () => {
    resetLeadTimeProbeCacheForTests();
    const res = await upsertLeadTimeRule(
      { scopeType: "global_sku", scopeKey: "FIN-TST-CHR-36X36", minBusinessDays: 10, maxBusinessDays: 12, customerLabel: "Ships soon", syncToWoo: true },
      "ops@example.invalid",
      driftDb(),
    );
    expect(res).toEqual({ ok: false, status: "pending_migration" });
    const studio = await saveLeadTimeRule(
      { email: "ops@example.invalid", ghl_role: "SuperAdmin" },
      { scopeType: "global_sku", scopeKey: "FIN-TST-CHR-36X36", minBusinessDays: 10, maxBusinessDays: 12, customerLabel: "Ships soon" },
      { upsert: async () => ({ ok: false, status: "pending_migration" }), audit: async () => undefined, bustCache: async () => undefined },
    );
    expect(studio.status).toBe(503);
    expect(studio.body).toMatchObject({ ok: false, code: "pending_migration" });
    resetLeadTimeProbeCacheForTests();
  });

  it("push-time meta falls back to the origin default when the store is unreadable", async () => {
    const meta = await resolveLeadTimeMetaForPush(
      { globalSku: "FIN-TST-CHR-36X36" },
      { loadRules: async () => { throw new Error("down"); } },
    );
    expect(meta).toEqual({
      _ccpatio_lead_time_label: "Built to order in 6–8 weeks",
      _ccpatio_min_handling_days: "30",
      _ccpatio_max_handling_days: "40",
      _ccpatio_origin_kind: "in_house",
    });
  });
});

/* ---------------------------------------------------------------- lead-time rules */

describe("Phase 7 · lead-time defaults, precedence and validation", () => {
  const rules: LeadTimeRule[] = [
    { scopeType: "origin_default", scopeKey: "in_house", minBusinessDays: 32, maxBusinessDays: 42, customerLabel: "Built to order in about 7–8 weeks", syncToWoo: true },
    { scopeType: "vendor", scopeKey: "tenjam", minBusinessDays: 15, maxBusinessDays: 18, customerLabel: "Ships in 3–4 weeks", syncToWoo: true },
    { scopeType: "family_sku", scopeKey: "FIN-OCN-SID", minBusinessDays: 25, maxBusinessDays: 30, customerLabel: "Built to order in 5–6 weeks", syncToWoo: true },
    { scopeType: "global_sku", scopeKey: "FIN-OCN-SID-TAB-36X36", minBusinessDays: 12, maxBusinessDays: 14, customerLabel: "Ships in about 3 weeks", syncToWoo: true },
  ];
  const index = indexLeadTimeRules(rules);

  it("defaults: in-house 30–40 'Built to order in 6–8 weeks', third-party 20 'Ships in 20 business days'", () => {
    expect(DEFAULT_LEAD_TIMES.in_house).toMatchObject({ minBusinessDays: 30, maxBusinessDays: 40, customerLabel: "Built to order in 6–8 weeks" });
    expect(DEFAULT_LEAD_TIMES.third_party).toMatchObject({ minBusinessDays: 20, maxBusinessDays: 20, customerLabel: "Ships in 20 business days" });
    expect(formatBusinessDays(DEFAULT_LEAD_TIMES.in_house)).toBe("30–40 business days");
    expect(formatBusinessDays(DEFAULT_LEAD_TIMES.third_party)).toBe("20 business days");
    expect(resolveLeadTime({ globalSku: "FIN-ANY-1", originKind: "in_house" }, []).source).toBe("default");
  });

  it("precedence is global_sku → family_sku → vendor → origin_default", () => {
    expect(resolveLeadTime({ globalSku: "FIN-OCN-SID-TAB-36X36", familySku: "FIN-OCN-SID", originKind: "in_house" }, index)).toMatchObject({ source: "global_sku", minBusinessDays: 12 });
    expect(resolveLeadTime({ globalSku: "FIN-OCN-SID-TAB-48X48", familySku: "FIN-OCN-SID", originKind: "in_house" }, index)).toMatchObject({ source: "family_sku", minBusinessDays: 25 });
    expect(resolveLeadTime({ globalSku: "3P-TJM-1", vendorName: "Tenjam Baja Furniture", originKind: "third_party" }, index)).toMatchObject({ source: "vendor", minBusinessDays: 15 });
    expect(resolveLeadTime({ globalSku: "FIN-ZZZ-1", originKind: "in_house" }, index)).toMatchObject({ source: "origin_default", minBusinessDays: 32 });
    expect(resolveLeadTime({ globalSku: "3P-OTHER-1", vendorName: "Other", originKind: "third_party" }, index)).toMatchObject({ source: "default", minBusinessDays: 20 });
  });

  it("normalizes scope keys (vendor → Tenjam key, family -PARENT stripped, origin aliases)", () => {
    expect(normalizeLeadTimeScopeKey("vendor", "Tenjam Baja Furniture")).toBe("tenjam");
    expect(normalizeLeadTimeScopeKey("family_sku", "fin-ocn-sid-parent")).toBe("FIN-OCN-SID");
    expect(normalizeLeadTimeScopeKey("origin_default", "3P")).toBe("third_party");
    expect(normalizeLeadTimeScopeKey("origin_default", "nonsense")).toBe("");
  });

  it("rejects bad input and any banned internal brand term in the shopper label", () => {
    expect(validateLeadTimeRuleInput({ scopeType: "global_sku", scopeKey: "FIN-A-1", minBusinessDays: 40, maxBusinessDays: 30, customerLabel: "x" }).ok).toBe(false);
    expect(validateLeadTimeRuleInput({ scopeType: "global_sku", scopeKey: "FIN-A-1", minBusinessDays: 0, maxBusinessDays: 3, customerLabel: "x" }).ok).toBe(false);
    expect(validateLeadTimeRuleInput({ scopeType: "global_sku", scopeKey: "FIN-A-1", minBusinessDays: 1, maxBusinessDays: 181, customerLabel: "x" }).ok).toBe(false);
    expect(validateLeadTimeRuleInput({ scopeType: "bogus", scopeKey: "FIN-A-1", minBusinessDays: 1, maxBusinessDays: 3, customerLabel: "x" }).ok).toBe(false);
    expect(leadTimeLabelProblem("Built by Anvil in 6 weeks")).not.toBeNull();
    expect(leadTimeLabelProblem("GB Industries ships it")).not.toBeNull();
    expect(leadTimeLabelProblem("<b>soon</b>")).not.toBeNull();
    expect(validateLeadTimeRuleInput({ scopeType: "global_sku", scopeKey: "fin-a-1", minBusinessDays: 5, maxBusinessDays: 7, customerLabel: "Ships in about a week" })).toMatchObject({ ok: true });
  });

  it("origin kind: FIN-* in-house, 3P-* / FIN-TJM-* / Tenjam vendor third-party", () => {
    expect(resolveLeadTimeOriginKind({ globalSku: "FIN-OCN-SID-TAB-36X36" })).toBe("in_house");
    expect(resolveLeadTimeOriginKind({ globalSku: "3P-ANY-1" })).toBe("third_party");
    expect(resolveLeadTimeOriginKind({ globalSku: "FIN-TJM-SOFA" })).toBe("third_party");
    expect(resolveLeadTimeOriginKind({ globalSku: "X-1", vendorName: "Tenjam" })).toBe("third_party");
  });

  it("surgical Woo payload stamps the four _ccpatio_* lead-time meta keys", () => {
    const meta = wooLeadTimeMeta(resolveLeadTime({ globalSku: "FIN-OCN-SID-TAB-36X36", originKind: "in_house" }, []));
    const parent = {
      wooProductId: null,
      sku: "FIN-OCN-SID-TAB-36X36",
      productType: "simple",
      name: "Ocean Side Table",
      description: null,
      shortDescription: null,
      regularPrice: "900.00",
      variations: [],
      leadTimeMeta: meta,
    } as unknown as HubParentInput;
    const { product } = buildSurgicalWooPayload(parent, { weightUnit: "lbs", dimensionUnit: "in" } as never);
    const md = product.meta_data as Array<{ key: string; value: unknown }>;
    const byKey = Object.fromEntries(md.map((m) => [m.key, m.value]));
    expect(byKey._ccpatio_lead_time_label).toBe("Built to order in 6–8 weeks");
    expect(byKey._ccpatio_min_handling_days).toBe("30");
    expect(byKey._ccpatio_max_handling_days).toBe("40");
    expect(byKey._ccpatio_origin_kind).toBe("in_house");
  });
});

/* ---------------------------------------------------------------- RBAC */

describe("Phase 7 · Lead-Time Studio RBAC (partners read-only, 403 on every write)", () => {
  const partner = { email: "partner@example.invalid", ghl_role: "partner_ecommerce", partner: true };
  const approver = { email: "ops@example.invalid", ghl_role: "SuperAdmin" };
  const admin = { email: "admin@example.invalid", ghl_role: "Admin" };
  const deps = {
    loadRules: async () => ({ status: "ready" as const, rules: [], index: new Map() }),
    upsert: async (rule: LeadTimeRule) => ({ ok: true as const, before: null, after: rule }),
    audit: async () => undefined,
    bustCache: async () => undefined,
    env: { CATALOG_PUBLISH_MODE: "log", WOO_CATALOG_PUBLISH_MODE: "log" },
  };
  const input = { scopeType: "global_sku", scopeKey: "FIN-OCN-SID-TAB-36X36", minBusinessDays: 12, maxBusinessDays: 14, customerLabel: "Ships in about 3 weeks" };

  it("partners can read but never edit (403); signed-out callers get 401", async () => {
    expect(leadTimeEditAccess(partner).canEdit).toBe(false);
    const viewRes = await getLeadTimeStudioView(partner, deps);
    expect(viewRes.status).toBe(200);
    expect(viewRes.body).toMatchObject({ ok: true, canEdit: false });
    expect((await saveLeadTimeRule(partner, input, deps)).status).toBe(403);
    expect((await syncLeadTimesToWoo(partner, { skus: ["FIN-OCN-SID-TAB-36X36"] }, { ...deps, env: { CATALOG_PUBLISH_MODE: "live", WOO_CATALOG_PUBLISH_MODE: "live" } })).status).toBe(403);
    expect((await normalizeCatalogVendorNames(partner, { loadVendorRows: async () => [] })).status).toBe(403);
    expect((await saveLeadTimeRule(null, input, deps)).status).toBe(401);
  });

  it("verified internal approvers can save; every save is audited and busts the pull feed", async () => {
    let audited = 0;
    let busted = 0;
    const counting = { ...deps, audit: async () => void (audited += 1), bustCache: async () => void (busted += 1) };
    expect((await saveLeadTimeRule(approver, input, counting)).status).toBe(200);
    // Fail closed: an Admin role claim on a non-company login is partner-scoped (403, no audit).
    expect((await saveLeadTimeRule(admin, input, counting)).status).toBe(403);
    expect(audited).toBe(1);
    expect(busted).toBe(1);
    expect((await saveLeadTimeRule(approver, { ...input, maxBusinessDays: 5 }, counting)).status).toBe(400);
  });

  it("1-click website sync answers 423 in Practice before anything else", async () => {
    let pushed = 0;
    const res = await syncLeadTimesToWoo(approver, { skus: ["FIN-OCN-SID-TAB-36X36"] }, {
      ...deps,
      env: { CATALOG_PUBLISH_MODE: "log", WOO_CATALOG_PUBLISH_MODE: "log" },
      pushSku: async () => {
        pushed += 1;
        return { ok: true };
      },
    });
    expect(res.status).toBe(423);
    expect(pushed).toBe(0);
    const egress = await syncLeadTimesToWoo(approver, { skus: ["FIN-OCN-SID-TAB-36X36"] }, {
      ...deps,
      env: { CATALOG_PUBLISH_MODE: "live", WOO_CATALOG_PUBLISH_MODE: "live", QA_EGRESS_BLOCK: "1" },
      pushSku: async () => ({ ok: true }),
    });
    expect(egress.status).toBe(423);
  });

  it("route + actions take identity from the signed session only", () => {
    const route = read("src/app/api/ecommerce/lead-times/route.ts");
    expect(route).toMatch(/authorizeEcommerceOperatorRequest\(request\)/);
    expect(route).not.toMatch(/body\.(email|role|ghl_role|partner)/);
    const actions = read("src/app/embed/admin/master-catalog/lead-time-actions.ts");
    expect(actions.startsWith('"use server";')).toBe(true);
    expect(actions).toMatch(/getPimSession\(embedToken \?\? undefined\)/);
    for (const line of actions.split("\n").filter((l) => /^export /.test(l))) expect(line).toMatch(/^export async function /);
  });
});

/* ---------------------------------------------------------------- Tenjam */

describe("Phase 7 · Tenjam brand unification", () => {
  it("normalizes every Tenjam variant to the single public brand", () => {
    for (const raw of ["Tenjam Baja Furniture", "tenjam  baja furniture", "TENJAM", " Tenjam-Baja "]) {
      expect(normalizePublicVendorBrandName(raw)).toBe(TENJAM_PUBLIC_BRAND);
    }
    expect(normalizePublicVendorBrandName("Acme Outdoor")).toBe("Acme Outdoor");
  });

  it("Merchant XML, JSON-LD, llms.txt and llms-full.txt all say Tenjam (never the legacy name)", () => {
    const items = view([row(), tenjamRow]).items;
    expect(items).toHaveLength(2);
    const xml = buildMerchantXml(items, { env: {} });
    const jsonld = JSON.stringify(buildJsonLdForWooProduct(items, 40100));
    const llms = buildLlmsTxt(items, { env: {} });
    const full = buildLlmsFullTxt(items, { env: {} });
    for (const text of [xml, jsonld, llms, full]) {
      expect(text).toContain("Tenjam");
      expect(text).not.toMatch(/Tenjam Baja Furniture/i);
    }
    expect(xml).toContain("<g:brand>Tenjam</g:brand>");
  });

  it("vendor rename plan is idempotent and audited once", async () => {
    const rows = [
      { globalSku: "3P-TJM-1", vendorName: "Tenjam Baja Furniture" },
      { globalSku: "3P-TJM-2", vendorName: "Tenjam" },
      { globalSku: "3P-ACM-1", vendorName: "Acme" },
    ];
    expect(planVendorNameNormalization(rows)).toEqual([rows[0]]);
    let applied: string[] = [];
    let audits = 0;
    const approver = { email: "ops@example.invalid", ghl_role: "SuperAdmin" };
    const first = await normalizeCatalogVendorNames(approver, {
      loadVendorRows: async () => rows,
      applyVendorName: async (skus) => ((applied = skus), skus.length),
      audit: async () => void (audits += 1),
      bustCache: async () => undefined,
    });
    expect(first.body).toMatchObject({ ok: true, changed: 1 });
    expect(applied).toEqual(["3P-TJM-1"]);
    const second = await normalizeCatalogVendorNames(approver, {
      loadVendorRows: async () => rows.map((r) => ({ ...r, vendorName: normalizePublicVendorBrandName(r.vendorName) })),
      applyVendorName: async () => {
        throw new Error("must not write");
      },
      audit: async () => void (audits += 1),
    });
    expect(second.body).toMatchObject({ ok: true, changed: 0 });
    expect(audits).toBe(1);
  });

  it("no migration file carries the vendor rename DML", () => {
    for (const name of readdirSync(join(ROOT, "src/server/db/migrations")).filter((n) => n.endsWith(".sql"))) {
      expect(read(`src/server/db/migrations/${name}`), name).not.toMatch(/UPDATE\s+"?third_party_sources"?/i);
    }
  });
});

/* ---------------------------------------------------------------- strict feed gate */

describe("Phase 7 · strict live + certified feed gate", () => {
  const certified = { miaApprovalStatus: "approved", wooSyncStatus: "success", wooSyncedAt: "2026-12-01T00:00:00Z" };

  it("holding rows stay out with the plain-English 'not live yet' reason", () => {
    const v = view([row({ launchPhase: "later", globalSku: "FIN-HLD-1", slug: "h1" })]);
    expect(v.items).toHaveLength(0);
    expect(v.excluded[0]?.reason).toBe("not_sold_online");
    expect(FEED_EXCLUSION_REASON_COPY.not_sold_online).toBe(
      "Not live on website yet — awaiting completed data, Mia approval, and website push",
    );
    expect(M_COPY.feedsReasonNotLiveYet).toBe(FEED_EXCLUSION_REASON_COPY.not_sold_online);
    for (const term of BANNED_STAFF_UI_JARGON) expect(M_COPY.feedsReasonNotLiveYet.toLowerCase()).not.toContain(term.toLowerCase());
  });

  it("a Mia-certified, Hub-pushed holding row joins the feeds only once its live push promotes it to phase_1 (Stage 4 QC)", () => {
    const r = row({ launchPhase: "later", globalSku: "FIN-HLD-2", slug: "h2", ...certified });
    expect(isCertifiedPushedHolding(r)).toBe(true);
    expect(view([r]).items).toHaveLength(0);
    expect(view([r]).excluded[0]?.reason).toBe("not_sold_online");
    expect(view([{ ...r, launchPhase: "phase_1" }]).items.map((i) => i.sku)).toEqual(["FIN-HLD-2"]);
  });

  it("certified but not pushed, not Mia-approved, missing dims or missing copy stays out", () => {
    const cases = [
      row({ launchPhase: "later", globalSku: "FIN-HLD-3", ...certified, wooSyncStatus: "failed" }),
      row({ launchPhase: "later", globalSku: "FIN-HLD-4", ...certified, miaApprovalStatus: "pending" }),
      row({ launchPhase: "later", globalSku: "FIN-HLD-5", ...certified, wooProductId: null }),
      row({ launchPhase: "later", globalSku: "FIN-HLD-6", ...certified, overallHeightIn: null, legacyHeight: null, shipHeightIn: null }),
      row({ launchPhase: "later", globalSku: "FIN-HLD-7", ...certified, marketingDescription: null, seoDescription: null }),
    ];
    const v = view(cases);
    expect(v.items).toHaveLength(0);
    expect(v.excluded.every((e) => e.reason === "not_sold_online")).toBe(true);
  });

  it("feeds carry per-item handling days and JSON-LD shippingDetails", () => {
    const items = view([row(), tenjamRow], [
      { scopeType: "global_sku", scopeKey: "FIN-TST-CHR-36X36", minBusinessDays: 12, maxBusinessDays: 14, customerLabel: "Ships in about 3 weeks", syncToWoo: true },
    ]).items;
    const xml = buildMerchantXml(items, { env: {} });
    expect(xml).toContain("<g:min_handling_time>12</g:min_handling_time>");
    expect(xml).toContain("<g:max_handling_time>14</g:max_handling_time>");
    expect(xml).toContain("<g:min_handling_time>20</g:min_handling_time>");
    const graph = JSON.stringify(buildJsonLdForWooProduct(items, 30001));
    expect(graph).toContain('"@type":"OfferShippingDetails"');
    expect(graph).toContain('"unitCode":"DAY"');
    expect(merchantHandlingDays({})).toEqual({ min: 30, max: 40 });
    expect(buildLlmsFullTxt(items, { env: {} })).toContain("Build and ship time: Ships in about 3 weeks (12–14 business days)");
  });
});

/* ---------------------------------------------------------------- holding promotion */

function gateRow(over: Partial<PublishGateListingRow> = {}): PublishGateListingRow {
  return {
    globalSku: "FIN-HLD-SOFA",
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
  } as PublishGateListingRow;
}

describe("Phase 7 · certified holding → live push promotion", () => {
  const approved = new Map([["FIN-HLD-SOFA", "approved"]]);

  it("a holding family is blocked until it is certified (unchanged Phase 2 hold)", () => {
    expect(evaluateParentWooPublishGate([gateRow()]).canPublish).toBe(false);
  });

  it("a ready, explicitly Mia-approved holding row is pushed as phase_1 and listed for promotion", () => {
    const rows = applyCertifiedHoldingPromotion([gateRow()], { miaApprovalColumnBySku: approved, blockedSkus: new Set() });
    const gate = evaluateParentWooPublishGate(rows);
    expect(gate.canPublish).toBe(true);
    expect(gate.promotedHoldingSkus).toEqual(["FIN-HLD-SOFA"]);
  });

  it("never promotes on Practice / dry-run / failed pushes; only a successful live push", () => {
    const gate = evaluateParentWooPublishGate(
      applyCertifiedHoldingPromotion([gateRow()], { miaApprovalColumnBySku: approved, blockedSkus: new Set() }),
    );
    expect(holdingSkusToPromoteAfterPush(gate, { live: false, ok: true })).toEqual([]);
    expect(holdingSkusToPromoteAfterPush(gate, { live: true, ok: false })).toEqual([]);
    expect(holdingSkusToPromoteAfterPush(gate, { live: true, ok: true })).toEqual(["FIN-HLD-SOFA"]);
  });

  it("keeps every readiness gate: stale attr only, missing dims, low price, CAD hero, open card, unreadable queue", () => {
    const blocked = new Set<string>();
    expect(isCertifiedHoldingPromotable(gateRow({ miaPhase1ApprovedAttr: true }), { miaApprovalColumn: "pending", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow({ netHeightIn: null }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow({ retailPrice: 10 }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow({ heroImageUrl: "https://x.invalid/FIN-HLD-SOFA.png" }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow(), { miaApprovalColumn: "approved", blockedSkus: new Set(["FIN-HLD-SOFA"]) })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow(), { miaApprovalColumn: "approved", blockedSkus: null })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow({ archivedAt: new Date() as never }), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(false);
    expect(isCertifiedHoldingPromotable(gateRow(), { miaApprovalColumn: "approved", blockedSkus: blocked })).toBe(true);
  });

  it("pushSkuToWoo promotes only after the Practice return and a successful live writeback", () => {
    const src = read("src/app/embed/admin/master-catalog/actions.ts");
    const start = src.indexOf("export async function pushSkuToWoo(");
    const body = src.slice(start, src.indexOf("\nexport ", start + 10));
    const practiceIdx = body.indexOf("if (result.practice)");
    const writebackIdx = body.indexOf("await writebackWooProductIds(");
    const promoteIdx = body.indexOf("promoteHoldingListingsAfterLivePush(");
    expect(practiceIdx).toBeGreaterThan(-1);
    expect(writebackIdx).toBeGreaterThan(practiceIdx);
    expect(promoteIdx).toBeGreaterThan(writebackIdx);
    expect(body).toMatch(/live: catalogLock\.allowed && built\.parent\.status === "publish"/);
    const promo = read("src/server/ecommerce/holding-promotion.ts");
    expect(promo).toMatch(/actionType: "listing_launch_phase_changed"/);
    expect(promo).toMatch(/ne\(ecommerce_listings\.launch_phase, "phase_1"\)/);
  });
});

/* ---------------------------------------------------------------- plugin v1.8.23 */

const php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "phase7-test" });

function unquotePhpSingles(chunk: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < chunk.length) {
    if (chunk[i] === "'") {
      let j = i + 1;
      let buf = "";
      while (j < chunk.length) {
        if (chunk[j] === "\\" && j + 1 < chunk.length) {
          const next = chunk[j + 1]!;
          buf += next === "'" || next === "\\" ? next : "\\" + next;
          j += 2;
          continue;
        }
        if (chunk[j] === "'") break;
        buf += chunk[j];
        j++;
      }
      out.push(buf);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join("");
}

function guardJs(): string {
  const start = php.indexOf('echo \'<script id="ccpatio-w3d-apply-texture-guard"');
  const endMarker = "'})();</script>'";
  const end = php.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  return unquotePhpSingles(php.slice(start, end + endMarker.length))
    .replace(/^<script[^>]*>/, "")
    .replace(/<\/script>$/, "");
}

/** Structural balance of PHP code: braces / parens / brackets outside strings and comments. */
function phpBalance(code: string): { curly: number; paren: number; square: number } {
  let curly = 0;
  let paren = 0;
  let square = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      i = code.indexOf("*/", i + 2) + 1;
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < code.length && code[i] !== c) i += code[i] === "\\" ? 2 : 1;
      continue;
    }
    if (c === "{") curly++;
    else if (c === "}") curly--;
    else if (c === "(") paren++;
    else if (c === ")") paren--;
    else if (c === "[") square++;
    else if (c === "]") square--;
  }
  return { curly, paren, square };
}

describe("Phase 7 · WordPress plugin v1.8.23", () => {
  it("bumps every version pin to 1.8.23 (build string unchanged)", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.23");
    expect(HUB_SHIPPING_ASSET_VER).toBe("1.8.23-ux");
    expect(clientVersion.HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.23");
    expect(clientVersion.HUB_SHIPPING_ASSET_VER).toBe("1.8.23-ux");
    expect(php).toContain(" * Version: 1.8.23\n");
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.23' );");
    expect(php).toContain('content="1.8.23-airgap-a2-ux-polish"');
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.8.23");
    expect(CCPATIO_HUB_SHIPPING_README).toMatch(/\nv1\.8\.23 \(airgap-a2-ux-polish\): /);
    const zip = buildCcpatioHubShippingZip({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "phase7-test" });
    expect(hubShippingZipContainsPhp(zip)).toBe(true);
  });

  it("carries the full v1.8.23 contract and keeps the legacy guard", () => {
    expect(hubShippingPhpHasV1823AllEoBridge(php)).toBe(true);
    expect(php).toContain('<script id="ccpatio-legacy-w3d-swatch-guard"');
    expect(php).toContain("function ccpatio_hub_v1816_ux_polish_native()");
  });

  it("the v1.8.23 PHP block is structurally balanced (no php binary in CI)", () => {
    const start = php.indexOf("/** v1.8.23: Hub base URL from saved settings");
    expect(start).toBeGreaterThan(-1);
    const block = php.slice(start).replace(/\n*$/, "");
    expect(phpBalance(block)).toEqual({ curly: 0, paren: 0, square: 0 });
    expect(phpBalance(guardJs())).toEqual({ curly: 0, paren: 0, square: 0 });
    expect(php.trimEnd().endsWith("}")).toBe(true);
    expect(block).not.toMatch(/\$\{|`/);
  });

  it("texture guard: 4 identical triggers in one frame apply once; a new texture applies; no double wrap", () => {
    const js = guardJs();
    expect(js).not.toMatch(/w3d-viewer/i);
    const rafQueue: Array<() => void> = [];
    const calls: string[] = [];
    const W3DViewer = {
      applySwatchTexture(_viewer: object, url: string, slot: string) {
        calls.push(`${slot}:${url}`);
        return true;
      },
    };
    const win: Record<string, unknown> = {
      W3DViewer,
      requestAnimationFrame: (f: () => void) => rafQueue.push(f),
      addEventListener: () => undefined,
    };
    const doc = { addEventListener: () => undefined };
    const run = new Function("window", "document", "setInterval", "clearInterval", "setTimeout", js);
    run(win, doc, () => 0, () => undefined, (f: () => void) => rafQueue.push(f));
    const viewer = {};
    const W = win.W3DViewer as typeof W3DViewer & { applySwatchTexture: { __ccApplyTexGuard?: boolean } };
    expect(W.applySwatchTexture.__ccApplyTexGuard).toBe(true);
    for (let i = 0; i < 4; i++) expect(W.applySwatchTexture(viewer, "https://x.invalid/a.jpg", "Body")).toBe(true);
    expect(calls).toEqual(["Body:https://x.invalid/a.jpg"]);
    W.applySwatchTexture(viewer, "https://x.invalid/b.jpg", "Body");
    expect(calls).toHaveLength(2);
    rafQueue.splice(0).forEach((f) => f());
    W.applySwatchTexture(viewer, "https://x.invalid/a.jpg", "Body");
    expect(calls).toHaveLength(3);
    // A second emission of the script (or a re-install) never double-wraps.
    const wrapped = W.applySwatchTexture;
    delete win.__ccApplyTexGuardV1823;
    run(win, doc, () => 0, () => undefined, (f: () => void) => rafQueue.push(f));
    expect(W.applySwatchTexture).toBe(wrapped);
  });

  it("JSON-LD bridge: default OFF, 2.5s timeout, 1h transient, validated + hex-escaped, fail-silent", () => {
    const start = php.indexOf("function ccpatio_hub_v1823_product_jsonld(");
    const fn = php.slice(start, php.indexOf("\n}\n", start));
    expect(fn).toContain("'/api/feeds/jsonld/' . $product_id");
    expect(fn).toContain("'timeout'     => 2.5");
    expect(fn).toContain("HOUR_IN_SECONDS");
    expect(fn).toMatch(/isset\( \$data\['@context'\] \) \|\| isset\( \$data\['@graph'\] \)/);
    expect(fn).toContain("wp_json_encode( $data, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES )");
    expect(php).toContain("function ccpatio_hub_v1823_switch_on( $option ) {\n        return '1' === (string) get_option( $option, '0' );");
    expect(php).toContain("add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_jsonld_emit' ); }, 30 );");
  });

  it("llms proxy: default OFF, text/markdown utf-8, 1h transient, forwards X-Robots-Tag, both paths", () => {
    const start = php.indexOf("function ccpatio_hub_v1823_llms_proxy()");
    const fn = php.slice(start, php.indexOf("\n}\n", start));
    expect(fn).toContain("ccpatio_hub_v1823_switch_on( 'ccpatio_hub_llms_proxy' )");
    expect(fn).toContain("'/llms.txt'      => 'llms.txt'");
    expect(fn).toContain("'/llms-full.txt' => 'llms-full.txt'");
    expect(fn).toContain("header( 'Content-Type: text/markdown; charset=utf-8' );");
    expect(fn).toContain("wp_remote_retrieve_header( $res, 'x-robots-tag' )");
    expect(fn).toContain("set_transient( $key, $cached, HOUR_IN_SECONDS );");
  });

  it("lead-time meta is persisted during Pull & Sync and the badge is esc_html-escaped", () => {
    expect(php).toContain("ccpatio_hub_apply_lead_time_meta( $product, $family );");
    const start = php.indexOf("function ccpatio_hub_render_lead_time_badge()");
    const fn = php.slice(start, php.indexOf("\n}\n", start));
    expect(fn).toContain("esc_html( $label )");
    expect(fn).not.toMatch(/echo[^;]*\$raw/);
    expect(php).toContain("add_action( 'woocommerce_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_lead_time_badge' ); }, 25 );");
  });

  it("zero regressions: shipping quote, add-on cart pricing and the 32 finish swatch map are intact", () => {
    expect(php).toContain("/api/shipping/quote");
    expect(php).toContain("class WC_CCPatio_Hub_Shipping_Method");
    expect(php).toContain("_ccpatio_hub_addon_delta");
    const mapStart = php.indexOf("$map_json = '");
    const mapJson = php.slice(mapStart + "$map_json = '".length, php.indexOf("';", mapStart));
    const map = JSON.parse(mapJson) as { by512Id: Record<string, string> };
    expect(Object.keys(map.by512Id)).toHaveLength(32);
  });

  it("the plugin diff vs the Phase 6 seal only adds (no existing contract line removed besides version pins)", () => {
    const diff = execFileSync("git", ["diff", "--unified=0", "3b031c0", "--", "src/server/shipping/woo-shipping-plugin-zip.ts"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const removed = diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---"));
    for (const line of removed) expect(line, line.slice(0, 120)).toMatch(/1\.8\.22/);
  });
});

/* ---------------------------------------------------------------- vault + hygiene */

describe("Phase 7 · zero-touch vault and hygiene", () => {
  const PHASE7_FILES = [
    "src/server/ecommerce/lead-time-rules-pure.ts",
    "src/server/ecommerce/lead-time-service.ts",
    "src/server/ecommerce/lead-time-studio.ts",
    "src/server/ecommerce/holding-promotion.ts",
    "src/server/seo/public-vendor-brand.ts",
    "src/app/api/ecommerce/lead-times/route.ts",
    "src/app/embed/admin/master-catalog/lead-time-actions.ts",
    "src/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal.tsx",
    "src/server/db/migrations/0101_catalog_lead_time_rules.sql",
  ];

  it("vault files, proxy, anvil-config, orders/*, package files and migrations 0000-0100 are unchanged vs main", () => {
    const paths = [
      "src/lib/brand/anvil-config.ts",
      "src/proxy.ts",
      "src/server/orders",
      "package.json",
      "package-lock.json",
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
      "src/server/woocommerce/woo-rest-client.ts",
    ];
    const out = execFileSync("git", ["diff", "--name-only", "ac70d06", "--", ...paths], { cwd: ROOT, encoding: "utf8" });
    expect(out.trim()).toBe("");
    const migrations = execFileSync("git", ["diff", "--name-only", "ac70d06", "--", "src/server/db/migrations"], { cwd: ROOT, encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
    expect(migrations.filter((p) => /\/0(?:0\d\d|100)_[^/]+\.sql$|\/\d{4}_snapshot\.json$/.test(p))).toEqual([]);
  });

  it("the anvil-config importer allow-list stays at 6 and no Phase 7 file imports it", () => {
    const importers = listFiles("src").filter((rel) => /from\s+["']@\/lib\/brand\/anvil-config["']/.test(read(rel)));
    expect(importers.length).toBeLessThanOrEqual(6);
    for (const rel of PHASE7_FILES) expect(read(rel), rel).not.toMatch(/anvil-config/);
  });

  it("no literal email beyond .invalid, no phone number, no AI tool attribution in Phase 7 files", () => {
    const emailRe = /[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const phoneRe = /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/;
    for (const rel of [...PHASE7_FILES, "tests/phase7-all-eo-leadtimes-plugin.test.ts"]) {
      const text = read(rel).replace(/@\/(?:server|lib|app|inngest|components)[^"']*/g, "");
      expect(emailRe.test(text), rel).toBe(false);
      expect(phoneRe.test(text), rel).toBe(false);
      expect(text, rel).not.toMatch(new RegExp(["co", "authored", "by"].join("-"), "i"));
    }
  });
});
