/**
 * Autonomous measurement-aware FIN-* SKU normalizer + collision fail-safe.
 *
 * Pure / injectable — no DB writes, no ledger-mode flips, no Katana/QBO/GHL I/O.
 * Callers resolve aliases against Hub, then must honor `guardDownstreamDispatch`
 * before factory cut-list, Katana MRP, QBO, or GHL e-com execution.
 *
 * Convention: `FIN-[COL]-[TYPE]-[DIMS][-[SPEC]]`
 * SPEC = facing (LS/RS) · height tier (BAR/CNT/DIN) · item token (HEATER, MOON, …)
 */

import {
  generateFinishedGoodSku,
  resolveCatCode,
  resolveColCode,
} from "@/lib/sku-engine";

export type HeightSpec = "BAR" | "CNT" | "DIN" | null;
export type FacingSpec = "LS" | "RS" | null;

export type ParsedMeasurements = {
  lengthIn: number | null;
  depthIn: number | null;
  heightIn: number | null;
  diameterIn: number | null;
  seatHeightIn: number | null;
  heightSpec: HeightSpec;
  facing: FacingSpec;
  /** Distinct item token for Kindle / Tenjam / named accessories (never generic MIS). */
  itemToken: string | null;
  collectionCode: string;
  typeCode: string;
  dimsToken: string | null;
  /** Normalized compare key for titles/slugs (whitespace-collapsed). */
  titleKey: string;
};

export type HubSkuRosterEntry = {
  globalSku: string;
  productName?: string | null;
  slug?: string | null;
  wooSku?: string | null;
  aliases?: string[];
  lengthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  diameterIn?: number | null;
  steelMsrp?: number | null;
  aluminumMsrp?: number | null;
};

export type NormalizeSkuInput = {
  title?: string | null;
  collection?: string | null;
  externalSku?: string | null;
  slug?: string | null;
  lengthIn?: number | string | null;
  depthIn?: number | string | null;
  widthIn?: number | string | null;
  heightIn?: number | string | null;
  diameterIn?: number | string | null;
  seatHeightIn?: number | string | null;
  steelMsrp?: number | string | null;
  aluminumMsrp?: number | string | null;
  /** Prefer explicit category when the portal already resolved it. */
  explicitTypeCode?: string | null;
  explicitCollectionCode?: string | null;
};

export type SkuCollisionKind =
  | "none"
  | "alias_match"
  | "exact_canonical"
  | "generic_stem_collision"
  | "price_conflict"
  | "dimension_conflict"
  | "height_collision"
  | "unresolved_duplicate";

export type SkuNormalizationResult = {
  parsed: ParsedMeasurements;
  proposedSku: string;
  canonicalSku: string | null;
  action: "mint" | "alias" | "reuse" | "quarantine";
  collision: SkuCollisionKind;
  reasons: string[];
  /** External / Yardi SKUs or slugs to register as aliases of the canonical FIN-*. */
  aliasCandidates: string[];
  /** True when Katana / factory / QBO / GHL must NOT receive this SKU yet. */
  blockDownstream: boolean;
};

export type DownstreamChannel = "katana" | "factory" | "qbo" | "ghl" | "woocommerce";

const DIM_WDH_RE =
  /\b(\d+(?:\.\d+)?)\s*"?\s*[Xx×]\s*(\d+(?:\.\d+)?)\s*"?\s*(?:[Xx×]\s*(\d+(?:\.\d+)?)\s*"?)?/;
const DIAMETER_RE =
  /(?:(\d+(?:\.\d+)?)\s*"?\s*Diameter|Diameter\s*(\d+(?:\.\d+)?)\s*"?|Ø\s*(\d+(?:\.\d+)?))/i;
const HEIGHT_TIER_RE = /\(\s*(BAR|COUNTER|DINING|COFFEE|SIDE)\s+HEIGHT\s*\)|\b(BAR|COUNTER|DINING)\s+HEIGHT\b/i;
const FACING_RE = /\(\s*(left|right)[- ]?side(?:\s+facing)?\s*\)|\b(LEFT|RIGHT)[- ]?SIDE\b|-(LS|RS)\b/i;
const SEAT_HEIGHT_RE = /\b(\d+(?:\.\d+)?)\s*"?\s*SH\b/i;
const BACK_HEIGHT_RE = /\b(\d+(?:\.\d+)?)\s*"?\s*BH\b/i;

/** Named 3P / accessory tokens that must never collapse onto FIN-*-MIS / FIN-*-CHA. */
const ITEM_TOKEN_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\bKINDLE\b.*\bHEATER\b|\bHEATER\b.*\bKINDLE\b/i, "HEATER"],
  [/\bKINDLE\b.*\bLAMP\b|\bLUMEN\s*LAMP\b|\bLAMP\b.*\bKINDLE\b/i, "LAMP"],
  [/\bFREELO\b/i, "FREELO"],
  [/\bMOON\s*CHAIR\b|\bMOONCHAIR\b/i, "MOON"],
  [/\bLAYLO\b|\bLAY['']D\b/i, "LAYLO"],
  [/\bSHAYZ\b/i, "SHAYZ"],
  [/\bWOOSAH\b/i, "WOOSAH"],
  [/\b4\s*"?\s*RISERS?\b|\bWITH\s+4\b/i, "4RISER"],
  [/\bNO\s+RISERS?\b|\bW\/?\s*NO\s+RISERS?\b/i, "NORISER"],
];

const GENERIC_STEM_RE = /^FIN-[A-Z0-9]+-(?:MIS|CHA)(?:-|$)/i;
const PRICE_TOLERANCE = 0.5;
const DIM_TOLERANCE = 0.6;

function toNum(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function roundDim(n: number | null): number | null {
  if (n == null) return null;
  return Math.round(n);
}

function normalizeTitleKey(raw: string | null | undefined): string {
  return String(raw ?? "")
    .toUpperCase()
    .replace(/["'`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

function heightSpecFromText(text: string): HeightSpec {
  const m = HEIGHT_TIER_RE.exec(text);
  if (!m) return null;
  const token = (m[1] ?? m[2] ?? "").toUpperCase();
  if (token === "BAR") return "BAR";
  if (token === "COUNTER") return "CNT";
  if (token === "DINING") return "DIN";
  return null;
}

function facingFromText(text: string): FacingSpec {
  const m = FACING_RE.exec(text);
  if (!m) return null;
  const side = (m[1] ?? m[2] ?? m[3] ?? "").toUpperCase();
  if (side.startsWith("R") || side === "RS") return "RS";
  if (side.startsWith("L") || side === "LS") return "LS";
  return null;
}

function itemTokenFromText(text: string): string | null {
  for (const [re, token] of ITEM_TOKEN_RULES) {
    if (re.test(text)) return token;
  }
  return null;
}

function dimsClose(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= DIM_TOLERANCE;
}

function moneyClose(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return true;
  return Math.abs(a - b) <= PRICE_TOLERANCE;
}

/**
 * Parse Length / Depth|Width / Height|Seat Height|Diameter plus height/facing/item specs.
 */
export function parseProductMeasurements(input: NormalizeSkuInput): ParsedMeasurements {
  const title = String(input.title ?? "").trim();
  const hay = `${title} ${input.collection ?? ""} ${input.externalSku ?? ""}`;

  let lengthIn = roundDim(toNum(input.lengthIn) ?? toNum(input.widthIn));
  let depthIn = roundDim(toNum(input.depthIn));
  let heightIn = roundDim(toNum(input.heightIn));
  let diameterIn = roundDim(toNum(input.diameterIn));
  let seatHeightIn = roundDim(toNum(input.seatHeightIn));

  const diamMatch = DIAMETER_RE.exec(hay);
  if (!diameterIn && diamMatch) {
    diameterIn = roundDim(toNum(diamMatch[1] ?? diamMatch[2] ?? diamMatch[3]));
  }

  const wdh = DIM_WDH_RE.exec(hay);
  if (wdh) {
    if (!lengthIn) lengthIn = roundDim(toNum(wdh[1]));
    if (!depthIn) depthIn = roundDim(toNum(wdh[2]));
    if (!heightIn && wdh[3]) heightIn = roundDim(toNum(wdh[3]));
  }

  if (!seatHeightIn) {
    const sh = SEAT_HEIGHT_RE.exec(hay);
    if (sh) seatHeightIn = roundDim(toNum(sh[1]));
  }
  if (!heightIn) {
    const bh = BACK_HEIGHT_RE.exec(hay);
    if (bh) heightIn = roundDim(toNum(bh[1]));
  }

  // Round daybeds / tables: diameter fills both axes when L/D missing.
  // Prefer Hub convention `84X84` (not bare `84`) so daybed SKUs stay unique.
  if (diameterIn && !lengthIn && !depthIn) {
    lengthIn = diameterIn;
    depthIn = diameterIn;
  }

  const heightSpec = heightSpecFromText(hay);
  const facing = facingFromText(hay);
  const itemToken = itemTokenFromText(hay);

  const collectionCode =
    (input.explicitCollectionCode?.trim().toUpperCase() ||
      resolveColCode(input.collection ?? "", title)) ||
    "MIS";
  const typeCode =
    (input.explicitTypeCode?.trim().toUpperCase() || resolveCatCode(title)) || "MIS";

  const dimsToken =
    lengthIn && depthIn
      ? `${lengthIn}X${depthIn}`
      : lengthIn
        ? String(lengthIn)
        : diameterIn
          ? String(diameterIn)
          : null;

  return {
    lengthIn,
    depthIn,
    heightIn,
    diameterIn,
    seatHeightIn,
    heightSpec,
    facing,
    itemToken,
    collectionCode,
    typeCode,
    dimsToken,
    titleKey: normalizeTitleKey(title),
  };
}

/**
 * Build a uniform readable FIN-* SKU from parsed measurements.
 * `FIN-[COL]-[TYPE]-[DIMS][-[SPEC]]`
 */
export function buildUniformFinSku(parsed: ParsedMeasurements): string {
  const base = generateFinishedGoodSku(
    "",
    "",
    parsed.lengthIn != null ? String(parsed.lengthIn) : "",
    parsed.depthIn != null ? String(parsed.depthIn) : "",
    parsed.typeCode,
    "manufactured",
    undefined,
    parsed.collectionCode,
  );

  let sku = base;
  if (parsed.dimsToken && !base.includes(parsed.dimsToken)) {
    sku = `FIN-${parsed.collectionCode}-${parsed.typeCode}-${parsed.dimsToken}`;
  } else if (!parsed.dimsToken && parsed.diameterIn) {
    sku = `FIN-${parsed.collectionCode}-${parsed.typeCode}-${parsed.diameterIn}`;
  }

  const specs: string[] = [];
  if (parsed.facing) specs.push(parsed.facing);
  if (parsed.heightSpec) specs.push(parsed.heightSpec);
  if (parsed.itemToken) specs.push(parsed.itemToken);

  // Bare MIS/CHA without dims or item token is intentionally weak — callers quarantine.
  if (specs.length === 0) return sku;
  return `${sku}-${specs.join("-")}`;
}

function rosterIndex(roster: HubSkuRosterEntry[]) {
  const bySku = new Map<string, HubSkuRosterEntry>();
  const byTitle = new Map<string, HubSkuRosterEntry[]>();
  const bySlug = new Map<string, HubSkuRosterEntry>();

  for (const row of roster) {
    const sku = row.globalSku.trim().toUpperCase();
    bySku.set(sku, row);
    for (const a of row.aliases ?? []) {
      bySku.set(a.trim().toUpperCase(), row);
    }
    if (row.wooSku) bySku.set(row.wooSku.trim().toUpperCase(), row);
    const key = normalizeTitleKey(row.productName);
    if (key) {
      const list = byTitle.get(key) ?? [];
      list.push(row);
      byTitle.set(key, list);
    }
    if (row.slug) bySlug.set(normalizeTitleKey(row.slug), row);
  }
  return { bySku, byTitle, bySlug };
}

function isGenericStemSku(sku: string): boolean {
  const upper = sku.toUpperCase();
  if (!GENERIC_STEM_RE.test(upper)) return false;
  // FIN-KIN-MIS or FIN-TJM-CHA with no further token is the historic collision bucket.
  const parts = upper.split("-");
  return parts.length <= 3;
}

/**
 * Resolve an inbound Yardi/Woo/title row against Hub FIN-* roster.
 * Matching external SKUs/slugs/titles become aliases — never duplicate Hub products.
 * Distinct heights / Kindle-Tenjam items / conflicting prices quarantine instead of silent collide.
 */
export function normalizeAndResolveSku(
  input: NormalizeSkuInput,
  roster: HubSkuRosterEntry[] = [],
): SkuNormalizationResult {
  const parsed = parseProductMeasurements(input);
  const proposedSku = buildUniformFinSku(parsed);
  const reasons: string[] = [];
  const aliasCandidates: string[] = [];

  const external = input.externalSku?.trim().toUpperCase() || null;
  if (external && external !== proposedSku) aliasCandidates.push(external);
  if (input.slug?.trim()) aliasCandidates.push(input.slug.trim().toLowerCase());

  const index = rosterIndex(roster);
  const steel = toNum(input.steelMsrp);
  const alu = toNum(input.aluminumMsrp);

  // 1) Exact external / proposed SKU hit → reuse or alias
  const exact =
    (external && index.bySku.get(external)) ||
    index.bySku.get(proposedSku) ||
    null;

  if (exact) {
    const canonical = exact.globalSku.toUpperCase();
    const dimConflict =
      (parsed.lengthIn != null &&
        exact.lengthIn != null &&
        !dimsClose(parsed.lengthIn, exact.lengthIn)) ||
      (parsed.depthIn != null &&
        exact.depthIn != null &&
        !dimsClose(parsed.depthIn, exact.depthIn)) ||
      (parsed.diameterIn != null &&
        exact.diameterIn != null &&
        !dimsClose(parsed.diameterIn, exact.diameterIn));

    const priceConflict =
      !moneyClose(steel, exact.steelMsrp ?? null) ||
      !moneyClose(alu, exact.aluminumMsrp ?? null);

    if (dimConflict) {
      reasons.push(
        `dimension_conflict vs Hub ${canonical}: inbound L/D/Ø disagrees with catalog dims`,
      );
      return {
        parsed,
        proposedSku,
        canonicalSku: null,
        action: "quarantine",
        collision: "dimension_conflict",
        reasons,
        aliasCandidates,
        blockDownstream: true,
      };
    }

    if (priceConflict && (steel != null || alu != null)) {
      reasons.push(
        `price_conflict vs Hub ${canonical}: inbound steel/alu disagrees (workbook duplicate risk)`,
      );
      return {
        parsed,
        proposedSku,
        canonicalSku: canonical,
        action: "quarantine",
        collision: "price_conflict",
        reasons,
        aliasCandidates,
        blockDownstream: true,
      };
    }

    const isAlias =
      Boolean(external && external !== canonical) ||
      Boolean(proposedSku !== canonical);
    if (isAlias) {
      reasons.push(`alias_to_canonical:${canonical}`);
      return {
        parsed,
        proposedSku,
        canonicalSku: canonical,
        action: "alias",
        collision: "alias_match",
        reasons,
        aliasCandidates: [...new Set([...aliasCandidates, proposedSku].filter(Boolean))],
        blockDownstream: false,
      };
    }

    return {
      parsed,
      proposedSku,
      canonicalSku: canonical,
      action: "reuse",
      collision: "exact_canonical",
      reasons: [`reuse:${canonical}`],
      aliasCandidates,
      blockDownstream: false,
    };
  }

  // 2) Title / slug match onto existing FIN-* (Yardi blank SKU path)
  const titleHits = parsed.titleKey ? index.byTitle.get(parsed.titleKey) ?? [] : [];
  const slugHit = input.slug
    ? index.bySlug.get(normalizeTitleKey(input.slug))
    : undefined;
  const softHit = slugHit ?? (titleHits.length === 1 ? titleHits[0] : null);

  if (titleHits.length > 1) {
    reasons.push(
      `unresolved_duplicate: ${titleHits.length} Hub rows share title key "${parsed.titleKey}"`,
    );
    return {
      parsed,
      proposedSku,
      canonicalSku: null,
      action: "quarantine",
      collision: "unresolved_duplicate",
      reasons,
      aliasCandidates,
      blockDownstream: true,
    };
  }

  if (softHit) {
    const canonical = softHit.globalSku.toUpperCase();
    const priceConflict =
      !moneyClose(steel, softHit.steelMsrp ?? null) ||
      !moneyClose(alu, softHit.aluminumMsrp ?? null);
    if (priceConflict && (steel != null || alu != null)) {
      reasons.push(`price_conflict on title/slug match to ${canonical}`);
      return {
        parsed,
        proposedSku,
        canonicalSku: canonical,
        action: "quarantine",
        collision: "price_conflict",
        reasons,
        aliasCandidates,
        blockDownstream: true,
      };
    }
    reasons.push(`title_or_slug_alias:${canonical}`);
    return {
      parsed,
      proposedSku,
      canonicalSku: canonical,
      action: "alias",
      collision: "alias_match",
      reasons,
      aliasCandidates: [...new Set([...aliasCandidates, proposedSku])],
      blockDownstream: false,
    };
  }

  // 3) Height-tier collision: another roster row shares base dims but different BAR/CNT
  if (parsed.heightSpec && parsed.dimsToken) {
    const baseWithoutHeight = proposedSku.replace(/-(BAR|CNT|DIN)$/i, "");
    const conflictingHeight = roster.find((row) => {
      const sku = row.globalSku.toUpperCase();
      if (sku === proposedSku) return false;
      const rowBase = sku.replace(/-(BAR|CNT|DIN)$/i, "");
      if (rowBase !== baseWithoutHeight && sku !== baseWithoutHeight) return false;
      // Same base without height suffix — inbound needs its own -BAR/-CNT identity.
      return true;
    });
    if (conflictingHeight) {
      // Distinct height configs MUST keep unique SKUs; do not alias onto bare base.
      reasons.push(
        `height_disambiguation: keeping ${proposedSku} distinct from ${conflictingHeight.globalSku}`,
      );
    }
  }

  // 4) Generic stem collision (FIN-*-MIS / FIN-*-CHA without item token)
  if (
    isGenericStemSku(proposedSku) ||
    ((parsed.typeCode === "MIS" || parsed.typeCode === "CHA") &&
      !parsed.itemToken &&
      !parsed.dimsToken)
  ) {
    reasons.push(
      `generic_stem_collision: ${proposedSku} lacks measurement/item SPEC (Kindle/Tenjam risk)`,
    );
    return {
      parsed,
      proposedSku,
      canonicalSku: null,
      action: "quarantine",
      collision: "generic_stem_collision",
      reasons,
      aliasCandidates,
      blockDownstream: true,
    };
  }

  // 5) Proposed SKU already used by a different title/dims → quarantine
  const occupied = roster.find(
    (r) => r.globalSku.toUpperCase() === proposedSku.toUpperCase(),
  );
  if (occupied) {
    reasons.push(`unresolved_duplicate: ${proposedSku} already occupied`);
    return {
      parsed,
      proposedSku,
      canonicalSku: null,
      action: "quarantine",
      collision: "unresolved_duplicate",
      reasons,
      aliasCandidates,
      blockDownstream: true,
    };
  }

  reasons.push(`mint:${proposedSku}`);
  return {
    parsed,
    proposedSku,
    canonicalSku: proposedSku,
    action: "mint",
    collision: "none",
    reasons,
    aliasCandidates,
    blockDownstream: false,
  };
}

/**
 * Fail-safe: never send ambiguous / colliding SKUs into Katana MRP, factory
 * cut-list, QBO, GHL, or order execution without deterministic resolution.
 */
export function guardDownstreamDispatch(
  result: SkuNormalizationResult,
  channel: DownstreamChannel,
): { allowed: boolean; channel: DownstreamChannel; reason: string } {
  if (result.blockDownstream || result.action === "quarantine") {
    return {
      allowed: false,
      channel,
      reason:
        result.reasons[0] ??
        `SKU quarantined (${result.collision}) — resolve before ${channel}`,
    };
  }
  if (!result.canonicalSku) {
    return {
      allowed: false,
      channel,
      reason: `No canonical FIN-* resolved — block ${channel}`,
    };
  }
  if (isGenericStemSku(result.canonicalSku) && !result.parsed.itemToken) {
    return {
      allowed: false,
      channel,
      reason: `Generic stem ${result.canonicalSku} blocked for ${channel}`,
    };
  }
  return {
    allowed: true,
    channel,
    reason: `ok:${result.canonicalSku}`,
  };
}

/** Convenience: normalize then assert every downstream channel is safe. */
export function assertSafeForAllDownstream(
  input: NormalizeSkuInput,
  roster: HubSkuRosterEntry[] = [],
): SkuNormalizationResult {
  const result = normalizeAndResolveSku(input, roster);
  for (const channel of ["katana", "factory", "qbo", "ghl", "woocommerce"] as const) {
    const gate = guardDownstreamDispatch(result, channel);
    if (!gate.allowed) {
      throw new Error(`[sku-normalizer] ${gate.reason}`);
    }
  }
  return result;
}

/**
 * Harvest / order ingress helper: resolve a Woo (or workbook) product onto a Hub
 * FIN-* without minting duplicates. Returns null when the row must quarantine
 * (price/dim/generic-stem) so callers skip auto-fill and keep Hub SSOT intact.
 */
export function resolveInboundProductToHubSku(
  input: NormalizeSkuInput,
  roster: HubSkuRosterEntry[],
): {
  hubSku: string | null;
  result: SkuNormalizationResult;
  quarantine: boolean;
} {
  const result = normalizeAndResolveSku(input, roster);
  if (result.blockDownstream || result.action === "quarantine") {
    return { hubSku: result.canonicalSku, result, quarantine: true };
  }
  const hubSku = (result.canonicalSku ?? result.proposedSku)?.toUpperCase() || null;
  if (!hubSku) {
    return { hubSku: null, result, quarantine: true };
  }
  const gate = guardDownstreamDispatch(result, "woocommerce");
  if (!gate.allowed) {
    return { hubSku, result, quarantine: true };
  }
  return { hubSku, result, quarantine: false };
}

/** True for bare FIN-*-MIS / FIN-*-CHA stems that historically collided Kindle/Tenjam. */
export function isAmbiguousGenericFinStem(sku: string | null | undefined): boolean {
  if (!sku) return false;
  return isGenericStemSku(sku.trim().toUpperCase());
}
