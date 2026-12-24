/**
 * Phase 6 Stage 4 adversarial QC: one regression test per repair (docs/aar/PHASE_6_BUILDER_AAR.md §6).
 * Pure and injected-dependency tests only: no live DB, no network, no outbound writes.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/db/client", () => ({
  getDb: () => {
    throw new Error("db is not available in unit tests");
  },
  closeDb: async () => undefined,
}));

const authMock = vi.hoisted(() => ({ requireMobileStaff: vi.fn() }));
vi.mock("@/server/staff/m-route-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/staff/m-route-auth")>();
  return { ...actual, requireMobileStaff: authMock.requireMobileStaff };
});

const feedsMock = vi.hoisted(() => ({ loadFeedsDiagnostics: vi.fn() }));
vi.mock("@/server/seo/public-catalog-feeds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/seo/public-catalog-feeds")>();
  return { ...actual, loadFeedsDiagnostics: feedsMock.loadFeedsDiagnostics };
});

import { GET as diagnosticsGet } from "@/app/api/m/diagnostics/feeds/route";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import { buildEvidence, evaluateContact, label } from "@/server/ghl/first-touch-attribution";
import type { SentinelIssueDraft } from "@/server/sentinel/tier1Scanner";
import {
  evaluateSchemaPriceMismatch,
  isAllowedProbeUrl,
  runSeoProbes,
  withoutSuppressed,
} from "@/server/sentinel/seo-probes";
import { suppressionKey } from "@/server/sentinel/suppressions";
import {
  buildLlmsFullTxt,
  buildMerchantXml,
  buildPublicCatalogView,
  FEED_EXCLUSION_REASON_COPY,
  feedDimIn,
  feedWeightLb,
  type FeedExclusionReason,
  type PublicCatalogRow,
} from "@/server/seo/public-catalog-feeds";
import type { LoadedReviewQueue, ReviewBucket } from "@/server/ecommerce/catalog-review-queue";
import { REVIEW_BUCKETS } from "@/server/ecommerce/catalog-review-queue";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function row(over: Partial<PublicCatalogRow> = {}): PublicCatalogRow {
  return {
    globalSku: "FIN-QCR-CHR-36X36",
    wooSku: null,
    productName: "QC Repair Chair",
    storefrontDisplayTitle: null,
    slug: "qc-repair-chair",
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
    wooProductId: "39001",
    vendorName: null,
    fgcImageUrl: "https://www.ccpatio.com/wp-content/uploads/qc-chair.jpg",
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

function queueWith(skus: Partial<Record<ReviewBucket, string[]>> = {}): LoadedReviewQueue {
  const cards = Object.fromEntries(REVIEW_BUCKETS.map((b) => [b, (skus[b] ?? []).map((globalSku) => ({ globalSku }))]));
  const available = Object.fromEntries(REVIEW_BUCKETS.map((b) => [b, true]));
  return { status: "ok", queue: { cards, available } as never, harvestGeneratedAt: null };
}

/* ------------------------------------------------------------------ QC-P6-01 dimension parsing */

describe("QC-P6-01 · free-text sizes are parsed, never digit-squashed", () => {
  it("feedDimIn keeps plain inch values and drops anything it cannot read safely", () => {
    expect(feedDimIn("42")).toBe(42);
    expect(feedDimIn('42"')).toBe(42);
    expect(feedDimIn("36.5 in")).toBe(36.5);
    expect(feedDimIn("40.00")).toBe(40);
    expect(feedDimIn(38)).toBe(38);
    expect(feedDimIn("42 1/2")).toBeNull();
    expect(feedDimIn("42 x 36")).toBeNull();
    expect(feedDimIn("")).toBeNull();
    expect(feedDimIn(null)).toBeNull();
    expect(feedWeightLb("73 lbs")).toBe(73);
    expect(feedWeightLb("1,250 lb")).toBe(1250);
  });

  it("a legacy '42 1/2' text size is omitted from the feed instead of becoming 4212 inches", () => {
    const v = buildPublicCatalogView(
      [
        row({
          overallWidthIn: null,
          overallDepthIn: null,
          overallHeightIn: null,
          legacyLength: "42 1/2",
          legacyDepth: '36"',
          legacyHeight: "30 in",
          shipLengthIn: null,
          shipWidthIn: null,
          shipHeightIn: null,
          freightAutoDerived: false,
        }),
      ],
      new Set(),
    );
    expect(v.items).toHaveLength(1);
    const item = v.items[0]!;
    expect(item.net.lengthIn).toBeNull();
    expect(item.net.widthIn).toBe(36);
    expect(item.net.heightIn).toBe(30);
    const xml = buildMerchantXml(v.items);
    expect(xml).not.toMatch(/4212/);
    expect(xml).toContain("<g:product_width>36 in</g:product_width>");
    expect(xml).not.toContain("<g:product_length>");
  });
});

/* ------------------------------------------------------------------ QC-P6-02 launch cohort */

describe("QC-P6-02 · only the buy-online cohort reaches a public feed", () => {
  it("a showroom-quote (later / blank) listing is held back with a plain-English reason", () => {
    const v = buildPublicCatalogView(
      [
        row(),
        row({ globalSku: "FIN-QCR-SOF-84X36", slug: "qc-sofa", wooProductId: "39002", launchPhase: "later" }),
        row({ globalSku: "FIN-QCR-TAB-48X48", slug: "qc-table", wooProductId: "39003", launchPhase: null }),
      ],
      new Set(),
    );
    expect(v.items.map((i) => i.sku)).toEqual(["FIN-QCR-CHR-36X36"]);
    expect(v.excluded).toEqual([
      { sku: "FIN-QCR-SOF-84X36", reason: "not_sold_online" },
      { sku: "FIN-QCR-TAB-48X48", reason: "not_sold_online" },
    ]);
    const bodies = [buildMerchantXml(v.items), buildLlmsFullTxt(v.items)].join("\n");
    expect(bodies).not.toMatch(/FIN-QCR-SOF|FIN-QCR-TAB|qc-sofa|qc-table/);
  });

  it("the public SQL selects launch_phase (and still no cost or note column)", () => {
    const src = read("src/server/seo/public-catalog-feeds.ts");
    const block = src.slice(src.indexOf("export async function loadPublicCatalogRows"), src.indexOf("export type PublicCatalogLoad"));
    expect(block).toMatch(/launchPhase: ecommerce_listings\.launch_phase/);
    expect(block).not.toMatch(/wholesale|mia_notes|\.cost\b|margin/i);
  });

  it("every exclusion reason has plain-English copy, also on the diagnostics route", async () => {
    const reasons: FeedExclusionReason[] = [
      "not_sold_online",
      "open_review_card",
      "no_image",
      "no_price",
      "no_link",
      "brand_unresolved",
      "internal_test_sku",
      "brand_text_leak",
    ];
    expect(Object.keys(FEED_EXCLUSION_REASON_COPY).sort()).toEqual([...reasons].sort());
    for (const r of reasons) {
      expect(FEED_EXCLUSION_REASON_COPY[r]).toBeTruthy();
      expect(findBannedUiJargon(FEED_EXCLUSION_REASON_COPY[r]), r).toEqual([]);
    }
    expect(findBannedUiJargon(M_COPY.feedsHeldBackWhy)).toEqual([]);

    authMock.requireMobileStaff.mockResolvedValue({ ok: true, staff: {} });
    feedsMock.loadFeedsDiagnostics.mockResolvedValue({
      status: "ok",
      mode: "log",
      ready: 1,
      excluded: 1,
      excludedByReason: { not_sold_online: 1 },
      excludedList: [{ sku: "FIN-QCR-SOF-84X36", reason: "not_sold_online" }],
      standIn3dSuppressed: 0,
      seo: null,
      attribution: { status: "pending_migration" },
    });
    const body = await (await diagnosticsGet()).json();
    expect(body.excludedList[0].message).toBe(M_COPY.feedsReasonNotOnline);
    expect(body.attribution).toEqual({ status: "pending_migration", message: M_COPY.migrationPending });
  });

  it("the /m/apps Feeds card renders the held-back reasons in plain English", () => {
    const apps = read("src/app/(phone)/m/apps/page.tsx");
    expect(apps).toMatch(/data-m-feeds-reasons="true"/);
    expect(apps).toMatch(/FEED_EXCLUSION_REASON_COPY\[reason\]/);
    expect(apps).toMatch(/M_COPY\.feedsHeldBackWhy/);
    // The count pill stays on the same line as a long reason (no wrapped pill on 390px phones).
    expect(apps).toMatch(/data-m-feeds-reason=\{reason\}/);
    expect(apps).toMatch(/flexWrap: "nowrap"/);
  });
});

/* ------------------------------------------------------------------ QC-P6-03 variant prices */

const VARIANT_PAGE = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"ProductGroup","hasVariant":[{"@type":"Product","offers":{"@type":"Offer","price":"1200.00"}},{"@type":"Product","offers":{"@type":"Offer","price":"1500.00"}}]}</script></head><body></body></html>`;

describe("QC-P6-03 · a variable product page is not a price-mismatch hard block", () => {
  const base = { url: "https://www.ccpatio.com/product/qc-sofa/", isProductPage: true, wooProductId: 39010, sku: "FIN-QCR-SOF-72X36" } as const;

  it("every variant price that matches a Hub price is accepted", () => {
    expect(evaluateSchemaPriceMismatch({ ...base, html: VARIANT_PAGE, expectedPriceUsd: 1200, expectedPricesUsd: [1200, 1500] })).toEqual([]);
  });

  it("a price that matches no variant (for example tax-inflated) is still a block", () => {
    const taxed = VARIANT_PAGE.replace('"1500.00"', '"1636.50"');
    const out = evaluateSchemaPriceMismatch({ ...base, html: taxed, expectedPriceUsd: 1200, expectedPricesUsd: [1200, 1500] });
    expect(out).toHaveLength(1);
    expect(out[0]!.severity).toBe("block");
    expect(out[0]!.detail.found).toEqual([1636.5]);
  });

  it("the runner passes every variant price that shares a product page", async () => {
    const rows = [
      row({ globalSku: "FIN-QCR-SOF-72X36", slug: "qc-sofa", wooProductId: "39010", aluminumMsrp: "1200.00" }),
      row({ globalSku: "FIN-QCR-SOF-84X36", slug: "qc-sofa", wooProductId: "39010", aluminumMsrp: "1500.00" }),
    ];
    const persist = vi.fn(async (_drafts: SentinelIssueDraft[]) => undefined);
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/product/qc-sofa/")) return new Response(VARIANT_PAGE, { status: 200 });
      return new Response("<html><head><title>Home</title></head><body></body></html>", { status: 200 });
    });
    const out = await runSeoProbes({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      persist,
      loadRows: async () => rows,
      loadQueue: async () => queueWith(),
    });
    expect(out.status).toBe("ok");
    if (out.status !== "ok") return;
    expect(out.byCode.seo_schema_price_mismatch ?? 0).toBe(0);
    expect(fetchImpl.mock.calls.filter((c) => String(c[0]).includes("/product/qc-sofa/"))).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ QC-P6-04 Tier-1 cross-talk */

describe("QC-P6-04 · the Tier-1 scan never resolves the daily SEO findings", () => {
  it("its resolve sweep excludes every seo_* code", () => {
    const src = read("src/server/sentinel/tier1Scanner.ts");
    const sweep = src.slice(src.indexOf("// Persist issues for this run"), src.indexOf("for (const issue of openIssues)"));
    expect(sweep).toMatch(/notInArray\(sentinel_issues\.check_code, \[\.\.\.ALL_EO_SENTINEL_CHECK_CODES\]\)/);
    expect(sweep).toMatch(/inArray\(sentinel_issues\.woo_product_id, scannedIds\)/);
  });
});

/* ------------------------------------------------------------------ QC-P6-05 suppressions */

describe("QC-P6-05 · SEO findings staff accepted stay accepted", () => {
  const draft = (wooProductId: number | null, fp: string): SentinelIssueDraft => ({
    wooProductId,
    familySku: null,
    checkCode: "seo_image_alt_missing",
    severity: "warn",
    title: "t",
    detail: {},
    artifactFingerprint: fp,
    fixRoute: {},
  });

  it("drops a suppressed product finding and keeps site-wide and unsuppressed ones", () => {
    const suppressed = new Set([suppressionKey(39001, "seo_image_alt_missing", "fp-a")]);
    const out = withoutSuppressed([draft(39001, "fp-a"), draft(39001, "fp-b"), draft(null, "fp-a")], suppressed);
    expect(out.map((d) => `${d.wooProductId}:${d.artifactFingerprint}`)).toEqual(["39001:fp-b", "null:fp-a"]);
  });

  it("persistSeoIssues reads the active suppressions before writing", () => {
    const src = read("src/server/sentinel/seo-probes.ts");
    const persist = src.slice(src.indexOf("export async function persistSeoIssues"), src.indexOf("export async function runSeoProbes"));
    expect(persist.indexOf("listActiveSuppressions()")).toBeGreaterThan(-1);
    expect(persist.indexOf("listActiveSuppressions()")).toBeLessThan(persist.indexOf(".update(sentinel_issues)"));
  });
});

/* ------------------------------------------------------------------ QC-P6-06 port lock */

describe("QC-P6-06 · the probe host lock also refuses explicit ports", () => {
  it("only the default https port on www.ccpatio.com is allowed", () => {
    expect(isAllowedProbeUrl("https://www.ccpatio.com/shop/")).toBe(true);
    expect(isAllowedProbeUrl("https://www.ccpatio.com:8443/shop/")).toBe(false);
    expect(isAllowedProbeUrl("https://www.ccpatio.com:443/shop/")).toBe(true); // URL normalises :443 away
  });
});

/* ------------------------------------------------------------------ QC-P6-07 attribution PII */

describe("QC-P6-07 · the attribution shadow log never stores PII-looking free text", () => {
  const ref = { wooOrderId: "90001", ghlContactId: "qaContact0001", ghlOpportunityId: null };

  it("label drops emails, phones and street lines but keeps marketing labels", () => {
    expect(label("Google Ads")).toBe("google ads");
    expect(label("cpc")).toBe("cpc");
    expect(label("someone@example.invalid")).toBeNull();
    expect(label("Call 480 555 0100")).toBeNull();
    expect(label("(480) 555-0100")).toBeNull();
    expect(label("Referred at 123 Main St")).toBeNull();
  });

  it("classification still uses the staff text, but only the clean label is stored", () => {
    const row = evaluateContact(ref, { source: "Google - call back 480-555-0100" }, "log");
    expect(row.classifiedChannel).toBe("Unverified Google");
    expect(row.staffEnteredSource).toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/480|555|0100/);
    const plain = evaluateContact(ref, { source: "Google" }, "log");
    expect(plain.staffEnteredSource).toBe("google");
  });

  it("UTM evidence that carries an email is dropped", () => {
    const ev = buildEvidence({ utmSource: "newsletter", utmMedium: "someone@example.invalid" });
    expect(ev).toEqual({ hasClickId: false, utmSource: "newsletter", utmMedium: null, referrerHost: null });
  });
});

/* ------------------------------------------------------------------ QC-P6-08 legacy guard + files */

describe("QC-P6-08 · the Phase 5.1 guard still freezes every pre-existing migration", () => {
  it("protects 0000-0099 and snapshots, and lets only new 0100+ files through", () => {
    const src = read("tests/phase5b-master-catalog-unblock.test.ts");
    const sqlRe = /^src\/server\/db\/migrations\/00\d\d_[^/]+\.sql$/;
    const snapRe = /^src\/server\/db\/migrations\/meta\/\d{4}_snapshot\.json$/;
    expect(src).toContain(String(sqlRe));
    expect(src).toContain(String(snapRe));
    expect(sqlRe.test("src/server/db/migrations/0099_order_crate_audits.sql")).toBe(true);
    expect(sqlRe.test("src/server/db/migrations/0005_anything.sql")).toBe(true);
    expect(sqlRe.test("src/server/db/migrations/0100_all_eo_attribution_shadow_log.sql")).toBe(false);
    expect(snapRe.test("src/server/db/migrations/meta/0060_snapshot.json")).toBe(true);
  });

  it("schema.ts keeps its trailing newline and LF endings", () => {
    const schema = read("src/server/db/schema.ts");
    expect(schema.endsWith("\n")).toBe(true);
    expect(schema).not.toContain("\r");
  });
});
