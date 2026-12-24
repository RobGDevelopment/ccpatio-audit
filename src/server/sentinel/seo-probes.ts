/**
 * Phase 6 Sentinel "Google & AI search" probes (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §6.3, §6.4).
 *
 * - The 10 `seo_*` evaluators are PURE: page HTML (or a sitemap / nav result) in, issue drafts out.
 * - The only network code is `safeProbeGet`: GET only, host-locked to `www.ccpatio.com`, 10 s
 *   timeout, at most `SEO_PROBE_MAX_URLS` URLs per run, redirects followed only inside the same
 *   host. It short-circuits BEFORE opening a socket when `QA_EGRESS_BLOCK=1`.
 * - Findings are written to the existing `sentinel_issues` table (text codes, no DDL).
 * Zero mutations of the website: nothing but GET is ever issued.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sentinel_issues } from "@/server/db/schema";
import { isLegacyTruncatedSeoDescription } from "@/server/ecommerce/three-way-catalog-truth";
import {
  ALL_EO_SENTINEL_CHECK_CODES,
  type SentinelCheckCode,
} from "@/server/sentinel/checkCodes";
import { listActiveSuppressions, suppressionKey } from "@/server/sentinel/suppressions";
import type { SentinelIssueDraft } from "@/server/sentinel/tier1Scanner";
import { loadPublicCatalog, type PublicCatalogDeps } from "@/server/seo/public-catalog-feeds";
import { NAP, STOREFRONT_ORIGIN, type PublicDims } from "@/server/seo/all-eo-entity-graph";

export const SEO_PROBE_HOST = "www.ccpatio.com";
export const SEO_PROBE_METHOD = "GET" as const;
export const SEO_PROBE_MAX_URLS = 60;
export const SEO_PROBE_TIMEOUT_MS = 10_000;
export const SEO_PROBE_MAX_BODY_BYTES = 2_000_000;
const SEO_PROBE_MAX_REDIRECTS = 3;
const NAV_LINK_BUDGET = 8;
const META_HARD_MAX = 160;

/* -------------------------------------------------------------------------- */
/* Host-locked GET fetcher                                                    */
/* -------------------------------------------------------------------------- */

export type ProbeFetchResult =
  | { ok: true; status: number; body: string; finalUrl: string }
  | { ok: false; reason: "host_not_allowed" | "qa_egress_block" | "budget_exhausted" | "network_error" };

export type SeoFetcherDeps = {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
};

export function isAllowedProbeUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      url.hostname.toLowerCase() === SEO_PROBE_HOST &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function createSeoFetcher(deps: SeoFetcherDeps = {}) {
  const env = deps.env ?? process.env;
  let used = 0;
  return {
    get used() {
      return used;
    },
    async get(rawUrl: string): Promise<ProbeFetchResult> {
      if (!isAllowedProbeUrl(rawUrl)) return { ok: false, reason: "host_not_allowed" };
      if (env.QA_EGRESS_BLOCK === "1") return { ok: false, reason: "qa_egress_block" };
      const doFetch = deps.fetchImpl ?? fetch;
      let current = rawUrl;
      for (let hop = 0; hop <= SEO_PROBE_MAX_REDIRECTS; hop += 1) {
        if (used >= SEO_PROBE_MAX_URLS) return { ok: false, reason: "budget_exhausted" };
        used += 1;
        let res: Response;
        try {
          res = await doFetch(current, {
            method: SEO_PROBE_METHOD,
            redirect: "manual",
            signal: AbortSignal.timeout(SEO_PROBE_TIMEOUT_MS),
            headers: { accept: "text/html,application/xml;q=0.9,*/*;q=0.5" },
          });
        } catch {
          return { ok: false, reason: "network_error" };
        }
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) return { ok: true, status: res.status, body: "", finalUrl: current };
          const next = new URL(location, current).toString();
          if (!isAllowedProbeUrl(next)) return { ok: true, status: res.status, body: "", finalUrl: current };
          current = next;
          continue;
        }
        let body = "";
        try {
          body = (await res.text()).slice(0, SEO_PROBE_MAX_BODY_BYTES);
        } catch {
          body = "";
        }
        return { ok: true, status: res.status, body, finalUrl: current };
      }
      return { ok: false, reason: "network_error" };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* HTML helpers                                                               */
/* -------------------------------------------------------------------------- */

function fingerprint(parts: Array<string | number | null | undefined>): string {
  return createHash("sha256").update(parts.map((p) => String(p ?? "")).join("|")).digest("hex").slice(0, 32);
}

export function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8243;|&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

type JsonNode = Record<string, unknown>;

export function extractJsonLdNodes(html: string): JsonNode[] {
  const nodes: JsonNode[] = [];
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === "object") {
      const node = value as JsonNode;
      nodes.push(node);
      visit(node["@graph"]);
      visit(node.hasVariant);
      visit(node.offers);
    }
  };
  for (const match of html.matchAll(pattern)) {
    try {
      visit(JSON.parse(match[1] ?? ""));
    } catch {
      // malformed block: ignored (counts as "no valid schema")
    }
  }
  return nodes;
}

function typesOf(node: JsonNode): string[] {
  const t = node["@type"];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string");
}

export function extractMetaDescription(html: string): string | null {
  const tag = html.match(/<meta[^>]+name=["']description["'][^>]*>/i)?.[0];
  if (!tag) return null;
  return tag.match(/content=["']([^"']*)["']/i)?.[1]?.trim() ?? null;
}

export function extractTitle(html: string): string | null {
  return html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() || null;
}

/* -------------------------------------------------------------------------- */
/* The 10 pure evaluators                                                     */
/* -------------------------------------------------------------------------- */

export interface PageProbeInput {
  url: string;
  html: string;
  isProductPage: boolean;
  wooProductId?: number | null;
  sku?: string | null;
  expectedPriceUsd?: number | null;
  /** Every Hub price for the variants that share this product page (a variable product shows several). */
  expectedPricesUsd?: readonly number[] | null;
  expectedNet?: PublicDims | null;
  crated?: PublicDims | null;
  checkNap?: boolean;
}

function draft(
  checkCode: SentinelCheckCode,
  severity: SentinelIssueDraft["severity"],
  page: Pick<PageProbeInput, "url" | "wooProductId" | "sku">,
  title: string,
  detail: Record<string, unknown>,
): SentinelIssueDraft {
  return {
    wooProductId: page.wooProductId ?? null,
    familySku: page.sku ?? null,
    checkCode,
    severity,
    title,
    detail: { url: page.url, ...detail },
    artifactFingerprint: fingerprint([checkCode, page.url, JSON.stringify(detail)]),
    fixRoute: { kind: "storefront_quality", url: page.url },
  };
}

function productNodes(nodes: JsonNode[]): JsonNode[] {
  return nodes.filter((n) => typesOf(n).some((t) => t === "Product" || t === "ProductGroup"));
}

export function evaluateSchemaMissing(page: PageProbeInput): SentinelIssueDraft[] {
  if (!page.isProductPage) return [];
  return productNodes(extractJsonLdNodes(page.html)).length > 0
    ? []
    : [draft("seo_schema_missing", "warn", page, "Product page has no structured data", {})];
}

export function evaluateSchemaPriceMismatch(page: PageProbeInput): SentinelIssueDraft[] {
  if (!page.isProductPage) return [];
  const allowed = [...(page.expectedPricesUsd ?? []), ...(page.expectedPriceUsd != null ? [page.expectedPriceUsd] : [])].filter(
    (n) => Number.isFinite(n) && n > 0,
  );
  if (allowed.length === 0) return [];
  const prices = extractJsonLdNodes(page.html)
    .filter((n) => typesOf(n).includes("Offer"))
    .map((n) => Number(String(n.price ?? "").replace(/[^0-9.]/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0);
  // A hard block only for a price that matches NO variant of this page (e.g. tax-inflated).
  const off = prices.filter((p) => allowed.every((a) => Math.abs(p - a) > 0.01));
  return off.length > 0
    ? [
        draft("seo_schema_price_mismatch", "block", page, "Structured-data price differs from the Hub price", {
          expected: allowed.slice(0, 5),
          found: off.slice(0, 5),
        }),
      ]
    : [];
}

/** No verified review source exists, so any `aggregateRating` on a product page is unverified. */
export function evaluateUnverifiedRating(page: PageProbeInput): SentinelIssueDraft[] {
  if (!page.isProductPage) return [];
  const hit = productNodes(extractJsonLdNodes(page.html)).some((n) => "aggregateRating" in n);
  return hit ? [draft("seo_unverified_rating", "block", page, "Star rating shown without a verified review source", {})] : [];
}

export function evaluateNavDeadLinks(
  page: Pick<PageProbeInput, "url" | "wooProductId" | "sku">,
  results: ReadonlyArray<{ href: string; status: number }>,
): SentinelIssueDraft[] {
  const dead = results.filter((r) => r.status >= 400 || r.status === 0);
  return dead.length > 0
    ? [draft("seo_nav_dead_link", "warn", page, "Navigation links lead to missing pages", { dead: dead.slice(0, 20) })]
    : [];
}

function dimsRegex(l: number, w: number, h: number): RegExp {
  const n = (x: number) => String(Number(x.toFixed(2))).replace(".", "\\.");
  return new RegExp(`(?<![0-9.])${n(l)}\\D{0,8}${n(w)}\\D{0,8}${n(h)}(?![0-9])`);
}

export function evaluateDimensionMismatch(page: PageProbeInput): SentinelIssueDraft[] {
  const net = page.expectedNet;
  const crate = page.crated;
  if (!page.isProductPage || !net || !crate) return [];
  if (net.lengthIn == null || net.widthIn == null || net.heightIn == null) return [];
  if (crate.lengthIn == null || crate.widthIn == null || crate.heightIn == null) return [];
  const same = net.lengthIn === crate.lengthIn && net.widthIn === crate.widthIn && net.heightIn === crate.heightIn;
  if (same) return [];
  const text = stripTags(page.html);
  const showsCrate = dimsRegex(crate.lengthIn, crate.widthIn, crate.heightIn).test(text);
  const showsNet = dimsRegex(net.lengthIn, net.widthIn, net.heightIn).test(text);
  return showsCrate && !showsNet
    ? [draft("seo_dimension_mismatch", "warn", page, "Page shows the shipping-crate size instead of the furniture size", {})]
    : [];
}

export function evaluateNapMismatch(page: PageProbeInput): SentinelIssueDraft[] {
  if (!page.checkNap) return [];
  const allowed = NAP.phoneDisplay.replace(/\D/g, "");
  const found = new Set<string>();
  for (const m of stripTags(page.html).matchAll(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g)) {
    found.add(m[0].replace(/\D/g, ""));
  }
  const unexpected = [...found].filter((d) => d !== allowed);
  return unexpected.length > 0
    ? [draft("seo_nap_mismatch", "warn", page, "A phone number on the page does not match the CC Patio number", { count: unexpected.length })]
    : [];
}

export function evaluateMetaTruncated(page: PageProbeInput): SentinelIssueDraft[] {
  const meta = extractMetaDescription(page.html);
  if (!meta) return [];
  return isLegacyTruncatedSeoDescription(meta) || meta.length > META_HARD_MAX
    ? [draft("seo_meta_truncated", "warn", page, "Search description is cut off or too long", { length: meta.length })]
    : [];
}

export function evaluateImageAltMissing(page: PageProbeInput): SentinelIssueDraft[] {
  let missing = 0;
  for (const img of page.html.matchAll(/<img\b[^>]*>/gi)) {
    const alt = img[0].match(/\balt=["']([^"']*)["']/i);
    if (!alt || !alt[1]!.trim()) missing += 1;
  }
  return missing > 0
    ? [draft("seo_image_alt_missing", "warn", page, "Images are missing descriptive alt text", { missing })]
    : [];
}

const SITEMAP_NOISE = /(\/cart\b|\/checkout\b|\/my-account\b|\/wp-admin\b|\/wp-login\b|\?)/i;

export function evaluateSitemapDirty(url: string, xml: string): SentinelIssueDraft[] {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!);
  const dirty = locs.filter((l) => SITEMAP_NOISE.test(l) || !l.startsWith("https://"));
  const dupes = locs.length - new Set(locs).size;
  return dirty.length > 0 || dupes > 0
    ? [draft("seo_sitemap_dirty", "warn", { url }, "Sitemap lists pages that should not be indexed", { dirty: dirty.slice(0, 20), duplicates: dupes })]
    : [];
}

export function evaluateDuplicateTitles(pages: ReadonlyArray<{ url: string; html: string }>): SentinelIssueDraft[] {
  const byTitle = new Map<string, string[]>();
  for (const p of pages) {
    const title = extractTitle(p.html)?.toLowerCase();
    if (title) byTitle.set(title, [...(byTitle.get(title) ?? []), p.url]);
  }
  const out: SentinelIssueDraft[] = [];
  for (const [title, urls] of byTitle) {
    if (urls.length > 1) {
      out.push(draft("seo_duplicate_title", "warn", { url: urls[0]! }, "Several pages share the same page title", { title, urls: urls.slice(0, 10) }));
    }
  }
  return out;
}

export function evaluatePage(page: PageProbeInput): SentinelIssueDraft[] {
  return [
    ...evaluateSchemaMissing(page),
    ...evaluateSchemaPriceMismatch(page),
    ...evaluateUnverifiedRating(page),
    ...evaluateDimensionMismatch(page),
    ...evaluateNapMismatch(page),
    ...evaluateMetaTruncated(page),
    ...evaluateImageAltMissing(page),
  ];
}

export function extractNavLinks(html: string, limit = NAV_LINK_BUDGET): string[] {
  const nav = html.match(/<nav\b[\s\S]*?<\/nav>/i)?.[0] ?? "";
  const out: string[] = [];
  for (const m of nav.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    let abs: string;
    try {
      abs = new URL(m[1]!, `${STOREFRONT_ORIGIN}/`).toString();
    } catch {
      continue;
    }
    if (isAllowedProbeUrl(abs) && !out.includes(abs)) out.push(abs);
    if (out.length >= limit) break;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                     */
/* -------------------------------------------------------------------------- */

export type SeoProbeRunResult =
  | { status: "skipped_qa_egress" }
  | { status: "unavailable" }
  | { status: "ok"; fetched: number; issues: number; byCode: Partial<Record<SentinelCheckCode, number>> };

export type SeoProbeRunDeps = SeoFetcherDeps &
  PublicCatalogDeps & {
    persist?: (drafts: SentinelIssueDraft[]) => Promise<void>;
  };

/** Same rule as the Tier-1 writer: a product-scoped finding staff accepted stays accepted. */
export function withoutSuppressed(
  drafts: readonly SentinelIssueDraft[],
  suppressed: ReadonlySet<string>,
): SentinelIssueDraft[] {
  return drafts.filter(
    (d) => d.wooProductId == null || !suppressed.has(suppressionKey(d.wooProductId, d.checkCode, d.artifactFingerprint)),
  );
}

export async function persistSeoIssues(all: readonly SentinelIssueDraft[]): Promise<void> {
  const db = getDb();
  const suppressions = await listActiveSuppressions();
  const drafts = withoutSuppressed(
    all,
    new Set(suppressions.map((s) => suppressionKey(s.woo_product_id, s.check_code, s.artifact_fingerprint))),
  );
  const codes = [...ALL_EO_SENTINEL_CHECK_CODES];
  await db
    .update(sentinel_issues)
    .set({ status: "resolved", updated_at: new Date() })
    .where(and(eq(sentinel_issues.status, "open"), inArray(sentinel_issues.check_code, codes)));
  for (const issue of drafts) {
    await db.insert(sentinel_issues).values({
      woo_product_id: issue.wooProductId,
      family_sku: issue.familySku,
      check_code: issue.checkCode,
      severity: issue.severity,
      title: issue.title,
      detail: issue.detail,
      artifact_fingerprint: issue.artifactFingerprint,
      fix_route_json: issue.fixRoute,
      status: "open",
    });
  }
}

export async function runSeoProbes(deps: SeoProbeRunDeps = {}): Promise<SeoProbeRunResult> {
  const env = deps.env ?? process.env;
  if (env.QA_EGRESS_BLOCK === "1") return { status: "skipped_qa_egress" };
  const catalog = await loadPublicCatalog(deps);
  if (catalog.status !== "ok") return { status: "unavailable" };
  const fetcher = createSeoFetcher(deps);
  const drafts: SentinelIssueDraft[] = [];
  const pages: Array<{ url: string; html: string }> = [];

  const home = await fetcher.get(`${STOREFRONT_ORIGIN}/`);
  // Never resolve open issues on the strength of a failed run.
  if (!home.ok) return { status: "unavailable" };
  if (home.ok && home.status < 400) {
    const page: PageProbeInput = { url: home.finalUrl, html: home.body, isProductPage: false, checkNap: true };
    drafts.push(...evaluatePage(page));
    pages.push({ url: page.url, html: page.html });
    const nav: Array<{ href: string; status: number }> = [];
    for (const href of extractNavLinks(home.body)) {
      const res = await fetcher.get(href);
      nav.push({ href, status: res.ok ? res.status : 0 });
    }
    drafts.push(...evaluateNavDeadLinks({ url: page.url }, nav));
  }
  const sitemap = await fetcher.get(`${STOREFRONT_ORIGIN}/sitemap.xml`);
  if (sitemap.ok && sitemap.status < 400) drafts.push(...evaluateSitemapDirty(sitemap.finalUrl, sitemap.body));

  // One fetch per product page; a variable product page carries every variant price.
  const pricesByLink = new Map<string, number[]>();
  for (const item of catalog.items) pricesByLink.set(item.link, [...(pricesByLink.get(item.link) ?? []), item.priceUsd]);
  const seen = new Set<string>();
  for (const item of catalog.items) {
    if (fetcher.used >= SEO_PROBE_MAX_URLS) break;
    if (seen.has(item.link) || !isAllowedProbeUrl(item.link)) continue;
    seen.add(item.link);
    const res = await fetcher.get(item.link);
    if (!res.ok || res.status >= 400) continue;
    pages.push({ url: res.finalUrl, html: res.body });
    drafts.push(
      ...evaluatePage({
        url: res.finalUrl,
        html: res.body,
        isProductPage: true,
        wooProductId: item.wooProductId,
        sku: item.sku,
        expectedPriceUsd: item.priceUsd,
        expectedPricesUsd: pricesByLink.get(item.link) ?? [item.priceUsd],
        expectedNet: item.net,
        crated: item.crated?.lengthIn != null ? item.crated : null,
      }),
    );
  }
  drafts.push(...evaluateDuplicateTitles(pages));

  try {
    await (deps.persist ?? persistSeoIssues)(drafts);
  } catch {
    return { status: "unavailable" };
  }
  const byCode: Partial<Record<SentinelCheckCode, number>> = {};
  for (const d of drafts) byCode[d.checkCode] = (byCode[d.checkCode] ?? 0) + 1;
  return { status: "ok", fetched: fetcher.used, issues: drafts.length, byCode };
}
