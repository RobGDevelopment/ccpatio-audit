/**
 * Phase 6 "All-EO": Merchant & llms.txt feeds, JSON-LD, Sentinel SEO checks, attribution shadow log
 * (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §6.6 / §6.7). Pure and injected-dependency tests only:
 * no live DB, no network, no outbound writes.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/db/client", () => ({
  getDb: () => {
    throw new Error("db is not available in unit tests");
  },
  closeDb: async () => undefined,
}));

const feedsMock = vi.hoisted(() => ({ loadPublicCatalog: vi.fn(), loadFeedsDiagnostics: vi.fn() }));
vi.mock("@/server/seo/public-catalog-feeds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/seo/public-catalog-feeds")>();
  return { ...actual, loadPublicCatalog: feedsMock.loadPublicCatalog, loadFeedsDiagnostics: feedsMock.loadFeedsDiagnostics };
});

const authMock = vi.hoisted(() => ({ requireMobileStaff: vi.fn() }));
vi.mock("@/server/staff/m-route-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/staff/m-route-auth")>();
  return { ...actual, requireMobileStaff: authMock.requireMobileStaff };
});

const ghlMock = vi.hoisted(() => ({
  ghlGet: vi.fn(),
  ghlPost: vi.fn(),
  ghlPut: vi.fn(),
  ghlDelete: vi.fn(),
}));
vi.mock("@/server/ghl/private-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/ghl/private-api")>();
  return { ...actual, ...ghlMock };
});

import { GET as diagnosticsGet } from "@/app/api/m/diagnostics/feeds/route";
import { GET as feedsGet } from "@/app/api/feeds/[...feed]/route";
import { findInternalBrandLeak } from "@/lib/brand/anvil-config";
import { isPartnerRestrictedInternalPath } from "@/lib/internal-route-guard";
import { BANNED_STAFF_UI_JARGON, findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import { proxy } from "@/proxy";
import type { LoadedReviewQueue, ReviewBucket } from "@/server/ecommerce/catalog-review-queue";
import { REVIEW_BUCKETS } from "@/server/ecommerce/catalog-review-queue";
import {
  ATTRIBUTION_SHADOW_MAX_CONTACTS,
  buildEvidence,
  classifyFirstTouch,
  evaluateContact,
  probeAttributionTable,
  resetAttributionProbeCacheForTests,
  runAttributionShadowPass,
  type MirrorRef,
} from "@/server/ghl/first-touch-attribution";
import {
  ALL_EO_SENTINEL_CHECK_CODES,
  canAcceptCheckCode,
  SENTINEL_CHECK_CODES,
  SENTINEL_HARD_BLOCK_CHECK_CODES,
  SENTINEL_INBOX_FILTERS,
} from "@/server/sentinel/checkCodes";
import {
  createSeoFetcher,
  evaluateDimensionMismatch,
  evaluateDuplicateTitles,
  evaluateImageAltMissing,
  evaluateMetaTruncated,
  evaluateNapMismatch,
  evaluateNavDeadLinks,
  evaluateSchemaMissing,
  evaluateSchemaPriceMismatch,
  evaluateSitemapDirty,
  evaluateUnverifiedRating,
  isAllowedProbeUrl,
  runSeoProbes,
  SEO_PROBE_MAX_URLS,
  SEO_PROBE_METHOD,
} from "@/server/sentinel/seo-probes";
import {
  allEoMode,
  buildEntityGraph,
  NAP,
  phoneToE164,
  serializeJsonLd,
  type PublicCatalogItem,
} from "@/server/seo/all-eo-entity-graph";
import {
  blockedSkusFromQueue,
  buildJsonLdForWooProduct,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildMerchantXml,
  buildPublicCatalogView,
  containsBannedBrandTerm,
  isPublicImageUrl,
  merchantHandlingDays,
  type PublicCatalogRow,
  xmlEscape,
} from "@/server/seo/public-catalog-feeds";
import { RATE_LABEL_PICKUP_SCOTTSDALE } from "@/server/shipping/woo-checkout-quote";
import { mintStaffSessionCookie } from "@/server/staff/session-cookie";
import { STANDALONE_STAFF_SESSION_COOKIE } from "@/server/staff/staff-auth";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS } from "@/server/staff/roles";
import { ECOMMERCE_CATALOG_APPROVER_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { STAND_IN_3D_ENTRIES } from "@/server/sentinel/standIns";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HUB = "https://hub.ccpatio.com";
const BASE_COMMIT = "a1d6c96";

beforeAll(() => {
  vi.stubEnv("PIM_SESSION_SECRET", "phase6-all-eo-test-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase6-all-eo-embed-key-fedcba9876543210");
  vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
});
afterAll(() => vi.unstubAllEnvs());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("PIM_SESSION_SECRET", "phase6-all-eo-test-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase6-all-eo-embed-key-fedcba9876543210");
  vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
});

/* ------------------------------------------------------------------ fixtures */

const PUBLIC_IMG = "https://www.ccpatio.com/wp-content/uploads/chair.jpg";

function row(over: Partial<PublicCatalogRow> = {}): PublicCatalogRow {
  return {
    globalSku: "FIN-TST-CHR-36X36",
    wooSku: null,
    productName: "Test Chair & Ottoman <Set>",
    storefrontDisplayTitle: null,
    slug: "test-chair",
    productUrl: null,
    collectionLabel: "Ironwood",
    aluminumMsrp: "1200.00",
    launchPhase: "phase_1",
    marketingDescription: "<p>A solid chair for the patio.</p> Contact desk@example.invalid today.",
    seoDescription: null,
    galleryImageUrls: [],
    faqs: [{ question: "Is it made to order?", answer: "Yes, each piece is built after you order." }],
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
    overallDepthIn: "36",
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

function manyRows(n: number): PublicCatalogRow[] {
  return Array.from({ length: n }, (_, i) =>
    row({
      globalSku: `FIN-TST-CHR-${36 + i}X36`,
      productName: `Ironwood Chair ${i + 1}`,
      slug: `ironwood-chair-${i + 1}`,
      wooProductId: String(30001 + i),
      collectionLabel: i % 2 ? "Ironwood" : "Bravada",
      overallWidthIn: String(36 + i),
      shipLengthIn: String(40 + i),
    }),
  );
}

function view(rows: PublicCatalogRow[], blocked: string[] = []) {
  return buildPublicCatalogView(rows, new Set(blocked.map((s) => s.toUpperCase())));
}

function queueWith(skus: Partial<Record<ReviewBucket, string[]>>): LoadedReviewQueue {
  const cards = Object.fromEntries(
    REVIEW_BUCKETS.map((b) => [b, (skus[b] ?? []).map((globalSku) => ({ globalSku }))]),
  ) as unknown as LoadedReviewQueue extends { queue: infer Q } ? Q extends { cards: infer C } ? C : never : never;
  const available = Object.fromEntries(REVIEW_BUCKETS.map((b) => [b, true]));
  return { status: "ok", queue: { cards, available } as never, harvestGeneratedAt: null };
}

function wellFormedXml(xml: string): boolean {
  if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml.replace(/<\?xml[^>]*\?>/, ""))) return false;
  const stack: string[] = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z_:][\w:.-]*)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return false;
    } else stack.push(m[2]!);
  }
  return stack.length === 0;
}

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

/* ------------------------------------------------------------------ migration + journal */

describe("Phase 6 · migration 0100 and journal", () => {
  const sql = read("src/server/db/migrations/0100_all_eo_attribution_shadow_log.sql");
  const executable = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");

  it("is additive, idempotent and closed to the Data API", () => {
    expect(executable).toMatch(/CREATE TABLE IF NOT EXISTS "hub_attribution_shadow_log"/);
    expect(executable).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "hub_attribution_shadow_log_contact_opp_uidx"/);
    expect(executable).toMatch(/CREATE INDEX IF NOT EXISTS "hub_attribution_shadow_log_evaluated_idx"/);
    expect(executable).toMatch(/ALTER TABLE "hub_attribution_shadow_log" ENABLE ROW LEVEL SECURITY/);
    expect(executable).toMatch(/REVOKE ALL ON TABLE "hub_attribution_shadow_log" FROM PUBLIC/);
    expect(executable).toMatch(/REVOKE ALL ON TABLE "hub_attribution_shadow_log" FROM anon, authenticated/);
    expect(executable).toMatch(/EXCEPTION WHEN undefined_object THEN NULL/);
    expect(executable).not.toMatch(/\bGRANT\b/i);
    expect(executable).not.toMatch(/\bDROP\b/i);
    expect(executable).not.toMatch(/ALTER TABLE[^;]*\bTYPE\b/i);
    expect(executable).not.toMatch(/ALTER TABLE "(?!hub_attribution_shadow_log)/);
    expect(sql).not.toContain("\r");
    expect(sql.charCodeAt(0)).not.toBe(0xfeff);
    expect(sql.match(/-->\s*statement-breakpoint/g)?.length).toBe(5);
  });

  it("pins the classified_channel and mode CHECK lists", () => {
    for (const c of ["Google Ads", "Google Business Profile", "AI Assistant", "Google Organic", "Unverified Google", "Direct / Other"]) {
      expect(sql).toContain(`'${c}'`);
    }
    expect(sql).toMatch(/"mode" IN \('log', 'live'\)/);
  });

  it("is journaled right after 0099 (idx 102, strictly increasing when)", () => {
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>;
    };
    const i99 = journal.entries.findIndex((e) => e.tag === "0099_order_crate_audits");
    expect(i99).toBe(101);
    expect(journal.entries[i99]!.idx).toBe(101);
    expect(journal.entries[i99]!.when).toBe(1798470000000);
    const e = journal.entries[i99 + 1]!;
    expect(e).toEqual({
      idx: 102,
      version: "7",
      when: 1798556400000,
      tag: "0100_all_eo_attribution_shadow_log",
      breakpoints: true,
    });
    expect(e.when).toBeGreaterThan(1798470000000);
    // Phase 7 appends 0101 (idx 103) after 0100; nothing else follows.
    expect(journal.entries).toHaveLength(i99 + 3);
    expect(journal.entries[i99 + 2]).toMatchObject({ idx: 103, tag: "0101_catalog_lead_time_rules" });
    expect(read("src/server/db/migrations/meta/_journal.json")).not.toContain("\r");
  });

  it("schema.ts models the table with RLS, the unique expression index and both CHECKs", () => {
    const schema = read("src/server/db/schema.ts");
    const start = schema.indexOf('export const hub_attribution_shadow_log = pgTable(');
    expect(start).toBeGreaterThan(0);
    const block = schema.slice(start);
    expect(block).toMatch(/\.enableRLS\(\)/);
    expect(block).toMatch(/coalesce\(\$\{table\.ghl_opportunity_id\}, ''\)/);
    expect(block).toMatch(/hub_attribution_shadow_log_channel_chk/);
    expect(block).toMatch(/hub_attribution_shadow_log_mode_chk/);
  });

  it("adds no columns to an existing table, so no legacy query needs a projection", () => {
    const sql0100 = executable;
    expect(sql0100).not.toMatch(/ADD COLUMN/i);
  });
});

/* ------------------------------------------------------------------ pre-migration safety */

function makeDb(handler: (call: number) => unknown) {
  let call = 0;
  const chain = (): Record<string, unknown> => {
    const thisCall = call++;
    const self: Record<string, unknown> = {};
    for (const m of ["from", "where", "groupBy", "limit", "orderBy", "leftJoin"]) self[m] = () => self;
    self.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
      try {
        const out = handler(thisCall);
        if (out instanceof Error) return reject(out);
        return resolve(out);
      } catch (e) {
        return reject(e);
      }
    };
    return self;
  };
  return { select: chain } as never;
}

const pgError = (code: string) => Object.assign(new Error("boom"), { code });

describe("Phase 6 · pre-migration 42P01 / 42703 fallbacks", () => {
  beforeEach(() => resetAttributionProbeCacheForTests());

  it("probe answers pending_migration for 42P01 and 42703 (also as a Drizzle cause) and caches it", async () => {
    let calls = 0;
    const missing = makeDb(() => {
      calls += 1;
      return Object.assign(new Error("Failed query"), { cause: pgError("42P01") });
    });
    expect(await probeAttributionTable(missing, 1000)).toBe("pending_migration");
    expect(await probeAttributionTable(missing, 2000)).toBe("pending_migration");
    expect(calls).toBe(1);
    resetAttributionProbeCacheForTests();
    expect(await probeAttributionTable(makeDb(() => pgError("42703")), 1000)).toBe("pending_migration");
  });

  it("probe stays ready once resolved, and other failures are 'unavailable' (not pending)", async () => {
    const ok = makeDb(() => []);
    expect(await probeAttributionTable(ok)).toBe("ready");
    expect(await probeAttributionTable(makeDb(() => pgError("42P01")))).toBe("ready");
    resetAttributionProbeCacheForTests();
    expect(await probeAttributionTable(makeDb(() => pgError("57P01")))).toBe("unavailable");
  });

  it("diagnostics render with attribution pending_migration instead of failing", async () => {
    const real = await vi.importActual<typeof import("@/server/seo/public-catalog-feeds")>("@/server/seo/public-catalog-feeds");
    const db = makeDb((call) => (call === 0 ? [{ code: "seo_schema_missing", n: 3 }, { code: "seo_unverified_rating", n: 1 }] : pgError("42P01")));
    const out = await real.loadFeedsDiagnostics({
      db,
      loadRows: async () => [row()],
      loadQueue: async () => queueWith({}),
      env: {},
    });
    expect(out.status).toBe("ok");
    if (out.status !== "ok") return;
    expect(out.attribution).toEqual({ status: "pending_migration" });
    expect(out.seo).toEqual({ open: 4, hardBlocks: 1, byCode: { seo_schema_missing: 3, seo_unverified_rating: 1 } });
    expect(out.ready).toBe(1);
    expect(out.mode).toBe("log");
  });

  it("the diagnostics route turns pending_migration into plain English with a 200", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: true, staff: { features: ["feeds_sentinel"] } });
    feedsMock.loadFeedsDiagnostics.mockResolvedValue({
      status: "ok",
      mode: "log",
      ready: 2,
      excluded: 1,
      excludedByReason: { no_price: 1 },
      excludedList: [{ sku: "FIN-X", reason: "no_price" }],
      standIn3dSuppressed: 0,
      seo: null,
      attribution: { status: "pending_migration" },
    });
    const res = await diagnosticsGet();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.attribution).toEqual({ status: "pending_migration", message: M_COPY.migrationPending });
    expect(body.excludedList[0].message).toBe(M_COPY.feedsReasonNoPrice);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the shadow pass answers pending_migration (no throw) when 0100 is not applied", async () => {
    const out = await runAttributionShadowPass({
      env: { ALL_EO_MODE: "live" },
      probe: async () => "pending_migration",
      loadMirrors: async () => {
        throw new Error("must not be reached");
      },
    });
    expect(out).toEqual({ status: "pending_migration" });
  });

  it("an insert that still hits 42P01 is reported as pending_migration", async () => {
    const out = await runAttributionShadowPass({
      env: { ALL_EO_MODE: "live" },
      probe: async () => "ready",
      loadMirrors: async () => [{ wooOrderId: "1", ghlContactId: "contact_abc123", ghlOpportunityId: null }],
      fetchContact: async () => ({ source: "Google" }),
      insertRow: async () => {
        throw Object.assign(new Error("x"), { cause: pgError("42P01") });
      },
    });
    expect(out).toEqual({ status: "pending_migration" });
  });
});

/* ------------------------------------------------------------------ sentinel codes */

describe("Phase 6 · Sentinel check codes", () => {
  it("appends exactly the 10 seo_* codes to the existing 12", () => {
    expect(ALL_EO_SENTINEL_CHECK_CODES).toHaveLength(10);
    expect(SENTINEL_CHECK_CODES).toHaveLength(22);
    expect(SENTINEL_CHECK_CODES.slice(12)).toEqual([...ALL_EO_SENTINEL_CHECK_CODES]);
    expect(SENTINEL_CHECK_CODES[0]).toBe("variation_purchasability");
  });

  it("only the price-mismatch and unverified-rating codes are hard blocks", () => {
    const hardSeo = [...SENTINEL_HARD_BLOCK_CHECK_CODES].filter((c) => c.startsWith("seo_")).sort();
    expect(hardSeo).toEqual(["seo_schema_price_mismatch", "seo_unverified_rating"]);
    expect(canAcceptCheckCode("seo_unverified_rating")).toBe(false);
    expect(canAcceptCheckCode("seo_schema_price_mismatch")).toBe(false);
    expect(canAcceptCheckCode("seo_meta_truncated")).toBe(true);
    expect(canAcceptCheckCode("variation_purchasability")).toBe(false);
  });

  it("has a Google & AI search inbox filter covering the 10 codes", () => {
    const f = SENTINEL_INBOX_FILTERS.find((x) => x.label === "Google & AI search");
    expect(f?.codes).toEqual([...ALL_EO_SENTINEL_CHECK_CODES]);
  });
});

/* ------------------------------------------------------------------ feed view */

describe("Phase 6 · public catalog view (ADR-6.2 exclusions)", () => {
  it("includes a clean SKU and excludes canary / archived / inactive / blocked / image / price / brand cases", () => {
    const rows = [
      row(),
      row({ globalSku: "CANARY-1", productName: "Canary" }),
      row({ globalSku: "FIN-DNP-1", productName: "DO NOT PURCHASE sample", slug: "dnp" }),
      row({ globalSku: "FIN-DNB-1", storefrontDisplayTitle: "Sample (DO NOT BUILD)", slug: "dnb" }),
      row({ globalSku: "FIN-ARC-1", archivedAt: new Date(), slug: "arc" }),
      row({ globalSku: "FIN-OFF-1", isActive: false, slug: "off" }),
      row({ globalSku: "FIN-BLK-1", slug: "blk" }),
      row({ globalSku: "FIN-NOIMG-1", fgcImageUrl: null, slug: "noimg" }),
      row({ globalSku: "FIN-PRIV-1", fgcImageUrl: "https://abc.supabase.co/storage/v1/object/sign/photo-intake/x.jpg?token=t", slug: "priv" }),
      row({ globalSku: "FIN-NOPRICE-1", aluminumMsrp: null, slug: "np" }),
      row({ globalSku: "FIN-NOLINK-1", slug: null }),
      row({ globalSku: "3P-NOVENDOR-1", slug: "tp", vendorName: null }),
      row({ globalSku: "FIN-LEAK-1", slug: "leak", marketingDescription: "Built by GB Industries for Anvil." }),
    ];
    const out = view(rows, ["FIN-BLK-1"]);
    expect(out.items.map((i) => i.sku)).toEqual(["FIN-TST-CHR-36X36"]);
    const reasons = Object.fromEntries(out.excluded.map((e) => [e.sku, e.reason]));
    expect(reasons).toMatchObject({
      "CANARY-1": "internal_test_sku",
      "FIN-DNP-1": "internal_test_sku",
      "FIN-DNB-1": "internal_test_sku",
      "FIN-BLK-1": "open_review_card",
      "FIN-NOIMG-1": "no_image",
      "FIN-PRIV-1": "no_image",
      "FIN-NOPRICE-1": "no_price",
      "FIN-NOLINK-1": "no_link",
      "3P-NOVENDOR-1": "brand_unresolved",
      "FIN-LEAK-1": "brand_text_leak",
    });
    expect(out.excluded.some((e) => e.sku === "FIN-ARC-1" || e.sku === "FIN-OFF-1")).toBe(false);
  });

  it("brand: CC Patio for custom SKUs, the vendor name for curated 3P", () => {
    const out = view([row(), row({ globalSku: "3P-CHAIR-1", slug: "third", vendorName: "Acme Outdoor", wooProductId: "40001" })]);
    const brands = Object.fromEntries(out.items.map((i) => [i.sku, i.brand]));
    expect(brands["FIN-TST-CHR-36X36"]).toBe("CC Patio");
    expect(brands["3P-CHAIR-1"]).toBe("Acme Outdoor");
  });

  it("net furniture dimensions only: crated sizes appear only as shipping_*", () => {
    const [item] = view([row()]).items;
    expect(item!.net).toMatchObject({ lengthIn: 36, widthIn: 36, heightIn: 30 });
    expect(item!.crated).toMatchObject({ lengthIn: 40, widthIn: 40, heightIn: 34 });
    const xml = buildMerchantXml([item!]);
    expect(xml).toContain("<g:product_length>36 in</g:product_length>");
    expect(xml).toContain("<g:product_height>30 in</g:product_height>");
    expect(xml).toContain("<g:shipping_length>40 in</g:shipping_length>");
    expect(xml).toContain("<g:shipping_height>34 in</g:shipping_height>");
    expect(xml).not.toContain("<g:product_length>40");
  });

  it("never publishes a crated size as net when the build size is blank", () => {
    const out = view([row({ overallWidthIn: null, overallDepthIn: null, overallHeightIn: null })]);
    for (const item of out.items) {
      expect(item.net.lengthIn).not.toBe(40);
      expect(item.net.widthIn).not.toBe(40);
      expect(item.net.heightIn).not.toBe(34);
    }
  });

  it("a net-basis ship profile is not echoed as crated shipping_*", () => {
    const out = view([row({ shipLengthIn: "36", shipWidthIn: "36", shipHeightIn: "30", freightAutoDerived: false })]);
    const [item] = out.items;
    expect(item).toBeDefined();
    expect(item!.crated).toBeNull();
    expect(buildMerchantXml([item!])).not.toContain("g:shipping_length");
  });

  it("ignores unresolved web copy: strips markup, emails and UUIDs from descriptions", () => {
    const [item] = view([row({ marketingDescription: "<b>Solid</b> chair a1b2c3d4-0000-4000-8000-123456789abc desk@example.invalid" })]).items;
    expect(item!.description).toBe("Solid chair");
  });

  it("dedupes by SKU and keeps a stable order", () => {
    const out = view([row({ globalSku: "FIN-B-1", slug: "b" }), row({ globalSku: "FIN-A-1", slug: "a" }), row({ globalSku: "FIN-A-1", slug: "a2" })]);
    expect(out.items.map((i) => i.sku)).toEqual(["FIN-A-1", "FIN-B-1"]);
  });

  it("counts stand-in 3D products but emits no 3D field anywhere", () => {
    const standIn = STAND_IN_3D_ENTRIES[0]!;
    const out = view([row({ wooProductId: String(standIn.wooProductId) })]);
    expect(out.standIn3dSuppressed).toBe(1);
    const all = [buildMerchantXml(out.items), buildLlmsFullTxt(out.items), JSON.stringify(buildJsonLdForWooProduct(out.items, standIn.wooProductId))].join("\n");
    expect(all).not.toMatch(/\.obj|\.glb|\.usdz|3DModel|model_3d/i);
  });

  it("blockedSkusFromQueue collects only the blocking buckets and fails closed when unavailable", () => {
    const blocked = blockedSkusFromQueue(queueWith({ price_major: ["fin-a"], dims_typo: ["FIN-B"], seo_hub_truncated: ["FIN-C"], msrp_blank_aluminum: ["FIN-D"], dims_height_plus4: ["FIN-E"] }));
    expect([...blocked!].sort()).toEqual(["FIN-A", "FIN-B", "FIN-D", "FIN-E"]);
    expect(blockedSkusFromQueue({ status: "unavailable" })).toBeNull();
  });

  it("image URL allow-list refuses signed, private and non-https URLs", () => {
    expect(isPublicImageUrl(PUBLIC_IMG)).toBe(true);
    for (const bad of [
      "http://www.ccpatio.com/a.jpg",
      "https://x.supabase.co/storage/v1/object/sign/photo-intake/a.jpg?token=1",
      "https://x.supabase.co/storage/v1/object/photo-intake/a.jpg",
      "https://x.supabase.co/storage/v1/object/public/customer-specs/a.pdf",
      "javascript:alert(1)",
      "",
      null,
    ]) {
      expect(isPublicImageUrl(bad as string | null)).toBe(false);
    }
  });
});

describe("Phase 6 · Merchant XML", () => {
  const items = view([row(), row({ globalSku: "3P-CHAIR-1", slug: "third", vendorName: "Acme & Sons <Outdoor>", wooProductId: "40001", productName: "Chair \"Pro\" & Co" })]).items;
  const xml = buildMerchantXml(items, { env: {} });

  it("is well formed with escaped &, <, >, quotes", () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(wellFormedXml(xml)).toBe(true);
    expect(xml).toContain("Acme &amp; Sons");
    expect(xmlEscape("a&b<c>d\"e'f\u0007")).toBe("a&amp;b&lt;c&gt;d&quot;e&apos;f");
  });

  it("carries the required item shape: in_stock, handling 30–40 in-house / 20 third-party (Phase 7), pre-tax price, no GTIN", () => {
    expect(xml).toContain("<g:availability>in_stock</g:availability>");
    expect(xml).toContain("<g:condition>new</g:condition>");
    expect(xml).toContain("<g:min_handling_time>30</g:min_handling_time>");
    expect(xml).toContain("<g:max_handling_time>40</g:max_handling_time>");
    expect(xml).toContain("<g:min_handling_time>20</g:min_handling_time>");
    expect(xml).toContain("<g:max_handling_time>20</g:max_handling_time>");
    expect(xml).toContain("<g:price>1200.00 USD</g:price>");
    expect(xml).toContain("<g:identifier_exists>no</g:identifier_exists>");
    expect(xml).toContain("<g:brand>CC Patio</g:brand>");
    expect(xml).toContain("<g:item_group_id>30001</g:item_group_id>");
  });

  it("derives handling time from the Phase 7 origin defaults (in-house 30–40, third-party 20; env no longer shortens it)", () => {
    expect(merchantHandlingDays({})).toEqual({ min: 30, max: 40 });
    expect(merchantHandlingDays({ ECOM_DEFAULT_LEAD_TIME_DAYS: "14" })).toEqual({ min: 30, max: 40 });
    expect(merchantHandlingDays({ ECOM_DEFAULT_LEAD_TIME_DAYS: "999" })).toEqual({ min: 30, max: 40 });
    expect(merchantHandlingDays({}, null, "third_party")).toEqual({ min: 20, max: 20 });
  });

  it("contains no wholesale / UUID / email / inventory / internal-brand text", () => {
    expect(xml).not.toMatch(/wholesale|inventory|katana|vendor_sku|base_cost/i);
    expect(xml).not.toMatch(UUID_RE);
    expect(xml).not.toContain("@");
    expect(findInternalBrandLeak(xml)).toEqual([]);
  });

  it("AC-6.3: only the clean SKU is published when one SKU has an open price_major card", () => {
    const out = view([row(), row({ globalSku: "FIN-PRICEY-1", slug: "pricey", wooProductId: "30002" })], ["FIN-PRICEY-1"]);
    const x = buildMerchantXml(out.items);
    expect(x).toContain("FIN-TST-CHR-36X36");
    expect(x).not.toContain("FIN-PRICEY-1");
    expect(out.excluded).toEqual([{ sku: "FIN-PRICEY-1", reason: "open_review_card" }]);
  });
});

describe("Phase 6 · llms.txt and llms-full.txt (AC-6.4)", () => {
  const items = view(manyRows(80)).items;
  const short = buildLlmsTxt(items, { env: {} });
  const full = buildLlmsFullTxt(items, { env: {} });

  it("are each larger than 4,000 bytes of Markdown and cover both showrooms and the collections", () => {
    for (const body of [short, full]) {
      expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan(4000);
      expect(body.startsWith("# CC Patio")).toBe(true);
      expect(body).toContain(NAP.scottsdale.street);
      expect(body).toContain(NAP.solanaBeach.street);
      expect(body).toContain(NAP.phoneDisplay);
      expect(body).toContain("Ironwood");
      expect(body).toContain("Bravada");
    }
  });

  it("carry no banned brand, email, UUID, cost or inventory text", () => {
    for (const body of [short, full, buildMerchantXml(items)]) {
      expect(findInternalBrandLeak(body)).toEqual([]);
      expect(body).not.toMatch(/GB Industries|Anvil/i);
      expect(body).not.toMatch(UUID_RE);
      expect(body).not.toContain("@");
      expect(body).not.toMatch(/wholesale|margin|katana|inventory/i);
    }
  });

  it("list net sizes, not crate sizes", () => {
    expect(full).toContain('36" W x 36" D x 30" H');
    expect(buildLlmsFullTxt(view([row()]).items, { env: {} })).not.toContain('40" W');
  });

  it("the Scottsdale street constant still equals the tracked checkout label", () => {
    expect(RATE_LABEL_PICKUP_SCOTTSDALE).toContain(`(${NAP.scottsdale.street})`);
  });
});

/* ------------------------------------------------------------------ JSON-LD */

describe("Phase 6 · JSON-LD (AC-6.2)", () => {
  const custom = view([row(), row({ globalSku: "FIN-TST-CHR-40X40", slug: "test-chair-40", overallWidthIn: "40", shipLengthIn: "44" })]).items;
  const third = view([row({ globalSku: "3P-CHAIR-1", slug: "third", vendorName: "Acme Outdoor", wooProductId: "40001" })]).items;

  it("builds a ProductGroup with pre-tax USD offers and INH/LBR net dimensions", () => {
    const graph = buildJsonLdForWooProduct(custom.filter((i) => i.sku === "FIN-TST-CHR-36X36"), 30001) as { "@graph": Array<Record<string, any>> };
    const group = graph["@graph"].find((n) => n["@type"] === "ProductGroup")!;
    expect(group.hasVariant).toHaveLength(1);
    const v = group.hasVariant[0];
    expect(v.offers).toMatchObject({ "@type": "Offer", priceCurrency: "USD", price: "1200.00" });
    expect(v.width).toEqual({ "@type": "QuantitativeValue", value: 36, unitCode: "INH" });
    expect(v.height).toEqual({ "@type": "QuantitativeValue", value: 30, unitCode: "INH" });
    expect(v.weight).toEqual({ "@type": "QuantitativeValue", value: 55, unitCode: "LBR" });
    expect(group.brand.name).toBe("CC Patio");
    expect(JSON.stringify(graph)).not.toContain("aggregateRating");
  });

  it("uses the vendor name for curated 3P and never emits an aggregateRating", () => {
    const graph = buildJsonLdForWooProduct(third, 40001) as { "@graph": Array<Record<string, any>> };
    expect(graph["@graph"].find((n) => n["@type"] === "ProductGroup")!.brand.name).toBe("Acme Outdoor");
    expect(JSON.stringify(graph)).not.toContain("aggregateRating");
  });

  it("has Organization, WebSite and two FurnitureStore nodes with known NAP fields only", () => {
    const graph = buildEntityGraph(custom) as { "@graph": Array<Record<string, any>> };
    const types = graph["@graph"].map((n) => n["@type"]);
    expect(types.filter((t) => t === "FurnitureStore")).toHaveLength(2);
    expect(types).toContain("Organization");
    expect(types).toContain("WebSite");
    const stores = graph["@graph"].filter((n) => n["@type"] === "FurnitureStore");
    for (const s of stores) {
      expect(Object.keys(s)).not.toEqual(expect.arrayContaining(["openingHours"]));
      expect(s.geo).toBeUndefined();
      expect(s.openingHoursSpecification).toBeUndefined();
      expect(s.email).toBeUndefined();
    }
    expect(stores[1].address.postalCode).toBeUndefined();
    expect(phoneToE164(NAP.phoneDisplay)).toMatch(/^\+1\d{10}$/);
  });

  it("emits FAQPage only for visible FAQs and omits an incomplete VideoObject", () => {
    const graph = buildEntityGraph([{ ...custom[0]!, video: { name: "Tour", description: "", thumbnailUrl: "", uploadDate: "", contentUrl: "https://www.ccpatio.com/v.mp4" } }]) as { "@graph": Array<Record<string, any>> };
    const types = graph["@graph"].map((n) => n["@type"]);
    expect(types).toContain("FAQPage");
    expect(types).not.toContain("VideoObject");
    const complete = buildEntityGraph([{ ...custom[0]!, faqs: [], video: { name: "Tour", description: "d", thumbnailUrl: "https://www.ccpatio.com/t.jpg", uploadDate: "2026-01-01", contentUrl: "https://www.ccpatio.com/v.mp4" } }]) as { "@graph": Array<Record<string, any>> };
    const t2 = complete["@graph"].map((n) => n["@type"]);
    expect(t2).toContain("VideoObject");
    expect(t2).not.toContain("FAQPage");
  });

  it("brand boundary and escaping: no internal brand, no raw angle brackets", () => {
    const item = { ...custom[0]!, title: "Chair </script><script>alert(1)</script>" } as PublicCatalogItem;
    const body = serializeJsonLd(buildEntityGraph([item]));
    expect(body).not.toContain("</script>");
    expect(body).not.toMatch(/[<>]/);
    expect(() => JSON.parse(body)).not.toThrow();
    expect(findInternalBrandLeak(serializeJsonLd(buildEntityGraph(custom)))).toEqual([]);
  });

  it("returns null for an unknown Woo product", () => {
    expect(buildJsonLdForWooProduct(custom, 99999999)).toBeNull();
  });
});

/* ------------------------------------------------------------------ feed route */

describe("Phase 6 · /api/feeds/* route", () => {
  const items = view(manyRows(80)).items;
  const call = (...feed: string[]) =>
    feedsGet(new Request(`${HUB}/api/feeds/${feed.join("/")}`), { params: Promise.resolve({ feed }) });

  beforeEach(() => {
    feedsMock.loadPublicCatalog.mockReset();
    feedsMock.loadPublicCatalog.mockResolvedValue({ status: "ok", items, excluded: [], standIn3dSuppressed: 0 });
  });

  it("only exports GET", async () => {
    const mod = await import("@/app/api/feeds/[...feed]/route");
    expect(Object.keys(mod).filter((k) => /^(POST|PUT|PATCH|DELETE)$/.test(k))).toEqual([]);
  });

  it("unknown paths are 404 and never touch the catalog", async () => {
    for (const feed of [["nope.txt"], ["jsonld"], ["jsonld", "abc"], ["jsonld", "1", "2"], ["google-merchant.xml", "x"], []]) {
      const res = await call(...feed);
      expect(res.status).toBe(404);
    }
    expect(feedsMock.loadPublicCatalog).not.toHaveBeenCalled();
  });

  it("default (log) mode: no-store plus noindex on every feed", async () => {
    vi.stubEnv("ALL_EO_MODE", "");
    for (const feed of [["google-merchant.xml"], ["llms.txt"], ["llms-full.txt"], ["jsonld", "30001"]]) {
      const res = await call(...feed);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
  });

  it("only the exact value live sends the shared-cache header", async () => {
    vi.stubEnv("ALL_EO_MODE", "LIVE");
    expect((await call("llms.txt")).headers.get("cache-control")).toBe("no-store");
    vi.stubEnv("ALL_EO_MODE", "live");
    const res = await call("llms.txt");
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("content-type")).toContain("text/markdown");
  });

  it("serves well-formed XML and a JSON-LD body; unknown Woo id is 404", async () => {
    const xml = await (await call("google-merchant.xml")).text();
    expect(wellFormedXml(xml)).toBe(true);
    const ld = await call("jsonld", "30001");
    expect(ld.headers.get("content-type")).toContain("application/ld+json");
    expect(JSON.parse(await ld.text())["@context"]).toBe("https://schema.org");
    expect((await call("jsonld", "999999")).status).toBe(404);
  });

  it("a catalog that cannot be read is a non-cacheable 503 (never fail-open)", async () => {
    feedsMock.loadPublicCatalog.mockResolvedValue({ status: "unavailable" });
    vi.stubEnv("ALL_EO_MODE", "live");
    const res = await call("google-merchant.xml");
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).not.toMatch(/postgres|supabase|error:/i);
  });

  it("every feed body passes the brand and leak scan", async () => {
    for (const feed of [["google-merchant.xml"], ["llms.txt"], ["llms-full.txt"], ["jsonld", "30001"]]) {
      const body = await (await call(...feed)).text();
      expect(findInternalBrandLeak(body)).toEqual([]);
      expect(body).not.toMatch(UUID_RE);
      expect(body).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    }
  });
});

describe("Phase 6 · proxy compatibility", () => {
  const req = (p: string, cookie?: string) =>
    new NextRequest(`${HUB}${p}`, { headers: cookie ? { cookie } : {} });
  const passes = (res: Response) => res.status === 200 && res.headers.get("x-middleware-next") === "1";

  it("public feed GETs pass without a session", async () => {
    for (const p of ["/api/feeds/google-merchant.xml", "/api/feeds/llms.txt", "/api/feeds/llms-full.txt", "/api/feeds/jsonld/30001"]) {
      expect(passes(await proxy(req(p))), p).toBe(true);
    }
  });

  it("diagnostics is a partner-restricted /api/m path: 401 unauthenticated, 403 for partners, no Location", async () => {
    expect(isPartnerRestrictedInternalPath("/api/m/diagnostics/feeds")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/api/feeds/llms.txt")).toBe(false);
    expect((await proxy(req("/api/m/diagnostics/feeds"))).status).toBe(401);
    const partner = "outside-partner@example.invalid";
    const token = await mintStaffSessionCookie({ staffId: "staff-p", email: partner, displayName: "P", role: "showroom_cs" });
    const res = await proxy(req("/api/m/diagnostics/feeds", `${STANDALONE_STAFF_SESSION_COOKIE}=${token}`));
    expect(res.status).toBe(403);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toMatchObject({ ok: false, error: "partner_isolated" });
  });
});

/* ------------------------------------------------------------------ diagnostics route */

describe("Phase 6 · /api/m/diagnostics/feeds (feeds_sentinel gate)", () => {
  beforeEach(() => {
    authMock.requireMobileStaff.mockReset();
    feedsMock.loadFeedsDiagnostics.mockReset();
  });

  it("runs Layer 2 FIRST with the literal route and feeds_sentinel", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: false, status: 403, reason: "partner_isolated" });
    await diagnosticsGet();
    expect(authMock.requireMobileStaff).toHaveBeenCalledWith("/api/m/diagnostics/feeds", { requiredFeature: "feeds_sentinel" });
    expect(read("src/app/api/m/diagnostics/feeds/route.ts")).toMatch(
      /await requireMobileStaff\("\/api\/m\/diagnostics\/feeds",\s*\{\s*requiredFeature:\s*"feeds_sentinel"\s*\}\)/,
    );
  });

  it("partner → 403 partner_isolated with no Location, and diagnostics never load", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: false, status: 403, reason: "partner_isolated" });
    const res = await diagnosticsGet();
    expect(res.status).toBe(403);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({ ok: false, error: "partner_isolated" });
    expect(feedsMock.loadFeedsDiagnostics).not.toHaveBeenCalled();
  });

  it("missing tool → feature_not_granted in plain English; 401 stays 401", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: false, status: 403, reason: "feature_not_granted", feature: "feeds_sentinel" });
    const res = await diagnosticsGet();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "feature_not_granted", message: M_COPY.featureNotGrantedBody });
    authMock.requireMobileStaff.mockResolvedValue({ ok: false, status: 401, reason: "unauthenticated" });
    expect((await diagnosticsGet()).status).toBe(401);
    expect(feedsMock.loadFeedsDiagnostics).not.toHaveBeenCalled();
  });

  it("never echoes a raw error message", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: true, staff: {} });
    feedsMock.loadFeedsDiagnostics.mockRejectedValue(new Error("password authentication failed for postgres://u:p@host"));
    const res = await diagnosticsGet();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toMatch(/postgres|password|@host/i);
    expect(text).toContain(M_COPY.feedsUnavailable);
    feedsMock.loadFeedsDiagnostics.mockResolvedValue({ status: "unavailable" });
    expect((await diagnosticsGet()).status).toBe(503);
  });

  it("returns counts, reasons and a plain-English summary on success", async () => {
    authMock.requireMobileStaff.mockResolvedValue({ ok: true, staff: {} });
    feedsMock.loadFeedsDiagnostics.mockResolvedValue({
      status: "ok",
      mode: "live",
      ready: 5,
      excluded: 2,
      excludedByReason: { open_review_card: 1, no_image: 1 },
      excludedList: [{ sku: "FIN-A", reason: "open_review_card" }, { sku: "FIN-B", reason: "no_image" }],
      standIn3dSuppressed: 1,
      seo: { open: 2, hardBlocks: 1, byCode: {} },
      attribution: { status: "ok", rows: 7 },
    });
    const body = await (await diagnosticsGet()).json();
    expect(body.summary).toBe("5 ready for the feeds, 2 held back.");
    expect(body.excludedList[0]).toMatchObject({ sku: "FIN-A", message: M_COPY.feedsReasonOpenReview });
    expect(findBannedUiJargon(JSON.stringify(body))).toEqual([]);
  });
});

/* ------------------------------------------------------------------ SEO probes */

const CLEAN = `<html><head><title>Chair A</title><meta name="description" content="A clean, complete description of the chair for outdoor living."><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"ProductGroup","hasVariant":[{"@type":"Product","offers":{"@type":"Offer","price":"1200.00"}}]}]}</script></head><body><nav><a href="/shop/">Shop</a></nav><img src="a.jpg" alt="Chair"><p>Size 36 x 36 x 30 in. Call (480) 949-4500.</p></body></html>`;
const PAGE = { url: "https://www.ccpatio.com/product/chair-a/", isProductPage: true, wooProductId: 30001, sku: "FIN-A", expectedPriceUsd: 1200, expectedNet: { lengthIn: 36, widthIn: 36, heightIn: 30, weightLb: null }, crated: { lengthIn: 40, widthIn: 40, heightIn: 34, weightLb: null }, checkNap: true } as const;

describe("Phase 6 · the 10 probe evaluators (AC-6.1)", () => {
  it("each fires on its fixture and stays silent on the clean fixture", () => {
    const clean = { ...PAGE, html: CLEAN };
    expect(evaluateSchemaMissing(clean)).toEqual([]);
    expect(evaluateSchemaPriceMismatch(clean)).toEqual([]);
    expect(evaluateUnverifiedRating(clean)).toEqual([]);
    expect(evaluateDimensionMismatch(clean)).toEqual([]);
    expect(evaluateNapMismatch(clean)).toEqual([]);
    expect(evaluateMetaTruncated(clean)).toEqual([]);
    expect(evaluateImageAltMissing(clean)).toEqual([]);
    expect(evaluateNavDeadLinks(clean, [{ href: "https://www.ccpatio.com/shop/", status: 200 }])).toEqual([]);
    expect(evaluateSitemapDirty(clean.url, "<urlset><url><loc>https://www.ccpatio.com/a/</loc></url></urlset>")).toEqual([]);
    expect(evaluateDuplicateTitles([{ url: "u1", html: CLEAN }, { url: "u2", html: CLEAN.replace("Chair A", "Chair B") }])).toEqual([]);
  });

  it("seo_schema_missing", () => {
    const out = evaluateSchemaMissing({ ...PAGE, html: "<html><head><title>x</title></head></html>" });
    expect(out.map((d) => d.checkCode)).toEqual(["seo_schema_missing"]);
    expect(out[0]!.severity).toBe("warn");
    expect(evaluateSchemaMissing({ ...PAGE, isProductPage: false, html: "<html></html>" })).toEqual([]);
  });

  it("seo_schema_price_mismatch is a block-severity finding", () => {
    const out = evaluateSchemaPriceMismatch({ ...PAGE, html: CLEAN.replace("1200.00", "1309.00") });
    expect(out.map((d) => d.checkCode)).toEqual(["seo_schema_price_mismatch"]);
    expect(out[0]!.severity).toBe("block");
  });

  it("seo_unverified_rating is a block-severity finding", () => {
    const html = CLEAN.replace('"hasVariant"', '"aggregateRating":{"@type":"AggregateRating","ratingValue":"5","reviewCount":"3"},"hasVariant"');
    const out = evaluateUnverifiedRating({ ...PAGE, html });
    expect(out.map((d) => d.checkCode)).toEqual(["seo_unverified_rating"]);
    expect(out[0]!.severity).toBe("block");
  });

  it("seo_nav_dead_link", () => {
    const out = evaluateNavDeadLinks({ url: "https://www.ccpatio.com/" }, [
      { href: "https://www.ccpatio.com/a", status: 404 },
      { href: "https://www.ccpatio.com/b", status: 200 },
    ]);
    expect(out.map((d) => d.checkCode)).toEqual(["seo_nav_dead_link"]);
    expect((out[0]!.detail.dead as unknown[]).length).toBe(1);
  });

  it("seo_dimension_mismatch fires only when the crate size is shown instead of the net size", () => {
    expect(evaluateDimensionMismatch({ ...PAGE, html: "<p>Size 40 x 40 x 34 in</p>" }).map((d) => d.checkCode)).toEqual(["seo_dimension_mismatch"]);
    expect(evaluateDimensionMismatch({ ...PAGE, html: "<p>Size 36 x 36 x 30 in (ships crated 40 x 40 x 34)</p>" })).toEqual([]);
  });

  it("seo_nap_mismatch compares only against the tracked phone constant", () => {
    expect(evaluateNapMismatch({ ...PAGE, html: "<p>Call (555) 010-9999</p>" }).map((d) => d.checkCode)).toEqual(["seo_nap_mismatch"]);
    expect(evaluateNapMismatch({ ...PAGE, html: `<p>Call ${NAP.phoneDisplay}</p>` })).toEqual([]);
    expect(evaluateNapMismatch({ ...PAGE, checkNap: false, html: "<p>(555) 010-9999</p>" })).toEqual([]);
  });

  it("seo_meta_truncated catches ellipses and over-long descriptions", () => {
    const meta = (c: string) => `<meta name="description" content="${c}">`;
    expect(evaluateMetaTruncated({ ...PAGE, html: meta("A description that was cut off at the end of the sentence...") }).map((d) => d.checkCode)).toEqual(["seo_meta_truncated"]);
    expect(evaluateMetaTruncated({ ...PAGE, html: meta("x".repeat(200)) })).toHaveLength(1);
    expect(evaluateMetaTruncated({ ...PAGE, html: "<html></html>" })).toEqual([]);
  });

  it("seo_image_alt_missing counts images with no or empty alt", () => {
    const out = evaluateImageAltMissing({ ...PAGE, html: '<img src="a"><img src="b" alt=""><img src="c" alt="ok">' });
    expect(out.map((d) => d.checkCode)).toEqual(["seo_image_alt_missing"]);
    expect(out[0]!.detail.missing).toBe(2);
  });

  it("seo_sitemap_dirty flags cart/query/duplicate/non-https entries", () => {
    const xml = "<urlset><url><loc>https://www.ccpatio.com/cart/</loc></url><url><loc>https://www.ccpatio.com/a/?x=1</loc></url></urlset>";
    expect(evaluateSitemapDirty("https://www.ccpatio.com/sitemap.xml", xml).map((d) => d.checkCode)).toEqual(["seo_sitemap_dirty"]);
    expect(evaluateSitemapDirty("u", "<urlset><loc>https://a/x</loc><loc>https://a/x</loc></urlset>")).toHaveLength(1);
  });

  it("seo_duplicate_title groups pages that share a title", () => {
    const out = evaluateDuplicateTitles([{ url: "u1", html: CLEAN }, { url: "u2", html: CLEAN }, { url: "u3", html: CLEAN.replace("Chair A", "Other") }]);
    expect(out.map((d) => d.checkCode)).toEqual(["seo_duplicate_title"]);
    expect((out[0]!.detail.urls as string[]).sort()).toEqual(["u1", "u2"]);
  });

  it("drafts are deterministic (stable fingerprints) and use only registered codes", () => {
    const a = evaluateSchemaMissing({ ...PAGE, html: "<html></html>" });
    const b = evaluateSchemaMissing({ ...PAGE, html: "<html></html>" });
    expect(a[0]!.artifactFingerprint).toBe(b[0]!.artifactFingerprint);
    expect((SENTINEL_CHECK_CODES as readonly string[]).includes(a[0]!.checkCode)).toBe(true);
  });
});

describe("Phase 6 · probe fetcher method, host lock, budget and zero-egress", () => {
  const ok = () => new Response("<html></html>", { status: 200 });

  it("only ever issues GET to www.ccpatio.com", async () => {
    const fetchImpl = vi.fn(async (_url?: string | URL | Request, _init?: RequestInit) => ok());
    const f = createSeoFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(SEO_PROBE_METHOD).toBe("GET");
    expect((await f.get("https://www.ccpatio.com/a/")).ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeDefined();
    expect(init.body).toBeUndefined();
  });

  it("refuses other hosts, schemes, credentials and look-alikes without calling fetch", async () => {
    const fetchImpl = vi.fn(async (_url?: string | URL | Request, _init?: RequestInit) => ok());
    const f = createSeoFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    for (const url of ["https://ccpatio.com/", "https://evil.com/", "http://www.ccpatio.com/", "https://www.ccpatio.com.evil.com/", "https://u:p@www.ccpatio.com/", "https://hub.ccpatio.com/", "not a url"]) {
      expect(await f.get(url)).toEqual({ ok: false, reason: "host_not_allowed" });
      expect(isAllowedProbeUrl(url)).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not follow a redirect off the host", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.com/x" } }));
    const f = createSeoFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    const res = await f.get("https://www.ccpatio.com/a");
    expect(res).toMatchObject({ ok: true, status: 302, body: "" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops at the per-run URL budget", async () => {
    const fetchImpl = vi.fn(async (_url?: string | URL | Request, _init?: RequestInit) => ok());
    const f = createSeoFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    for (let i = 0; i < SEO_PROBE_MAX_URLS; i += 1) await f.get(`https://www.ccpatio.com/p${i}/`);
    expect(await f.get("https://www.ccpatio.com/extra/")).toEqual({ ok: false, reason: "budget_exhausted" });
    expect(fetchImpl).toHaveBeenCalledTimes(SEO_PROBE_MAX_URLS);
  });

  it("QA_EGRESS_BLOCK=1 short-circuits before any socket would open", async () => {
    const fetchImpl = vi.fn(async (_url?: string | URL | Request, _init?: RequestInit) => ok());
    const f = createSeoFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch, env: { QA_EGRESS_BLOCK: "1" } });
    expect(await f.get("https://www.ccpatio.com/")).toEqual({ ok: false, reason: "qa_egress_block" });
    const run = await runSeoProbes({ env: { QA_EGRESS_BLOCK: "1" }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(run).toEqual({ status: "skipped_qa_egress" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a failed home fetch never resolves or rewrites open issues", async () => {
    const persist = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });
    const out = await runSeoProbes({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      persist,
      loadRows: async () => [row()],
      loadQueue: async () => queueWith({}),
    });
    expect(out).toEqual({ status: "unavailable" });
    expect(persist).not.toHaveBeenCalled();
  });

  it("a successful run evaluates product pages and persists the drafts", async () => {
    const persist = vi.fn(async () => undefined);
    feedsMock.loadPublicCatalog.mockResolvedValueOnce({ status: "ok", ...view([row({ slug: "test-chair" })]) } as never);
    const fetchImpl = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/sitemap.xml")) return new Response("<urlset><loc>https://www.ccpatio.com/cart/</loc></urlset>", { status: 200 });
      if (u.includes("/product/")) return new Response("<html><head><title>T</title></head><body><img src='a'></body></html>", { status: 200 });
      return new Response("<html><head><title>Home</title></head><body><nav><a href='/gone/'>Gone</a></nav></body></html>", { status: u.includes("/gone/") ? 404 : 200 });
    });
    const out = await runSeoProbes({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      persist,
      loadRows: async () => [row({ slug: "test-chair" })],
      loadQueue: async () => queueWith({}),
    });
    expect(out.status).toBe("ok");
    if (out.status !== "ok") return;
    expect(out.byCode.seo_schema_missing).toBe(1);
    expect(out.byCode.seo_nav_dead_link).toBe(1);
    expect(out.byCode.seo_sitemap_dirty).toBe(1);
    expect(persist).toHaveBeenCalledTimes(1);
    for (const call of fetchImpl.mock.calls) expect((call[1] as RequestInit).method).toBe("GET");
  });
});

/* ------------------------------------------------------------------ attribution */

describe("Phase 6 · attribution waterfall and shadow pass", () => {
  it.each([
    [{ gclid: "abc" }, null, "Google Ads"],
    [{ gbraid: "abc" }, null, "Google Ads"],
    [{ wbraid: "abc" }, null, "Google Ads"],
    [{ utmSource: "Google", utmMedium: "CPC" }, null, "Google Ads"],
    [{ utmSource: "google", medium: "pmax" }, null, "Google Ads"],
    [{ utmSource: "gbp" }, null, "Google Business Profile"],
    [{ utmSource: "x", utmMedium: "organic_local" }, null, "Google Business Profile"],
    [{ referrer: "https://chatgpt.com/c/1" }, null, "AI Assistant"], // hygiene-allow
    [{ referrer: "https://www.perplexity.ai/search" }, null, "AI Assistant"],
    [{ referrer: "https://www.google.com/" }, null, "Google Organic"],
    [{ referrer: "https://www.google.co.uk/search" }, null, "Google Organic"],
    [{}, "Google", "Unverified Google"],
    [null, "Google Search", "Unverified Google"],
    [{}, null, "Direct / Other"],
    [{ referrer: "https://notgoogle.com/" }, "Referral", "Direct / Other"],
    [{ referrer: "https://evilchatgpt.com/" }, null, "Direct / Other"],
  ])("%j / %j → %s", (src, staff, expected) => {
    expect(classifyFirstTouch(src as never, staff as string | null)).toBe(expected);
  });

  it("evidence keeps booleans and hostnames only (no click-ID value, no full URL)", () => {
    const ev = buildEvidence({ gclid: "SECRET_CLICK_ID_123", utmSource: "Google!!", utmMedium: "CPC", referrer: "https://www.google.com/search?q=private+words#frag" });
    expect(ev).toEqual({ hasClickId: true, utmSource: "google", utmMedium: "cpc", referrerHost: "www.google.com" });
    expect(JSON.stringify(ev)).not.toMatch(/SECRET_CLICK_ID|private|search|frag|https/);
  });

  it("AC-6.5: staff source Google + empty attributionSource → Unverified Google; zero CRM writes", async () => {
    ghlMock.ghlGet.mockReset();
    ghlMock.ghlPost.mockReset();
    ghlMock.ghlPut.mockReset();
    ghlMock.ghlDelete.mockReset();
    ghlMock.ghlGet.mockResolvedValue({ ok: true, body: { contact: { id: "contact_abc123", source: "Google", attributionSource: {} } }, locationId: "loc" });
    const inserted: unknown[] = [];
    const out = await runAttributionShadowPass({
      env: { ALL_EO_MODE: "live" },
      probe: async () => "ready",
      loadMirrors: async () => [{ wooOrderId: "5001", ghlContactId: "contact_abc123", ghlOpportunityId: null }],
      insertRow: async (r) => void inserted.push(r),
    });
    expect(out).toMatchObject({ status: "ok", mode: "live", evaluated: 1, recorded: 1, byChannel: { "Unverified Google": 1 } });
    expect((inserted[0] as { classifiedChannel: string }).classifiedChannel).toBe("Unverified Google");
    expect(ghlMock.ghlGet).toHaveBeenCalledWith("/contacts/contact_abc123");
    expect(ghlMock.ghlPost).not.toHaveBeenCalled();
    expect(ghlMock.ghlPut).not.toHaveBeenCalled();
    expect(ghlMock.ghlDelete).not.toHaveBeenCalled();
  });

  it("default and any non-live mode: classification only, ZERO database writes", async () => {
    const insertRow = vi.fn();
    const probe = vi.fn(async () => "ready" as const);
    for (const mode of [undefined, "", "log", "LIVE", "disabled"]) {
      const out = await runAttributionShadowPass({
        env: mode === undefined ? {} : { ALL_EO_MODE: mode },
        probe,
        loadMirrors: async () => [{ wooOrderId: "1", ghlContactId: "contact_abc123", ghlOpportunityId: "opp_1" }],
        fetchContact: async () => ({ source: "Google" }),
        insertRow,
      });
      expect(out).toMatchObject({ status: "ok", mode: "log", evaluated: 1, recorded: 0 });
    }
    expect(insertRow).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(allEoMode({})).toBe("log");
    expect(allEoMode({ ALL_EO_MODE: "live" })).toBe("live");
  });

  it("is bounded: at most 50 contacts, only well-formed contact ids, failed reads counted", async () => {
    const mirrors: MirrorRef[] = Array.from({ length: 80 }, (_, i) => ({ wooOrderId: String(i), ghlContactId: `contact_${String(i).padStart(4, "0")}`, ghlOpportunityId: null }));
    mirrors.push({ wooOrderId: "x", ghlContactId: "../../admin", ghlOpportunityId: null });
    const fetchContact = vi.fn(async (id: string) => (id.endsWith("0") ? null : { source: "" }));
    const out = await runAttributionShadowPass({ env: {}, loadMirrors: async () => mirrors, fetchContact });
    expect(fetchContact.mock.calls.length).toBe(ATTRIBUTION_SHADOW_MAX_CONTACTS);
    expect(fetchContact.mock.calls.some(([id]) => id.includes("."))).toBe(false);
    expect(out).toMatchObject({ status: "ok", evaluated: 45, fetchFailures: 5 });
  });

  it("QA_EGRESS_BLOCK=1 returns before reading any mirror or contact", async () => {
    const loadMirrors = vi.fn();
    expect(await runAttributionShadowPass({ env: { QA_EGRESS_BLOCK: "1", ALL_EO_MODE: "live" }, loadMirrors })).toEqual({ status: "skipped_qa_egress" });
    expect(loadMirrors).not.toHaveBeenCalled();
  });

  it("evaluateContact ignores unknown payload keys and never stores raw values", () => {
    const row = evaluateContact(
      { wooOrderId: "9", ghlContactId: "contact_abc123", ghlOpportunityId: null },
      { source: "Facebook <script>", email: "x@example.invalid", attributionSource: { gclid: "G123", creditCard: "4111", utmSource: "google", utmMedium: "cpc" } },
      "log",
    );
    expect(row.classifiedChannel).toBe("Google Ads");
    const flat = JSON.stringify(row);
    expect(flat).not.toMatch(/G123|4111|example\.invalid|<script>/);
  });
});

/* ------------------------------------------------------------------ static guards */

function listFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) listFiles(rel, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel);
  }
  return out;
}

const PHASE6_FILES = [
  ...listFiles("src/server/seo"),
  ...listFiles("src/app/api/feeds"),
  ...listFiles("src/app/api/m/diagnostics"),
  "src/server/sentinel/seo-probes.ts",
  "src/server/ghl/first-touch-attribution.ts",
  "src/inngest/sentinel-seo-daily.ts",
];

describe("Phase 6 · static guardrails", () => {
  it("no Phase 6 module imports the internal staff brand config", () => {
    for (const rel of PHASE6_FILES) expect(read(rel), rel).not.toMatch(/anvil-config/);
    const importers = listFiles("src").filter((rel) => /from\s+["']@\/lib\/brand\/anvil-config["']/.test(read(rel)));
    for (const rel of importers) expect(PHASE6_FILES, rel).not.toContain(rel);
    expect(importers.length).toBeLessThanOrEqual(6);
  });

  it("first-touch-attribution imports no CRM write helper", () => {
    const src = read("src/server/ghl/first-touch-attribution.ts");
    expect(src).toMatch(/import \{ asGhlRecord, ghlGet \} from "@\/server\/ghl\/private-api"/);
    for (const rel of ["src/server/ghl/first-touch-attribution.ts", "src/inngest/sentinel-seo-daily.ts"]) {
      expect(read(rel), rel).not.toMatch(/ghlPost|ghlPut|ghlDelete|createGhlContactRaw|updateGhlContactFieldsRaw|appendGhlContactTagsRaw|createGhlContactNoteRaw|updateOpportunityValue/);
    }
  });

  it("public feed SQL selects no cost / margin / wholesale / supplier / inventory / note column and is bounded", () => {
    const src = read("src/server/seo/public-catalog-feeds.ts");
    const start = src.indexOf("export async function loadPublicCatalogRows");
    const end = src.indexOf("export type PublicCatalogLoad");
    const sqlBlock = src.slice(start, end);
    expect(sqlBlock.length).toBeGreaterThan(500);
    expect(sqlBlock).toMatch(/\.limit\(PUBLIC_FEED_ROW_LIMIT\)/);
    expect(sqlBlock).toMatch(/third_party_sources\.vendor_name/);
    expect(sqlBlock).not.toMatch(/wholesale|base_cost|\.cost\b|margin|vendor_sku|country_of_origin|katana|inventory|internal_note|mia_notes|\.msrp\b/i);
    expect(sqlBlock).not.toMatch(/\.select\(\)/);
    expect(sqlBlock).toMatch(/archived_at/);
    expect(sqlBlock).toMatch(/is_active/);
  });

  it("every Phase 6 query is bounded and no bare select()/returning() touches an existing table", () => {
    for (const rel of PHASE6_FILES) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/\.select\(\)/);
      expect(src, rel).not.toMatch(/\.returning\(\)/);
    }
    expect(read("src/server/ghl/first-touch-attribution.ts")).toMatch(/\.limit\(ATTRIBUTION_SHADOW_MAX_CONTACTS\)/);
    expect(read("src/server/seo/public-catalog-feeds.ts")).toMatch(/\.groupBy\(sentinel_issues\.check_code\)\s*\.limit\(20\)/);
  });

  it("Phase 6 never issues a non-GET outbound request", () => {
    for (const rel of PHASE6_FILES) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
      expect(src, rel).not.toMatch(/\.(post|put|patch|delete)\(/);
    }
  });

  it("no feed or diagnostics code reads a body or trusts a raw Number(header)", () => {
    for (const rel of PHASE6_FILES) {
      expect(read(rel), rel).not.toMatch(/request\.(text|json|formData|arrayBuffer)\(/);
      expect(read(rel), rel).not.toMatch(/Number\(\s*(?:req|request)[\w.]*headers\.get/);
    }
  });

  it("Feeds copy is plain English (no banned jargon) and the /m/apps tile is feeds_sentinel-gated", () => {
    const feedsKeys = Object.entries(M_COPY).filter(([k]) => /^(feeds|appsFeeds)/.test(k));
    expect(feedsKeys.length).toBeGreaterThanOrEqual(20);
    for (const [k, v] of feedsKeys) expect(findBannedUiJargon(String(v)), k).toEqual([]);
    for (const term of BANNED_STAFF_UI_JARGON) {
      expect(JSON.stringify(feedsKeys).toLowerCase()).not.toContain(term.toLowerCase());
    }
    const apps = read("src/app/(phone)/m/apps/page.tsx");
    expect(apps).toMatch(/const showFeedsTile = auth\.staff\.features\.includes\("feeds_sentinel"\)/);
    expect(apps).toMatch(/\{showFeedsTile \? \(/);
    expect(apps).toMatch(/data-m-app-tile="feeds"/);
    expect(apps).toMatch(/loadFeedsCard\(showFeedsTile\)/);
    expect(apps).toMatch(/await requireMobileStaff\("\/m\/apps"\)/);
    expect(apps).not.toMatch(/fetch\(/);
  });

  it("zero-touch: the plugin zip was unchanged across Phase 6's own commit range (a1d6c96..3b031c0)", () => {
    const out = execFileSync("git", ["diff", "--name-only", BASE_COMMIT, "3b031c0", "--", "src/server/shipping/woo-shipping-plugin-zip.ts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(out.trim()).toBe("");
  });

  it("zero-touch: anvil config, partner-facing routes, proxy, env, package files and the order/ledger vault are unchanged", () => {
    const protectedPaths = [
      "src/lib/brand/anvil-config.ts",
      "src/app/api/auth/staff/members/route.ts",
      "src/app/(phone)/m/m-theme.css",
      "src/proxy.ts",
      "package.json",
      "package-lock.json",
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
      "src/server/ghl/ecom-order-upsert.ts",
      "src/server/woocommerce/woo-rest-client.ts",
    ];
    const out = execFileSync("git", ["diff", "--name-only", BASE_COMMIT, "--", ...protectedPaths], { cwd: ROOT, encoding: "utf8" });
    expect(out.trim()).toBe("");
  });

  it("the sealed anvil-config importer allow-list is intact (Phase 6 added no importer)", () => {
    const allowed = new Set([
      "src/app/(phone)/m/layout.tsx",
      "src/app/(phone)/m/login/page.tsx",
      "src/app/(phone)/m/apps/page.tsx",
      "src/app/(phone)/m/page.tsx",
      "src/app/manifest.ts",
      "src/app/(phone)/m/icon/[size]/route.tsx",
    ]);
    for (const rel of listFiles("src")) {
      if (/anvil-config/.test(read(rel)) && !rel.endsWith("anvil-config.ts")) expect(allowed.has(rel), rel).toBe(true);
    }
  });

  it("the plugin zip at the Phase 6 seal (3b031c0) had no JSON-LD hook or llms handler (both arrive in Phase 7 v1.8.23)", () => {
    const src = execFileSync("git", ["show", "3b031c0:src/server/shipping/woo-shipping-plugin-zip.ts"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(src.length).toBeGreaterThan(1000);
    expect(src).not.toMatch(/ccpatio_hub_jsonld_live|ccpatio_hub_llms_proxy/);
  });

  it("the run registers the new cron next to the existing Sentinel functions", () => {
    const fns = read("src/inngest/functions.ts");
    expect(fns).toMatch(/import \{ sentinelSeoDailyProbe \} from "\.\/sentinel-seo-daily"/);
    expect(fns).toMatch(/sentinelDailyPhase1Sweep,\n\s+sentinelSeoDailyProbe,/);
    expect(read("src/inngest/sentinel-seo-daily.ts")).toMatch(/SENTINEL_SEO_DAILY_CRON = "0 13 \* \* \*"/);
  });

  it("no literal email address appears in Phase 6 source or this test's fixtures beyond .invalid", () => {
    const emailRe = /[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    for (const rel of [...PHASE6_FILES, "tests/phase6-all-eo.test.ts"]) {
      const text = read(rel).replace(/@\/(?:server|lib|app|inngest)[^"']*/g, "").replace(/u:p@/g, "");
      expect(emailRe.test(text), rel).toBe(false);
    }
  });

  it("the roster constants used here are not leaked into any feed", () => {
    const body = [buildMerchantXml(view(manyRows(3)).items), buildLlmsFullTxt(view(manyRows(3)).items)].join("\n");
    for (const e of [...ECOMMERCE_CATALOG_APPROVER_EMAILS, ...HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email)]) {
      expect(body.toLowerCase()).not.toContain(e.toLowerCase());
    }
    expect(containsBannedBrandTerm("Made by Anvil")).toBe(true);
    expect(containsBannedBrandTerm("CC Patio")).toBe(false);
  });
});
