/**
 * `/online-products/` archive-grid health (PR #43).
 * Globally dedupes product slugs across paginated pages, normalizes trailing
 * slashes, and only fail-closes on real missing cards / unexpected 404s.
 */

import * as cheerio from "cheerio";

export const ARCHIVE_EXPECTED_FAMILY_COUNT = 41;
export const ARCHIVE_MAX_PAGES = 8;

export function normalizeArchivePath(page: number): string {
  if (page <= 1) return "/online-products/";
  return `/online-products/page/${page}/`;
}

export function extractProductSlugsFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  // Prefer main archive loops; fall back to any product link.
  const roots = [
    $(".products, ul.products, .elementor-loop-container, .woocommerce ul.products"),
    $("body"),
  ];
  const slugs: string[] = [];
  const seenLocal = new Set<string>();
  for (const root of roots) {
    if (!root.length) continue;
    const links = root.find("a[href*='/product/']").toArray();
    for (const el of links) {
      const href = ($(el).attr("href") || "").trim();
      if (!href) continue;
      let path = href;
      try {
        path = new URL(href, "https://www.ccpatio.com").pathname;
      } catch {
        /* keep raw */
      }
      const normalized = path.replace(/\/+$/, "").toLowerCase();
      const m = normalized.match(/\/product\/([^/]+)$/);
      if (!m?.[1]) continue;
      const slug = decodeURIComponent(m[1]);
      if (seenLocal.has(slug)) continue;
      seenLocal.add(slug);
      slugs.push(slug);
    }
    if (slugs.length > 0) break; // first productive root wins
  }
  return slugs;
}

export function parseArchiveTotalPages(html: string): number | null {
  const $ = cheerio.load(html);
  let max = 1;
  // Prefer href tokens — never concatenate adjacent link text ("2"+"4" → "24").
  const pageLinks = $("a[href*='/online-products/page/']").toArray();
  for (const el of pageLinks) {
    const href = $(el).attr("href") || "";
    const m = href.match(/\/online-products\/page\/(\d+)\/?/i);
    if (m) max = Math.max(max, Number(m[1]) || 1);
    const label = ($(el).text() || "").trim();
    if (/^\d{1,2}$/.test(label)) max = Math.max(max, Number(label) || 1);
  }
  $(".woocommerce-pagination .page-numbers, nav.pagination .page-numbers").each(
    (_i, el) => {
      const label = ($(el).text() || "").trim();
      if (/^\d{1,2}$/.test(label)) max = Math.max(max, Number(label) || 1);
    },
  );
  return max >= 1 ? max : null;
}

export type ArchiveGridProbeResult = {
  found: number;
  expected: number;
  pagesFetched: number;
  totalPagesHint: number | null;
  issues: string[];
  ok: boolean;
  slugs: string[];
};

export async function probeArchiveGrid(deps: {
  getHtml: (path: string) => Promise<{ status: number; html: string }>;
  expected?: number;
  maxPages?: number;
}): Promise<ArchiveGridProbeResult> {
  const expected = deps.expected ?? ARCHIVE_EXPECTED_FAMILY_COUNT;
  const maxPages = deps.maxPages ?? ARCHIVE_MAX_PAGES;
  const issues: string[] = [];
  const global = new Set<string>();
  let pagesFetched = 0;
  let totalPagesHint: number | null = null;

  for (let page = 1; page <= maxPages; page += 1) {
    if (totalPagesHint != null && page > totalPagesHint) break;
    const path = normalizeArchivePath(page);
    const { status, html } = await deps.getHtml(path);
    pagesFetched += 1;

    if (status === 404) {
      if (page === 1) {
        issues.push(`404 on ${path}`);
        break;
      }
      // Beyond last page is OK once we already have enough unique cards.
      if (global.size >= expected) break;
      // Soft trailing page 404 after a partial last page — stop without failing
      // when pagination hint says we're past the end.
      if (totalPagesHint != null && page > totalPagesHint) break;
      issues.push(`404 on ${path} with only ${global.size}/${expected} unique product cards`);
      break;
    }
    if (status >= 400) {
      issues.push(`HTTP ${status} on ${path}`);
      break;
    }

    if (page === 1) {
      totalPagesHint = parseArchiveTotalPages(html);
    }

    const slugs = extractProductSlugsFromHtml(html);
    if (slugs.length === 0) {
      if (page === 1) issues.push(`0 product cards on ${path}`);
      break;
    }
    for (const slug of slugs) global.add(slug);

    // Stop when we have a full set or page is short (last page).
    if (global.size >= expected) break;
    if (totalPagesHint != null && page >= totalPagesHint) break;
  }

  const found = global.size;
  const ok = found >= expected && issues.length === 0;
  return {
    found,
    expected,
    pagesFetched,
    totalPagesHint,
    issues,
    ok,
    slugs: [...global].sort(),
  };
}
