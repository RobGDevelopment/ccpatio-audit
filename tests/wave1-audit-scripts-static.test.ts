import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateQboCoaIdentity,
  parseUtcIsoMs,
  queryWebhookLagRows,
  summarizeWebhookLagMinutes,
  type QboAccountSummary,
} from "../scripts/audit/preflight-qbo-and-integrations-golive";
import { selectSectionHMissingShippingRows } from "../scripts/audit/export-catalog-reconciliation-pack";
import { loadReviewQueue } from "../src/server/ecommerce/catalog-review-queue";
import type { PublicCatalogRow } from "../src/server/seo/public-catalog-feeds";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const ALL_AUDITED_SCRIPTS = [
  "scripts/audit/preflight-qbo-and-integrations-golive.ts",
  "scripts/audit/export-catalog-reconciliation-pack.ts",
  "scripts/audit/verify-live-v1823.ts",
  "scripts/audit/all-eo-forensic-audit.ts",
] as const;

describe("Wave 1 read-only audit scripts static guards", () => {
  it.each(ALL_AUDITED_SCRIPTS)(
    "%s enforces GET-only fetch guard, read-only SQL, 8000ms timeout, LIMITs, and zero forbidden patterns",
    (relPath) => {
      const src = read(relPath);

      // No server-only import (unresolvable under Vitest)
      expect(src).not.toMatch(/import\s+["']server-only["']/);

      // No console log/debug/error/warn calls or debugger statements
      expect(src).not.toMatch(/\bconsole\.(log|debug|error|warn)\s*\(/);
      expect(src).not.toMatch(/\bdebugger\b/);
      expect(src).toContain("process.stdout.write");

      // No SELECT *
      expect(src).not.toMatch(/\bselect\s+\*/i);

      // Guarded GET-only global fetch + startup self-test
      expect(src).toContain("globalThis.fetch =");
      expect(src).toMatch(/method\s*!==\s*"GET"/);
      expect(src).toContain("AUDIT GUARD");

      // Strict 8000ms outbound HTTP timeout & bounded SQL LIMITs
      expect(src).toContain("AbortSignal.timeout(8000)");
      expect(src).toMatch(/\blimit\s+\d+/i);

      // No barrel imports from @/lib/katana or @/server/db
      expect(src).not.toMatch(/from\s+["'][^"']*\/lib\/katana["']/);
      expect(src).not.toMatch(/from\s+["'][^"']*\/server\/db["']/);

      // Single-connection read-only Postgres transaction + explicit read-only assertion
      expect(src).toMatch(/max:\s*1/);
      expect(src).toMatch(/prepare:\s*false/);
      expect(src).toContain('begin("read only"');
      expect(src).toMatch(/show transaction_read_only/i);
      expect(src).toMatch(/transaction_read_only\s*!==\s*"on"/);

      // No outbound HTTP write methods or DB mutations in script source
      expect(src).not.toMatch(
        /\b(INSERT\s+INTO|UPDATE\s+[a-z_][a-z0-9_]*\s+SET|DELETE\s+FROM|DROP\s+(?:TABLE|INDEX|VIEW|SCHEMA)|ALTER\s+(?:TABLE|INDEX|VIEW|SCHEMA)|TRUNCATE\s+)\b/i,
      );
    },
  );

  it("preflight-qbo-and-integrations-golive.ts covers A-1..A-9, I-1..I-8, I-1b, strict exit, and CLI flags", () => {
    const src = read("scripts/audit/preflight-qbo-and-integrations-golive.ts");
    for (const id of [
      "A-1",
      "A-2",
      "A-3",
      "A-4",
      "A-5",
      "A-6",
      "A-7",
      "A-8",
      "A-9",
      "I-1",
      "I-1b",
      "I-2",
      "I-3",
      "I-4",
      "I-5",
      "I-6",
      "I-7",
      "I-8",
    ]) {
      expect(src).toContain(`"${id}"`);
    }
    expect(src).toContain("--json");
    expect(src).toContain("--expect-live");
    expect(src).toContain("--allow-warn");
    expect(src).toContain("--export-burn-in");
    expect(src).toContain("qbo-burn-in.csv");
    expect(src).toContain("pg_try_advisory_xact_lock");
    expect(src).toContain("AccountSubType");
    // Exit 1 on WARN unless --allow-warn is passed
    expect(src).toMatch(/failCount\s*>\s*0\s*\|\|\s*\(!args\.allowWarn\s*&&\s*warnCount\s*>\s*0\)/);
    // I-2 does not treat 401 as PASS
    expect(src).not.toMatch(/pluginRes\.status\s*===\s*200\s*\|\|\s*pluginRes\.status\s*===\s*401\s*\?\s*"PASS"/);
  });

  it("all-eo-forensic-audit.ts has no hardcoded GHL location, no N+1 contact loop, and 8000ms browser timeout", () => {
    const src = read("scripts/audit/all-eo-forensic-audit.ts");
    expect(src).not.toContain("5N8TZzI6eW96vKo0ffED");
    expect(src).toContain("GHL_LOCATION_ID");
    expect(src).toContain("timeout: 8000");
    expect(src).not.toContain("timeout: 45_000");
    expect(src).not.toContain("60_000");
    expect(src).not.toMatch(/\/contacts\/\$\{encodeURIComponent/);
  });

  it("export-catalog-reconciliation-pack.ts covers sections A through I, README.md, and excludes last_error", () => {
    const src = read("scripts/audit/export-catalog-reconciliation-pack.ts");
    for (const file of [
      "section-a-27862-naming.csv",
      "section-b-missing-prices.csv",
      "section-c-divergent-later.csv",
      "section-d-channel-sync-failures.csv",
      "section-e-28199.csv",
      "section-f-orphans-and-30749-28227-27945.csv",
      "section-g-fin-brv-swg-72x12-photo.csv",
      "section-h-feed-missing-shipping.csv",
      "section-i-top20-parents-faq-template.csv",
      "README.md",
    ]) {
      expect(src).toContain(file);
    }
    expect(src).not.toContain("last_error");
    expect(src).toContain("buildPublicCatalogView");
    expect(src).toContain("loadReviewQueue");
    expect(src).toContain("selectSectionHMissingShippingRows");
  });

  it.each(ALL_AUDITED_SCRIPTS)(
    "%s has no JS-eaten single-backslash regex escapes inside tx/sqlTag template literals",
    (relPath) => {
      const src = read(relPath);
      const txTemplates = [...src.matchAll(/(?:tx|sqlTag)`([\s\S]*?)`/g)];
      for (const match of txTemplates) {
        const body = match[1] ?? "";
        expect(body).not.toMatch(/\\d|\\s|\\w|\\\./);
        expect(body).not.toContain("^d");
        expect(body).not.toContain(":\\d");
      }
    },
  );

  it("verify-live-v1823.ts supports --bust and 8000ms Playwright navigation", () => {
    const src = read("scripts/audit/verify-live-v1823.ts");
    expect(src).toContain("--bust=");
    expect(src).toContain("timeout: 8000");
    expect(src).toMatch(/attempt\s*<=\s*2/);
  });
});

describe("Preflight I-1b UTC lag calculation (TZ-invariant)", () => {
  it("computes lag in UTC without local-timezone +420min drift under America/Phoenix", () => {
    const prevTz = process.env.TZ;
    process.env.TZ = "America/Phoenix";
    try {
      expect(parseUtcIsoMs("2026-12-26T18:00:00")).toBe(Date.parse("2026-12-26T18:00:00Z"));
      expect(parseUtcIsoMs("2026-12-26 18:00:30")).toBe(Date.parse("2026-12-26T18:00:30Z"));

      // Rows with SQL-computed lag_min (primary path)
      const fromSql = summarizeWebhookLagMinutes([
        { lag_min: 0.5, created_at_utc_iso: "2026-12-26T18:00:30.000Z", date_created_gmt: "2026-12-26T18:00:00" },
        { lag_min: "1.5", created_at_utc_iso: "2026-12-26T18:01:30.000Z", date_created_gmt: "2026-12-26T18:00:00" },
        { lag_min: null, created_at_utc_iso: "2026-12-26T18:02:00.000Z", date_created_gmt: null },
      ]);
      expect(fromSql.samples).toBe(2);
      expect(fromSql.medianLag).toBeCloseTo(1.5, 5);
      expect(fromSql.maxLag).toBeCloseTo(1.5, 5);

      // Rows falling back to explicit UTC ISO strings (also invariant to TZ=America/Phoenix)
      const fromIso = summarizeWebhookLagMinutes([
        { created_at_utc_iso: "2026-12-26T18:00:30.000Z", date_created_gmt: "2026-12-26T18:00:00" },
        { created_at_utc_iso: "2026-12-26T18:01:00.000Z", date_created_gmt: "2026-12-26T18:00:00Z" },
      ]);
      expect(fromIso.samples).toBe(2);
      expect(fromIso.lagsMin).toEqual([0.5, 1]);
      expect(fromIso.medianLag).toBe(1);
      expect(fromIso.maxLag).toBe(1);
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
  });

  it("preserves POSIX regex character classes in the cooked I-1b SQL string and matches sample date_created_gmt formats", async () => {
    let cookedSql = "";
    await queryWebhookLagRows((strings) => {
      cookedSql = strings.join("?");
      return Promise.resolve([]);
    });

    expect(cookedSql).toContain("[0-9]{4}-[0-9]{2}-[0-9]{2}");
    expect(cookedSql).toContain("event_name like '%order.created%'");
    expect(cookedSql).not.toContain("^d");
    expect(cookedSql).not.toContain(":d");
    expect(cookedSql).not.toMatch(/\\d|\\\./);

    const regexMatches = [...cookedSql.matchAll(/~\s*'([^']+)'/g)].map((m) => m[1]!);
    expect(regexMatches).toHaveLength(2);
    const fullTimestampRe = new RegExp(regexMatches[0]!);
    const tzSuffixRe = new RegExp(regexMatches[1]!);

    expect(fullTimestampRe.test("2026-12-26T10:15:30")).toBe(true);
    expect(tzSuffixRe.test("2026-12-26T10:15:30")).toBe(false);

    expect(fullTimestampRe.test("2026-12-26T10:15:30.123Z")).toBe(true);
    expect(tzSuffixRe.test("2026-12-26T10:15:30.123Z")).toBe(true);

    expect(fullTimestampRe.test("2026-12-26 10:15:30+00:00")).toBe(true);
    expect(tzSuffixRe.test("2026-12-26 10:15:30+00:00")).toBe(true);

    expect(fullTimestampRe.test("d2026-12-26T10:15:30")).toBe(false);
    expect(fullTimestampRe.test("not-a-date")).toBe(false);
  });
});

describe("Catalog reconciliation Section H fail-closed guard", () => {
  const sampleRow: PublicCatalogRow = {
    globalSku: "FIN-TST-CHA-24X24",
    wooSku: "FIN-TST-CHA-24X24",
    productName: "Test Lounge Chair",
    storefrontDisplayTitle: "Test Lounge Chair",
    slug: "test-lounge-chair",
    productUrl: "https://www.ccpatio.com/product/test-lounge-chair/",
    collectionLabel: "Test",
    aluminumMsrp: "1499.00",
    launchPhase: "phase_1",
    marketingDescription: "Test outdoor chair.",
    seoDescription: "Test outdoor chair.",
    galleryImageUrls: ["https://www.ccpatio.com/wp-content/uploads/test.jpg"],
    faqs: [],
    videoUrl: null,
    isActive: true,
    archivedAt: null,
    wooProductId: "99001",
    vendorName: "CC Patio",
    fgcImageUrl: null,
    legacyLength: null,
    legacyDepth: null,
    legacyHeight: null,
    legacyWeight: null,
    overallWidthIn: 24,
    overallDepthIn: 24,
    overallHeightIn: 32,
    diameterIn: null,
    netWeightLbs: 35,
    shipLengthIn: null,
    shipWidthIn: null,
    shipHeightIn: null,
    shipWeightLb: null,
    freightAutoDerived: false,
  };

  it("throws explicit fail-closed error when blockedSkusFromQueue returns null instead of returning all active listings", () => {
    expect(() =>
      selectSectionHMissingShippingRows([sampleRow], { status: "unavailable" }),
    ).toThrow(
      "Section H aborted: blockedSkusFromQueue returned null (review queue unreadable; production feed publishes 0 items).",
    );
  });

  it("returns active feed items missing crated shipping dims when review queue is ok", async () => {
    const okQueue = await loadReviewQueue({
      loadHubRows: async () => [],
      loadHarvest: () => null,
      loadDecided: async () => new Set(),
    });
    const result = selectSectionHMissingShippingRows([sampleRow], okQueue);
    expect(result.feedItemsTotal).toBe(1);
    expect(result.missingShippingRows).toHaveLength(1);
    expect(result.missingShippingRows[0]?.[0]).toBe("FIN-TST-CHA-24X24");
  });
});

describe("Preflight A-2 Chart of Accounts validation", () => {
  const validAccounts: QboAccountSummary[] = [
    { id: "319", name: "Raw Materials Inventory", accountType: "Other Current Asset", accountSubType: "Inventory", active: true },
    { id: "210", name: "Sales Tax Payable", accountType: "Other Current Liability", accountSubType: "SalesTaxPayable", active: true },
    { id: "220", name: "Customer Deposits", accountType: "Other Current Liability", accountSubType: "OtherCurrentLiabilities", active: true },
    { id: "105", name: "Gateway Clearing", accountType: "Bank", accountSubType: "Checking", active: true },
    { id: "106", name: "Stripe Clearing", accountType: "Bank", accountSubType: "Checking", active: true },
    { id: "107", name: "Clover Clearing", accountType: "Bank", accountSubType: "Checking", active: true },
    { id: "610", name: "Merchant Processing Fees", accountType: "Expense", accountSubType: "BankCharges", active: true },
  ];

  const validIds = {
    rawId: "319",
    taxId: "210",
    depId: "220",
    gwId: "105",
    stripeId: "106",
    cloverId: "107",
    feeId: "610",
  };

  it("passes only when all 7 required accounts are present, active, and valid types, printing 319 Name/SubType", () => {
    const res = evaluateQboCoaIdentity(validAccounts, validIds);
    expect(res.pass).toBe(true);
    expect(res.failures).toEqual([]);
    expect(res.detail).toContain("319:Raw Materials Inventory:Other Current Asset/Inventory:active=true");
  });

  it("fails when taxId, stripeId, cloverId, or feeId is unset (no vacuous pass)", () => {
    for (const key of ["rawId", "taxId", "depId", "gwId", "stripeId", "cloverId", "feeId"] as const) {
      const res = evaluateQboCoaIdentity(validAccounts, { ...validIds, [key]: "" });
      expect(res.pass, `expected FAIL when ${key} unset`).toBe(false);
      expect(res.failures.length).toBeGreaterThan(0);
    }
  });

  it("fails when rawId === taxId, raw is not Asset, deposit is not Liability, or an account is inactive", () => {
    expect(evaluateQboCoaIdentity(validAccounts, { ...validIds, taxId: "319" }).pass).toBe(false);
    expect(
      evaluateQboCoaIdentity(
        validAccounts.map((a) => (a.id === "319" ? { ...a, accountType: "Expense" } : a)),
        validIds,
      ).pass,
    ).toBe(false);
    expect(
      evaluateQboCoaIdentity(
        validAccounts.map((a) => (a.id === "220" ? { ...a, accountType: "Income" } : a)),
        validIds,
      ).pass,
    ).toBe(false);
    expect(
      evaluateQboCoaIdentity(
        validAccounts.map((a) => (a.id === "106" ? { ...a, active: false } : a)),
        validIds,
      ).pass,
    ).toBe(false);
  });
});
