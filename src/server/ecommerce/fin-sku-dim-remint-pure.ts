/**
 * Pure helpers for dimension-driven FIN-* SKU re-mint suggestions,
 * prior-SKU alias lookup, and Hub↔Woo variation size diffs.
 * No DB / network / ledger-mode I/O.
 */

import {
  deriveFamilyStem,
  familyVariantSizeLabel,
  familyVariantSizeToken,
} from "@/server/ecommerce/family-variant-builder-pure";

export type BuildDimsForRemint = {
  widthIn?: number | null;
  depthIn?: number | null;
  diameterIn?: number | null;
  /** Alias for width when callers use overallWidthIn. */
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
};

export type FinSkuRemintSuggestion = {
  currentSku: string;
  suggestedSku: string;
  sizeToken: string | null;
  sizeLabel: string;
  changed: boolean;
  facingSuffix: "" | "-LS" | "-RS";
  heightSuffix: "" | "-BAR" | "-CNT" | "-DIN";
  stem: string;
};

export type HubWooVariationSide = {
  sku: string;
  sizeLabel: string | null;
};

export type HubWooVariationDiffRow = {
  hubSku: string | null;
  wooSku: string | null;
  hubSizeLabel: string | null;
  wooSizeLabel: string | null;
  status: "match" | "hub_only" | "woo_only" | "changed";
};

const FACING_SUFFIX_RE = /-(LS|RS)$/i;
const HEIGHT_SUFFIX_RE = /-(BAR|CNT|DIN)$/i;

function digits(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return n;
}

function normalizeDims(input: BuildDimsForRemint): {
  widthIn: number | null;
  depthIn: number | null;
  diameterIn: number | null;
} {
  return {
    widthIn: digits(input.widthIn ?? input.overallWidthIn),
    depthIn: digits(input.depthIn ?? input.overallDepthIn),
    diameterIn: digits(input.diameterIn),
  };
}

/** Peel -LS/-RS and -BAR/-CNT/-DIN while preserving them for remint. */
export function extractFinSkuConfigSuffixes(sku: string): {
  facingSuffix: "" | "-LS" | "-RS";
  heightSuffix: "" | "-BAR" | "-CNT" | "-DIN";
  withoutConfig: string;
} {
  let working = sku.trim().toUpperCase();
  let facingSuffix: "" | "-LS" | "-RS" = "";
  let heightSuffix: "" | "-BAR" | "-CNT" | "-DIN" = "";

  const facing = working.match(FACING_SUFFIX_RE);
  if (facing) {
    facingSuffix = `-${facing[1]!.toUpperCase()}` as "-LS" | "-RS";
    working = working.replace(FACING_SUFFIX_RE, "");
  }
  const height = working.match(HEIGHT_SUFFIX_RE);
  if (height) {
    heightSuffix = `-${height[1]!.toUpperCase()}` as "-BAR" | "-CNT" | "-DIN";
    working = working.replace(HEIGHT_SUFFIX_RE, "");
  }
  return { facingSuffix, heightSuffix, withoutConfig: working };
}

/**
 * Suggest the canonical FIN-* SKU after a build-dimension edit.
 * Example: FIN-OCN-TAB-34X12 + width 30 / depth 12 → FIN-OCN-TAB-30X12
 */
export function proposeFinSkuFromBuildDims(input: {
  currentSku: string;
  dims: BuildDimsForRemint;
}): FinSkuRemintSuggestion {
  const currentSku = input.currentSku.trim().toUpperCase();
  const dims = normalizeDims(input.dims);
  const sizeToken = familyVariantSizeToken(dims);
  const sizeLabel = familyVariantSizeLabel(dims);
  const { facingSuffix, heightSuffix } = extractFinSkuConfigSuffixes(currentSku);
  const stem = deriveFamilyStem(currentSku);

  if (!sizeToken || !stem) {
    return {
      currentSku,
      suggestedSku: currentSku,
      sizeToken,
      sizeLabel,
      changed: false,
      facingSuffix,
      heightSuffix,
      stem,
    };
  }

  const suggestedSku = `${stem}-${sizeToken}${heightSuffix}${facingSuffix}`;
  return {
    currentSku,
    suggestedSku,
    sizeToken,
    sizeLabel,
    changed: suggestedSku !== currentSku,
    facingSuffix,
    heightSuffix,
    stem,
  };
}

export function shouldOfferDimRemint(
  currentSku: string,
  dims: BuildDimsForRemint,
): boolean {
  return proposeFinSkuFromBuildDims({ currentSku, dims }).changed;
}

/** Append prior SKU to previous_skus JSON list without duplicates. */
export function appendPreviousSku(
  existing: unknown,
  priorSku: string,
): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const sku = raw.trim().toUpperCase();
    if (!sku || seen.has(sku)) return;
    seen.add(sku);
    next.push(sku);
  };
  if (Array.isArray(existing)) {
    for (const row of existing) push(row);
  }
  push(priorSku);
  return next;
}

/** Merge attribute bag with previous_skus history (immutable). */
export function mergePreviousSkusIntoAttributes(
  attributes: Record<string, unknown> | null | undefined,
  priorSku: string,
): Record<string, unknown> {
  const base = { ...(attributes ?? {}) };
  base.previous_skus = appendPreviousSku(base.previous_skus, priorSku);
  return base;
}

/**
 * Normalize size labels so `30" × 12"` and `30" x 12"` compare equal.
 */
export function normalizeVariationSizeLabel(
  label: string | null | undefined,
): string | null {
  if (label == null) return null;
  const trimmed = String(label).trim();
  if (!trimmed) return null;
  return trimmed
    .replace(/[\u201C\u201D\u2033\u02DD]/g, '"')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[×xX]/g, "×")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Diff Hub family children vs Woo variation size options.
 * Matches primarily by SKU (case-insensitive), then by normalized size label.
 */
export function diffHubWooVariations(
  hub: ReadonlyArray<HubWooVariationSide>,
  woo: ReadonlyArray<HubWooVariationSide>,
): HubWooVariationDiffRow[] {
  const hubRows = hub.map((h) => ({
    sku: h.sku.trim().toUpperCase(),
    sizeLabel: normalizeVariationSizeLabel(h.sizeLabel),
  }));
  const wooRows = woo.map((w) => ({
    sku: w.sku.trim().toUpperCase(),
    sizeLabel: normalizeVariationSizeLabel(w.sizeLabel),
  }));

  const usedWoo = new Set<number>();
  const out: HubWooVariationDiffRow[] = [];

  for (const h of hubRows) {
    let wooIdx = wooRows.findIndex(
      (w, i) => !usedWoo.has(i) && w.sku && w.sku === h.sku,
    );
    if (wooIdx < 0 && h.sizeLabel) {
      wooIdx = wooRows.findIndex(
        (w, i) => !usedWoo.has(i) && w.sizeLabel && w.sizeLabel === h.sizeLabel,
      );
    }
    if (wooIdx < 0) {
      out.push({
        hubSku: h.sku || null,
        wooSku: null,
        hubSizeLabel: h.sizeLabel,
        wooSizeLabel: null,
        status: "hub_only",
      });
      continue;
    }
    usedWoo.add(wooIdx);
    const w = wooRows[wooIdx]!;
    const sameSize =
      (h.sizeLabel ?? "") === (w.sizeLabel ?? "") ||
      (!h.sizeLabel && !w.sizeLabel);
    out.push({
      hubSku: h.sku || null,
      wooSku: w.sku || null,
      hubSizeLabel: h.sizeLabel,
      wooSizeLabel: w.sizeLabel,
      status: sameSize ? "match" : "changed",
    });
  }

  for (let i = 0; i < wooRows.length; i++) {
    if (usedWoo.has(i)) continue;
    const w = wooRows[i]!;
    out.push({
      hubSku: null,
      wooSku: w.sku || null,
      hubSizeLabel: null,
      wooSizeLabel: w.sizeLabel,
      status: "woo_only",
    });
  }

  return out;
}

export function formatVariationDiffSummary(
  rows: ReadonlyArray<HubWooVariationDiffRow>,
): { hubText: string; wooText: string; diffCount: number } {
  const hubLines = rows
    .filter((r) => r.hubSku || r.hubSizeLabel)
    .map((r) => `${r.hubSku ?? "—"} · ${r.hubSizeLabel ?? "—"}`);
  const wooLines = rows
    .filter((r) => r.wooSku || r.wooSizeLabel)
    .map((r) => `${r.wooSku ?? "—"} · ${r.wooSizeLabel ?? "—"}`);
  const diffCount = rows.filter((r) => r.status !== "match").length;
  return {
    hubText: hubLines.length ? hubLines.join("\n") : "—",
    wooText: wooLines.length ? wooLines.join("\n") : "—",
    diffCount,
  };
}

/**
 * Build Katana search needles from the live SKU + suggested remint + prior aliases
 * so size edits like 30×12 still find factory matches under old SKUs.
 */
export function katanaSearchNeedles(input: {
  currentSku: string;
  suggestedSku?: string | null;
  previousSkus?: ReadonlyArray<string> | null;
  aliases?: ReadonlyArray<string> | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const sku = raw.trim().toUpperCase();
    if (!sku || seen.has(sku)) return;
    seen.add(sku);
    out.push(sku);
  };
  push(input.currentSku);
  push(input.suggestedSku ?? null);
  for (const s of input.previousSkus ?? []) push(s);
  for (const s of input.aliases ?? []) push(s);
  return out;
}
