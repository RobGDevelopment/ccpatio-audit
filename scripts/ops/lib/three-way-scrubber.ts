/**
 * 3-Way Catalog Harvester & Scrubber Pure Library
 *
 * Pure deterministic helpers (zero DB writes, zero Inngest events):
 * - Hard price-immutability guard (`assertNoPriceFieldsInDecision`)
 * - 6-tier deterministic matcher (Hub Postgres ↔ Woo Staging ↔ Live ccpatio.com)
 * - Aluminum-Only / zero-price / zero-jargon Policy Scrubber with amber diff tracking
 * - Clean #4 family title generator (ZERO dimensions in title)
 * - SEO metadata generator (`seo_title` <= 60 chars, `seo_description` 120–155 chars)
 * - Warranty & Care parser (FIN-* manufactured vs 3P-* resale)
 * - Policy-Scrubbed Brand Copy Reservoir synthesizer
 * - Hard `LOCKED FOR E-COM` readiness gate evaluator
 */

export const FORBIDDEN_PRICE_FIELD_NAMES = new Set<string>([
  "msrp",
  "cost",
  "aluminum_msrp",
  "steel_msrp",
  "sale_price",
  "base_cost",
  "wholesale_cost",
  "price",
  "regular_price",
  "price_delta",
  "aluminumMsrp",
  "steelMsrp",
  "salePrice",
  "baseCost",
  "wholesaleCost",
  "regularPrice",
]);

export class PriceMutationForbiddenError extends Error {
  readonly forbiddenKeys: string[];

  constructor(forbiddenKeys: string[]) {
    super(
      `PRICE MUTATION BLOCKED: Harvester & Applier are 100% read-only for pricing/costs. Forbidden key(s): ${forbiddenKeys.join(", ")}`,
    );
    this.name = "PriceMutationForbiddenError";
    this.forbiddenKeys = forbiddenKeys;
  }
}

/**
 * Recursively scan any decision/patch payload and throw if any forbidden
 * price or cost field is present.
 */
export function findForbiddenPriceKeys(
  value: unknown,
  prefix = "",
): string[] {
  const hits: string[] = [];
  if (!value || typeof value !== "object") return hits;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      hits.push(...findForbiddenPriceKeys(value[i], `${prefix}[${i}]`));
    }
    return hits;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_PRICE_FIELD_NAMES.has(k)) {
      hits.push(path);
    }
    if (v && typeof v === "object") {
      hits.push(...findForbiddenPriceKeys(v, path));
    }
  }
  return hits;
}

export function assertNoPriceFieldsInDecision(payload: unknown): void {
  const hits = findForbiddenPriceKeys(payload);
  if (hits.length > 0) {
    throw new PriceMutationForbiddenError(hits);
  }
}

// ── HTML Entity Decoding & Text Normalization ─────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&nbsp;": " ",
  "&rsquo;": "'",
  "&lsquo;": "'",
  "&rdquo;": '"',
  "&ldquo;": '"',
  "&ndash;": "–",
  "&mdash;": "—",
  "&times;": "×",
  "&reg;": "®",
  "&trade;": "™",
  "&deg;": "°",
  "&hellip;": "…",
};

export function decodeHtmlEntities(input: string | null | undefined): string {
  if (!input) return "";
  let out = String(input);
  // Decode numeric hex entities (&#x2019;)
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
  // Decode numeric decimal entities (&#038;, &#8217;, &#8220;, etc.)
  out = out.replace(/&#(\d+);/g, (_m, dec) => {
    const code = parseInt(dec, 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
  // Decode common named entities (run twice for double-encoded `&amp;#038;`)
  for (let pass = 0; pass < 2; pass += 1) {
    out = out.replace(
      /&(?:amp|lt|gt|quot|apos|nbsp|rsquo|lsquo|rdquo|ldquo|ndash|mdash|times|reg|trade|deg|hellip);/gi,
      (m) => NAMED_ENTITIES[m.toLowerCase()] ?? m,
    );
  }
  return out;
}

export function stripHtmlToPlainText(html: string | null | undefined): string {
  if (!html) return "";
  const text = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// ── Policy Scrubber (Aluminum-Only, Zero Prices, Zero Internal Jargon) ───────

export type ScrubDiff = {
  rule:
    | "aluminum_only"
    | "strip_price"
    | "strip_internal_jargon"
    | "fix_typo"
    | "decode_entities";
  original: string;
  replacement: string;
};

export type ScrubResult = {
  original: string;
  cleaned: string;
  changed: boolean;
  diffs: ScrubDiff[];
  flags: string[];
};

const STEEL_FRAME_RULES: Array<{ re: RegExp; replacement: string; flag: string }> = [
  {
    re: /Aluminum\s+frame\s+recommended\s+for\s+humid\s+climates[^.!?\n]*[.!?]?/gi,
    replacement:
      "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for all-weather coastal, desert, and humid climates.",
    flag: "legacy_humid_climate_steel_holdover",
  },
  {
    re: /\b(?:available\s+in\s+)?(?:powder[- ]coated\s+)?steel\s+(?:and|or|\/)\s+(?:powder[- ]coated\s+)?aluminum\b/gi,
    replacement: "marine-grade powder-coated aluminum",
    flag: "steel_and_aluminum_claim",
  },
  {
    re: /\b(?:available\s+in\s+)?(?:powder[- ]coated\s+)?aluminum\s+(?:and|or|\/)\s+(?:powder[- ]coated\s+)?steel\b/gi,
    replacement: "marine-grade powder-coated aluminum",
    flag: "steel_and_aluminum_claim",
  },
  {
    re: /\b(?:heavy[- ]gauge\s+|galvanized\s+|powder[- ]coated\s+|welded\s+|marine[- ]grade\s+)?steel\s+frames?\b/gi,
    replacement: "marine-grade powder-coated aluminum frame",
    flag: "steel_frame_claim",
  },
  {
    re: /\bpowder[- ]coated\s+steel\b/gi,
    replacement: "marine-grade powder-coated aluminum",
    flag: "powder_coated_steel_claim",
  },
  {
    re: /\bgalvanized\s+steel\b/gi,
    replacement: "marine-grade powder-coated aluminum",
    flag: "steel_claim",
  },
  {
    re: /\bsteel\s+construction\b/gi,
    replacement: "marine-grade powder-coated aluminum construction",
    flag: "steel_claim",
  },
  {
    re: /\b(?:hand[- ]welded|solid|tubular|cold[- ]rolled)\s+steel\b/gi,
    replacement: "marine-grade powder-coated aluminum",
    flag: "steel_claim",
  },
];

const JARGON_PATTERNS: Array<{ re: RegExp; replacement: string; flag: string }> = [
  { re: /\[(?:FIN|3P)-[A-Z0-9-]+\]/gi, replacement: "", flag: "internal_sku_jargon" },
  { re: /\b(?:FIN|3P)-[A-Z0-9]+(?:-[A-Z0-9]+)+\b/gi, replacement: "", flag: "internal_sku_jargon" },
  { re: /-PARENT(?:-\d+)?\b/gi, replacement: "", flag: "parent_suffix_jargon" },
  { re: /\bphase[_\s]?1\b/gi, replacement: "", flag: "phase_1_jargon" },
  { re: /\bWAPF\b/gi, replacement: "", flag: "wapf_jargon" },
  { re: /\bKatana\b/gi, replacement: "", flag: "katana_jargon" },
  { re: /\bSSOT\b/gi, replacement: "", flag: "ssot_jargon" },
  { re: /SELECTED\s+VIA\s+THE\s+DROPDOWNS/gi, replacement: "", flag: "recording_note_jargon" },
  { re: /slated\s+for\s+E-Commerce\s+now/gi, replacement: "", flag: "recording_note_jargon" },
];

const TYPO_PATTERNS: Array<{ re: RegExp; replacement: string; flag: string }> = [
  { re: /\b([2468])'\s*Risers?\b/gi, replacement: '$1" Risers', flag: "riser_foot_inch_typo" },
  { re: /\bBroklyn\b/g, replacement: "Brooklyn", flag: "broklyn_typo" },
];

/**
 * Scrub storefront/marketing copy for Aluminum-Only policy, zero hardcoded prices,
 * zero internal jargon, HTML entity cleanup, and known copy typos.
 */
export function scrubPolicyCopy(rawInput: string | null | undefined): ScrubResult {
  const original = String(rawInput ?? "");
  if (!original.trim()) {
    return { original, cleaned: "", changed: false, diffs: [], flags: [] };
  }

  const diffs: ScrubDiff[] = [];
  const flags = new Set<string>();

  let work = original;

  // 1. Decode HTML entities if present
  const decoded = decodeHtmlEntities(work);
  if (decoded !== work) {
    diffs.push({
      rule: "decode_entities",
      original: work.slice(0, 120),
      replacement: decoded.slice(0, 120),
    });
    flags.add("html_entity_noise");
    work = decoded;
  }

  // 2. Fix known copy typos (e.g., 4' Risers -> 4" Risers)
  for (const rule of TYPO_PATTERNS) {
    work = work.replace(rule.re, (match, ...args) => {
      const rep = match.replace(rule.re, rule.replacement);
      if (rep !== match) {
        diffs.push({ rule: "fix_typo", original: match, replacement: rep });
        flags.add(rule.flag);
      }
      return args.length ? rep : rep;
    });
  }

  // 3. Aluminum-Only policy enforcement
  for (const rule of STEEL_FRAME_RULES) {
    work = work.replace(rule.re, (match) => {
      diffs.push({
        rule: "aluminum_only",
        original: match,
        replacement: rule.replacement,
      });
      flags.add(rule.flag);
      return rule.replacement;
    });
  }
  // Catch any remaining standalone "steel" references (excluding "stainless steel hardware/fasteners/burner")
  work = work.replace(
    /\b(?<!stainless\s)steel\b(?!\s+(?:hardware|fasteners?|bolts?|screws?|burner|burners|pan|tray|mesh|cable))/gi,
    (match) => {
      diffs.push({
        rule: "aluminum_only",
        original: match,
        replacement: "aluminum",
      });
      flags.add("standalone_steel_claim");
      return "aluminum";
    },
  );

  // 4. Zero hardcoded prices in copy
  work = work.replace(
    /(?:\b(?:starting\s+at|from|only|priced\s+at|msrp|list\s+price)\s*)?\(\s*\$\s*\d[\d,]*(?:\.\d{2})?\s*\)|\b(?:starting\s+at|from|priced\s+at|msrp)\s+\$\s*\d[\d,]*(?:\.\d{2})?|\$\s*\d[\d,]*(?:\.\d{2})?/gi,
    (match) => {
      diffs.push({
        rule: "strip_price",
        original: match,
        replacement: "",
      });
      flags.add("hardcoded_price_in_copy");
      return "";
    },
  );

  // 5. Strip internal jargon
  for (const rule of JARGON_PATTERNS) {
    work = work.replace(rule.re, (match) => {
      diffs.push({
        rule: "strip_internal_jargon",
        original: match,
        replacement: rule.replacement,
      });
      flags.add(rule.flag);
      return rule.replacement;
    });
  }

  // Clean whitespace / punctuation artifacts
  const cleaned = work
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([.!?])\s*,\s*/g, "$1 ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    original,
    cleaned,
    changed: cleaned !== original.trim(),
    diffs,
    flags: [...flags],
  };
}

// ── Clean #4 Family Title Generator (ZERO sizes/dimensions in title) ──────────

export type CleanTitleResult = {
  cleanTitle: string;
  hadDimensions: boolean;
  strippedTokens: string[];
};

const PRESERVED_UPPER_TOKENS = new Set([
  "BBQ",
  "LED",
  "BTU",
  "USB",
  "SPF",
  "UV",
  "USA",
  "II",
  "III",
  "LP",
  "NG",
  "OD",
]);

function smartTitleCaseTitle(raw: string): string {
  const letters = raw.replace(/[^A-Za-z]/g, "");
  const upperLetters = letters.replace(/[^A-Z]/g, "").length;
  const isAllCaps =
    letters.length >= 3 &&
    (letters === letters.toUpperCase() || upperLetters / letters.length >= 0.6);
  if (!isAllCaps) {
    return raw
      .replace(/\(([a-z])/g, (_m, ch: string) => `(${ch.toUpperCase()}`)
      .replace(/\bW\/(?=\s*\d+"\s*Risers?\b)/g, "w/");
  }
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      if (/^w\/$/i.test(w)) return "w/";
      const bare = w.replace(/[^A-Za-z0-9']/g, "");
      if (PRESERVED_UPPER_TOKENS.has(bare.toUpperCase())) return w.toUpperCase();
      if (/^\d/.test(w)) return w;
      return w
        .split("-")
        .map((seg) => {
          if (!seg) return seg;
          const m = seg.match(/^([^A-Za-z]*)([A-Za-z])(.*)$/);
          if (!m) return seg.toLowerCase();
          return `${m[1]}${m[2].toUpperCase()}${m[3].toLowerCase()}`;
        })
        .join("-");
    })
    .join(" ");
}

/**
 * Produce a clean #4 product family title with ZERO dimensions/sizes.
 * Example:
 *  - `Bravada Sofa 72" x 34"` -> `Bravada Sofa`
 *  - `BRAVADA SOFA 84X34` -> `Bravada Sofa`
 *  - `Bravada Round Daybed 84" Diameter` -> `Bravada Round Daybed`
 *  - `Laylo Lounger W/4' Risers` -> `Laylo Lounger w/ 4" Risers`
 */
export function generateCleanFamilyTitle(
  rawTitle: string | null | undefined,
): CleanTitleResult {
  const strippedTokens: string[] = [];
  let work = decodeHtmlEntities(String(rawTitle ?? ""))
    .replace(/\[(?:FIN|3P)-[^\]]*\]/gi, (m) => {
      strippedTokens.push(m.trim());
      return " ";
    })
    .replace(/\b(?:FIN|3P)-[A-Z0-9]+(?:-[A-Z0-9]+)+\b/gi, (m) => {
      strippedTokens.push(m.trim());
      return " ";
    })
    .replace(/-PARENT(?:-\d+)?\b/gi, (m) => {
      strippedTokens.push(m.trim());
      return " ";
    })
    .replace(/SELECTED\s+VIA\s+THE\s+DROPDOWNS|slated\s+for\s+E-Commerce\s+now/gi, " ")
    .replace(/\b([2468])'\s*Risers?\b/gi, '$1" Risers')
    .replace(/\bBroklyn\b/g, "Brooklyn")
    .replace(/\bW\/NO\s+ARMS\b/gi, "Without Arms")
    .replace(/\bW\/\s*(\d+"\s*Risers?\b)/gi, "w/ $1")
    .replace(/\bW\/ARMS\b/gi, "With Arms")
    .replace(/\bW\/BASE\b/gi, "With Base")
    .replace(/\bW\/([A-Za-z0-9])/gi, "With $1")
    .trim();

  const isShadeOrCabana = /\b(?:umbrella|canopy|cabana|pergola|pavilion)\b/i.test(work);

  // Protect riser tokens (`4" Risers`, `6" Risers`) temporarily so dimension stripper keeps them
  const protectedRisers: string[] = [];
  work = work.replace(/\b(\d+)\s*"\s*(Risers?)\b/gi, (_m, n, word) => {
    const idx = protectedRisers.length;
    const cap = word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    protectedRisers.push(`${n}" ${cap}`);
    return `__RISER_TOK_${idx}__`;
  });

  // 1. Strip WxDxH or WxD pairs (with or without quotes/spaces, e.g. 72" x 34", 72x34, 72" X 34" X 31")
  // Preserve compact model/canopy ratios like `2×2`, `8x8`, `10x10` on umbrellas & cabanas
  work = work.replace(
    /\b(\d+(?:\.\d+)?)\s*("|''|in\.?)?\s*[xX×]\s*(\d+(?:\.\d+)?)\s*("|''|in\.?)?(?:\s*[xX×]\s*(\d+(?:\.\d+)?)\s*("|''|in\.?)?)?(?:\s*(SH|BH|AH|W|D|H))?(?=$|\s|[,.;:)\]-])/gi,
    (m, n1: string, u1: string | undefined, n2: string, u2: string | undefined, n3: string | undefined, u3: string | undefined, suffix: string | undefined) => {
      const hasUnit = Boolean(u1 || u2 || u3 || suffix);
      const maxNum = Math.max(Number(n1), Number(n2), n3 ? Number(n3) : 0);
      if (!hasUnit && !n3 && (maxNum < 10 || (isShadeOrCabana && maxNum <= 14))) {
        return m;
      }
      strippedTokens.push(m.trim());
      return " ";
    },
  );

  // 2. Strip Diameter / Radius callouts (`84" Diameter`, `Ø 64"`, `Diameter 84"`, `d15cm`)
  work = work.replace(
    /(?:Ø\s*\d+(?:\.\d+)?\s*"?(?:\s*\(\d+cm\))?|\b\d+(?:\.\d+)?\s*(?:"|in\.?)?\s*(?:Diameter|Round\s+Dia\.?|Dia\.?)\b|\bDiameter\s*\d+(?:\.\d+)?\s*"?|\bd\d+(?:\.\d+)?cm\b)/gi,
    (m) => {
      strippedTokens.push(m.trim());
      return " ";
    },
  );

  // 3. Strip standalone inch dimensions (`72"`, `84"`, `31" BH`, `24" SH`, `18"`)
  work = work.replace(
    /\b\d+(?:\.\d+)?\s*"(?:\s*(?:SH|BH|AH|W|D|H|Seat|Back|Arm))?(?=$|\s|[,.;:)\]-])/gi,
    (m) => {
      strippedTokens.push(m.trim());
      return " ";
    },
  );

  // 4. Strip foot/inch umbrella spans or standalone `72in` / `96 in`
  work = work.replace(/\b\d+(?:\.\d+)?\s*(?:in\.?|inches)\b/gi, (m) => {
    strippedTokens.push(m.trim());
    return " ";
  });

  // 5. Strip trailing facing parentheticals or `-LS` / `-RS` on family title
  work = work.replace(/\(\s*(?:right|left)[- ]?side(?:\s+facing)?\s*\)/gi, (m) => {
    strippedTokens.push(m.trim());
    return " ";
  });
  work = work.replace(/\s*-\s*(?:LS|RS)\s*$/i, (m) => {
    strippedTokens.push(m.trim());
    return "";
  });

  // Restore protected riser tokens
  work = work.replace(/__RISER_TOK_(\d+)__/g, (_m, i) => protectedRisers[Number(i)] ?? "");

  work = work
    .replace(/\(\s*\)/g, " ")
    .replace(/\s*[-–—|,:]+\s*$/g, "")
    .replace(/^\s*[-–—|,:]+\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const cleanTitle = smartTitleCaseTitle(work).replace(/\b(?:Laylo|Lay'd)\b/gi, "Laylo");

  return {
    cleanTitle,
    hadDimensions: strippedTokens.length > 0,
    strippedTokens,
  };
}

// ── SEO Metadata Generator ────────────────────────────────────────────────────

export function slugifyClean(input: string): string {
  return decodeHtmlEntities(input)
    .toLowerCase()
    .replace(/['’"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+(?:sync|copy)(?:-\d+)?$/i, "")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

export type GeneratedSeo = {
  slug: string;
  seoTitle: string;
  seoDescription: string;
};

import {
  buildArchetypeSafeDescription,
  buildArchetypeSafeMaterialsAndCare,
  classifyProductMaterialArchetype,
  fixOrientationCopyForSku,
  sanitizeGeneratedCopyForArchetype,
} from "../../../src/server/ecommerce/three-way-catalog-truth";

export {
  generateCleanSeoMetadata as generateSeoMetadata,
  generateCleanFriendlyProductName,
  isThirdPartyBrandProduct,
  looksLikeRawSku,
  resolveWarrantyDefaults,
  deduplicateRepeatedPhrases,
  classifyProductMaterialArchetype,
  buildArchetypeSafeMaterialsAndCare,
  buildArchetypeSafeDescription,
  sanitizeGeneratedCopyForArchetype,
  fixOrientationCopyForSku,
} from "../../../src/server/ecommerce/three-way-catalog-truth";

export const COASTAL_ALUMINUM_PDP_REPLACEMENT =
  "Online orders are crafted exclusively in rust-proof, marine-grade powder-coated aluminum for coastal marine-layer and all-climate warranty protection. Custom steel-frame builds are available through our showrooms.";

export function isTrackingPixelUrl(url: string | null | undefined): boolean {
  const raw = String(url ?? "").trim().toLowerCase();
  if (!raw) return false;
  return (
    /bat\.bing\.com/i.test(raw) ||
    /facebook\.com\/tr\b/i.test(raw) ||
    /google-analytics\.com/i.test(raw) ||
    /googletagmanager\.com/i.test(raw) ||
    /doubleclick\.net/i.test(raw) ||
    /analytics\.google\.com/i.test(raw) ||
    /px\.ads\.linkedin\.com/i.test(raw) ||
    /ct\.pinterest\.com/i.test(raw)
  );
}

export function isEcommerceProductPageUrl(url: string | null | undefined): boolean {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return /^\/product\/[^/]+/i.test(u.pathname);
  } catch {
    return /\/product\/[^/]+/i.test(raw);
  }
}

function truncateAtWordBoundary(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(maxLen * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\s-]+$/, "")}.`;
}

export type FieldProposal = {
  field:
    | "storefront_display_title"
    | "subheader_text"
    | "marketing_description"
    | "construction_details"
    | "image_url"
    | "gallery_image_urls"
    | "slug"
    | "seo_title"
    | "seo_description"
    | "product_url"
    | "warranty_term_months"
    | "warranty_covers"
    | "collection_label";
  table: "ecommerce_listings" | "finished_goods_catalog";
  currentHub: string | string[] | number | null;
  proposedValue: string | string[] | number | null;
  source: string;
  safeFill: boolean;
  operatorLocked: boolean;
  scrubDiffs: ScrubDiff[];
  note?: string;
};

export type ConflictItem = {
  globalSku: string;
  listingId: string | null;
  familyKey: string;
  familyTitle: string;
  field:
    | "storefront_display_title"
    | "marketing_description"
    | "image_url"
    | "gallery_image_urls"
    | "dimensions";
  hubValue: string | string[] | null;
  stagingValue: string | string[] | null;
  liveValue: string | string[] | null;
  defaultChoice: "hub" | "staging" | "live";
  operatorLocked: boolean;
  scrubDiffs: ScrubDiff[];
  readOnlyPrices: {
    hubAluminumMsrp: number | null;
    hubFgMsrp: number | null;
    hubCost: number | null;
    stagingPrice: number | null;
    livePrice: number | null;
    staleStorefrontPrice: boolean;
  };
};

export type UnlistedSyncedSkuAudit = {
  globalSku: string;
  originalName: string;
  category: string;
  classification: "active_child_variation" | "standalone_uncurated";
  stagingParentId: number | null;
  stagingParentName: string | null;
  stagingParentSlug: string | null;
  stagingVariationId: number | null;
  stagingAttributes: string[];
  recommendedAction: string;
  readinessLocked: boolean;
  failingGates: string[];
  readOnlyMsrp: number | null;
  readOnlyCost: number | null;
};

export type CatalogGateRow = {
  globalSku: string;
  listingId: string | null;
  familyKey: string;
  productName: string;
  cleanTitle: string;
  category: string;
  productOrigin: string | null;
  hasListing: boolean;
  isUnlistedSynced12: boolean;
  unlistedClassification: "active_child_variation" | "standalone_uncurated" | null;
  unlistedParentNote: string | null;
  syncToWoo: boolean;
  launchPhase: string | null;
  katanaVariantId: number | null;
  shipProfileComplete: boolean;
  readinessLocked: boolean;
  failingGates: string[];
  readOnlyAluminumMsrp: number | null;
  readOnlyFgMsrp: number | null;
  readOnlyCost: number | null;
  readOnlyMarginUsd: number | null;
  stagingPrice: number | null;
  livePrice: number | null;
  matchTier: string | null;
  imageUrl: string | null;
  suggestedStage: boolean;
};

export type OrphanRecord = {
  source: "staging" | "live";
  externalId: string | number;
  sku: string | null;
  slug: string | null;
  name: string;
  url: string | null;
  imageUrl: string | null;
  readOnlyPrice: number | null;
  type: string;
  reason: string;
};

export type ContradictionRecord = {
  id: string;
  severity: "critical" | "warning" | "info";
  category:
    | "stale_pu_price_popup"
    | "legacy_steel_claim"
    | "humid_climate_holdover"
    | "stray_sitemap_url"
    | "broken_image"
    | "staging_media_non_200"
    | "hub_copy_typo"
    | "swatch_hover_gap"
    | "stale_storefront_price";
  url: string;
  sku: string | null;
  summary: string;
  evidence: string;
  recommendedFix: string;
};

export type FamilyBackfillGroup = {
  familyKey: string;
  cleanFamilyTitle: string;
  collectionLabel: string;
  skuCount: number;
  globalSkus: string[];
  listingIds: string[];
  heroImageUrl: string | null;
  readOnlyPriceRange: string;
  sharedProposals: FieldProposal[];
  perSkuProposals: Array<{
    globalSku: string;
    listingId: string | null;
    productName: string;
    proposals: FieldProposal[];
  }>;
};

export type MatrixFieldCoverage = {
  number: number;
  label: string;
  hubTarget: string;
  populatedCount: number;
  totalCount: number;
  notes: string;
};

export type ThreeWayHarvestPayload = {
  generatedAt: string;
  mode: {
    playwrightRan: boolean;
    stagingConnected: boolean;
    liveReachable: boolean;
  };
  baselineCounts: {
    skuMappingsTotal: number;
    skuMappingsFinishedGood: number;
    skuMappingsActive: number;
    skuMappingsSyncToWooTrue: number;
    skuMappingsSyncToWooFalse: number;
    finishedGoodsCatalogTotal: number;
    ecommerceListingsLive: number;
    ecommerceListingsPhase1: number;
    ecommerceListingsLater: number;
    catalogShipProfilesTotal: number;
    thirdPartySourcesTotal: number;
    productBomLines: number;
    skuAliasesTotal: number;
    productAssetsTotal: number;
    finishAssetsTotal: number;
    storefrontAddonsActive: number;
    stagingParentsTotal: number;
    stagingVariationsTotal: number;
    stagingWapfCount: number;
    liveSitemapProducts: number;
    liveStoreApiProducts: number;
    livePagesCount: number;
    livePostsCount: number;
    brandReservoirPassages: number;
    unlistedSynced12Count: number;
    katanaUnsyncedStagingCount: number;
    mediaRewritesVerified200: number;
    mediaRewritesFailed: number;
  };
  fieldMatrix22: MatrixFieldCoverage[];
  extraHubColumnsDiscovered: Array<{
    table: string;
    column: string;
    populated: number;
    purpose: string;
  }>;
  tab1Families: FamilyBackfillGroup[];
  tab2Conflicts: ConflictItem[];
  tab3CatalogRows: CatalogGateRow[];
  tab3UnlistedSynced12: UnlistedSyncedSkuAudit[];
  tab3Orphans: OrphanRecord[];
  tab4Contradictions: ContradictionRecord[];
};

// ── 6-Tier Deterministic Matcher ──────────────────────────────────────────────

export type MatchTier =
  | "tier_1_exact_sku"
  | "tier_2_parent_strip"
  | "tier_3_woo_sku_or_alias"
  | "tier_4_slug_or_parent_inheritance"
  | "tier_5_collection_name_dims"
  | "tier_6_orphan";

export type HubMatchCandidate = {
  globalSku: string;
  wooSku?: string | null;
  legacyBaseSku?: string | null;
  slug?: string | null;
  productUrl?: string | null;
  collectionLabel?: string | null;
  title?: string | null;
  productName?: string | null;
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  aliases?: string[];
};

export type ExternalProductForMatch = {
  source: "staging" | "live";
  externalId: string | number;
  sku?: string | null;
  slug?: string | null;
  name: string;
  parentSlug?: string | null;
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
};

export type MatchOutcome = {
  tier: MatchTier;
  matchedGlobalSkus: string[];
  reason: string;
  confidence: "high" | "medium" | "none";
};

export const GENERIC_PRODUCT_NAME_BLOCKLIST = new Set<string>([
  "sofa",
  "chair",
  "table",
  "ottoman",
  "sectional",
  "lounger",
  "chaise",
  "chaise lounge",
  "bench",
  "stool",
  "barstool",
  "bar stool",
  "counter stool",
  "umbrella",
  "pillow",
  "throw pillow",
  "fire pit",
  "fire table",
  "heater",
  "planter",
  "side table",
  "end table",
  "coffee table",
  "dining table",
  "dining chair",
  "lounge chair",
  "club chair",
  "daybed",
  "loveseat",
  "love seat",
  "cover",
  "base",
  "umbrella base",
  "cushion",
  "cushions",
]);

function normSku(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toUpperCase();
}

function stripParentSuffix(sku: string): string {
  return normSku(sku).replace(/-PARENT(?:-\d+)?$/i, "");
}

function normSlug(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  try {
    if (s.startsWith("http://") || s.startsWith("https://")) {
      const pathname = new URL(s).pathname.replace(/^\/+|\/+$/g, "");
      const segs = pathname.split("/").filter(Boolean);
      return (segs[segs.length - 1] ?? "").toLowerCase();
    }
  } catch {
    // not a URL
  }
  return s.replace(/^\/+|\/+$/g, "").split("/").pop()?.toLowerCase() ?? "";
}

function normalizeNameTokens(raw: string): string {
  return generateCleanFamilyTitle(raw)
    .cleanTitle.toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dimsWithinTolerance(
  ext: { widthIn?: number | null; depthIn?: number | null },
  hub: { widthIn?: number | null; depthIn?: number | null },
  tolerance = 0.6,
): boolean {
  const ew = ext.widthIn ?? null;
  const ed = ext.depthIn ?? null;
  const hw = hub.widthIn ?? null;
  const hd = hub.depthIn ?? null;
  if (ew == null || hw == null || ew <= 0 || hw <= 0) return false;
  if (ed != null && hd != null && ed > 0 && hd > 0) {
    const direct = Math.abs(ew - hw) <= tolerance && Math.abs(ed - hd) <= tolerance;
    const swapped = Math.abs(ew - hd) <= tolerance && Math.abs(ed - hw) <= tolerance;
    return direct || swapped;
  }
  return Math.abs(ew - hw) <= tolerance;
}

export type HubMatchIndex = {
  byGlobalSku: Map<string, HubMatchCandidate>;
  byWooOrAlias: Map<string, HubMatchCandidate[]>;
  bySlug: Map<string, HubMatchCandidate[]>;
  byStagingParentSlug: Map<string, string[]>;
  candidates: HubMatchCandidate[];
};

export function buildHubMatchIndex(
  candidates: HubMatchCandidate[],
  stagingParentSlugToSkus?: Map<string, string[]>,
): HubMatchIndex {
  const byGlobalSku = new Map<string, HubMatchCandidate>();
  const byWooOrAlias = new Map<string, HubMatchCandidate[]>();
  const bySlug = new Map<string, HubMatchCandidate[]>();

  const pushMap = (map: Map<string, HubMatchCandidate[]>, key: string, item: HubMatchCandidate) => {
    if (!key) return;
    const list = map.get(key) ?? [];
    if (!list.some((x) => x.globalSku === item.globalSku)) {
      list.push(item);
      map.set(key, list);
    }
  };

  for (const c of candidates) {
    const g = normSku(c.globalSku);
    if (!g) continue;
    byGlobalSku.set(g, c);
    if (c.wooSku) pushMap(byWooOrAlias, normSku(c.wooSku), c);
    if (c.legacyBaseSku) pushMap(byWooOrAlias, normSku(c.legacyBaseSku), c);
    for (const a of c.aliases ?? []) {
      pushMap(byWooOrAlias, normSku(a), c);
    }
    const slug = normSlug(c.slug);
    if (slug) pushMap(bySlug, slug, c);
    const urlSlug = normSlug(c.productUrl);
    if (urlSlug) pushMap(bySlug, urlSlug, c);
  }

  return {
    byGlobalSku,
    byWooOrAlias,
    bySlug,
    byStagingParentSlug: stagingParentSlugToSkus ?? new Map(),
    candidates,
  };
}

/**
 * 6-Tier Deterministic Matcher:
 * 1. Exact SKU (`global_sku`)
 * 2. `-PARENT(-\d+)?` strip -> `global_sku` / `woo_sku`
 * 3. `woo_sku` / `legacy_base_sku` / `sku_aliases`
 * 4. Exact `slug` OR Live↔Staging parent-variation inheritance
 * 5. Collection + clean name + dimensions (±0.6") with generic-name blocklist
 * 6. Orphan
 */
export function matchExternalProductToHub(
  ext: ExternalProductForMatch,
  index: HubMatchIndex,
): MatchOutcome {
  const rawSku = normSku(ext.sku);

  // Tier 1: Exact global_sku
  if (rawSku && index.byGlobalSku.has(rawSku)) {
    return {
      tier: "tier_1_exact_sku",
      matchedGlobalSkus: [index.byGlobalSku.get(rawSku)!.globalSku],
      reason: `Exact global_sku match (${rawSku})`,
      confidence: "high",
    };
  }

  // Tier 2: Strip `-PARENT(-\d+)?`
  if (rawSku && /-PARENT(?:-\d+)?$/i.test(rawSku)) {
    const bare = stripParentSuffix(rawSku);
    if (bare && index.byGlobalSku.has(bare)) {
      return {
        tier: "tier_2_parent_strip",
        matchedGlobalSkus: [index.byGlobalSku.get(bare)!.globalSku],
        reason: `Parent-suffix stripped (${rawSku} -> ${bare})`,
        confidence: "high",
      };
    }
    const aliasHit = bare ? index.byWooOrAlias.get(bare) : undefined;
    if (aliasHit && aliasHit.length > 0) {
      return {
        tier: "tier_2_parent_strip",
        matchedGlobalSkus: aliasHit.map((h) => h.globalSku),
        reason: `Parent-suffix stripped alias match (${rawSku} -> ${bare})`,
        confidence: "high",
      };
    }
  }

  // Tier 3: woo_sku / legacy_base_sku / sku_aliases
  if (rawSku && index.byWooOrAlias.has(rawSku)) {
    const hits = index.byWooOrAlias.get(rawSku)!;
    return {
      tier: "tier_3_woo_sku_or_alias",
      matchedGlobalSkus: hits.map((h) => h.globalSku),
      reason: `Matched via woo_sku/legacy/alias (${rawSku})`,
      confidence: "high",
    };
  }

  // Tier 4: Exact slug OR Live↔Staging parent-variation inheritance
  const extSlug = normSlug(ext.slug);
  if (extSlug) {
    const slugHits = index.bySlug.get(extSlug);
    if (slugHits && slugHits.length > 0) {
      return {
        tier: "tier_4_slug_or_parent_inheritance",
        matchedGlobalSkus: slugHits.map((h) => h.globalSku),
        reason: `Exact slug match (${extSlug})`,
        confidence: "high",
      };
    }
    const inherited = index.byStagingParentSlug.get(extSlug);
    if (inherited && inherited.length > 0) {
      return {
        tier: "tier_4_slug_or_parent_inheritance",
        matchedGlobalSkus: [...new Set(inherited)],
        reason: `Live↔Staging parent-variation inheritance via slug (${extSlug})`,
        confidence: "high",
      };
    }
  }
  const parentSlug = normSlug(ext.parentSlug);
  if (parentSlug) {
    const inherited = index.byStagingParentSlug.get(parentSlug);
    if (inherited && inherited.length > 0) {
      return {
        tier: "tier_4_slug_or_parent_inheritance",
        matchedGlobalSkus: [...new Set(inherited)],
        reason: `Parent slug inheritance (${parentSlug})`,
        confidence: "high",
      };
    }
  }

  // Tier 5: Collection + name + dimensions (±0.6") with generic-name blocklist
  const extNormName = normalizeNameTokens(ext.name);
  if (
    extNormName &&
    extNormName.length >= 5 &&
    !GENERIC_PRODUCT_NAME_BLOCKLIST.has(extNormName)
  ) {
    const tier5Hits: HubMatchCandidate[] = [];
    for (const c of index.candidates) {
      const hubName = normalizeNameTokens(c.title || c.productName || "");
      if (!hubName || GENERIC_PRODUCT_NAME_BLOCKLIST.has(hubName)) continue;

      const coll = (c.collectionLabel ?? "").trim().toLowerCase();
      const hasCollectionOverlap =
        coll.length >= 3 &&
        extNormName.includes(coll) &&
        hubName.includes(coll);
      const exactCleanName = hubName === extNormName;
      if (!exactCleanName && !hasCollectionOverlap) continue;

      if (exactCleanName || dimsWithinTolerance(ext, c, 0.6)) {
        // When matching by collection + partial name, require both name token overlap AND ±0.6" dims
        if (!exactCleanName) {
          const extWords = new Set(extNormName.split(" ").filter((w) => w.length >= 3));
          const hubWords = hubName.split(" ").filter((w) => w.length >= 3);
          const overlap = hubWords.filter((w) => extWords.has(w)).length;
          if (overlap < 2) continue;
        }
        tier5Hits.push(c);
      }
    }

    if (tier5Hits.length > 0) {
      return {
        tier: "tier_5_collection_name_dims",
        matchedGlobalSkus: tier5Hits.map((h) => h.globalSku),
        reason: `Collection + clean name + dims (±0.6") match (${extNormName})`,
        confidence: "medium",
      };
    }
  }

  // Tier 6: Orphan
  return {
    tier: "tier_6_orphan",
    matchedGlobalSkus: [],
    reason: "No deterministic match across Tiers 1–5",
    confidence: "none",
  };
}

// ── Hard LOCKED FOR E-COM Gate Evaluator ──────────────────────────────────────

export type EcomReadinessInput = {
  globalSku: string;
  katanaVariantId: number | null | undefined;
  shipProfile: {
    lengthIn: number | string | null | undefined;
    widthIn: number | string | null | undefined;
    heightIn: number | string | null | undefined;
    weightLb: number | string | null | undefined;
  } | null;
  aluminumMsrp: number | string | null | undefined;
  fgMsrp: number | string | null | undefined;
  fgCost: number | string | null | undefined;
  baseCost: number | string | null | undefined;
  wholesaleCost?: number | string | null | undefined;
  currentlySyncedToWoo: boolean;
};

export type EcomReadinessResult = {
  locked: boolean;
  failingGates: string[];
  effectiveMsrp: number | null;
  effectiveCost: number | null;
  marginUsd: number | null;
};

function parsePositiveNumber(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNonNegativeNumber(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Evaluates the 3 mandatory Owner Override #2 E-Commerce Readiness Gates:
 *  1. `katana_variant_id IS NOT NULL` (> 0)
 *  2. `catalog_ship_profiles` row with `length_in > 0 AND width_in > 0 AND height_in > 0 AND weight_lb > 0`
 *  3. Positive margin: `effective_msrp = COALESCE(el.aluminum_msrp, fg.msrp) > effective_cost`
 *     AND `effective_msrp > 0`; AND for currently unsynced SKUs, also require `effective_cost > 0`.
 */
export function evaluateEcomReadinessLock(
  input: EcomReadinessInput,
): EcomReadinessResult {
  const failingGates: string[] = [];

  // Gate 1: Katana Variant ID
  const katanaId = parsePositiveNumber(input.katanaVariantId);
  if (katanaId == null) {
    failingGates.push("Missing Katana Variant ID");
  }

  // Gate 2: Complete Ship Profile (L x W x H & Weight > 0)
  const sp = input.shipProfile;
  const spLen = parsePositiveNumber(sp?.lengthIn);
  const spWid = parsePositiveNumber(sp?.widthIn);
  const spHei = parsePositiveNumber(sp?.heightIn);
  const spWgt = parsePositiveNumber(sp?.weightLb);
  if (!sp || spLen == null || spWid == null || spHei == null || spWgt == null) {
    const missingDims: string[] = [];
    if (spLen == null) missingDims.push("L");
    if (spWid == null) missingDims.push("W");
    if (spHei == null) missingDims.push("H");
    if (spWgt == null) missingDims.push("Weight");
    failingGates.push(
      !sp
        ? "Missing Ship Profile (L×W×H & Weight)"
        : `Incomplete Ship Profile (missing ${missingDims.join("/")})`,
    );
  }

  // Gate 3: Positive margin (and cost > 0 on currently unsynced SKUs)
  const effectiveMsrp =
    parsePositiveNumber(input.aluminumMsrp) ?? parsePositiveNumber(input.fgMsrp);
  const effectiveCost =
    parsePositiveNumber(input.fgCost) ??
    parsePositiveNumber(input.baseCost) ??
    parsePositiveNumber(input.wholesaleCost) ??
    parseNonNegativeNumber(input.fgCost) ??
    parseNonNegativeNumber(input.baseCost) ??
    parseNonNegativeNumber(input.wholesaleCost);

  if (effectiveMsrp == null || effectiveMsrp <= 0) {
    failingGates.push("Missing Effective MSRP (aluminum_msrp / fg.msrp)");
  }

  if (!input.currentlySyncedToWoo && (effectiveCost == null || effectiveCost <= 0)) {
    failingGates.push("Uncosted SKU (effective cost <= $0)");
  }

  const costForMargin = effectiveCost ?? 0;
  const marginUsd =
    effectiveMsrp != null ? Number((effectiveMsrp - costForMargin).toFixed(2)) : null;

  if (effectiveMsrp != null && effectiveMsrp <= costForMargin) {
    failingGates.push(
      `Non-positive margin (MSRP $${effectiveMsrp.toFixed(2)} <= Cost $${costForMargin.toFixed(2)})`,
    );
  }

  return {
    locked: failingGates.length > 0,
    failingGates,
    effectiveMsrp,
    effectiveCost,
    marginUsd,
  };
}

// ── Staging -> Live Media URL Candidate Rewriter ──────────────────────────────

export function candidateLiveMediaUrl(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  if (!/ccpatiodev2\.primeview\.com/i.test(raw)) return null;
  return raw.replace(
    /^https?:\/\/ccpatiodev2\.primeview\.com/i,
    "https://www.ccpatio.com",
  );
}

// ── Warranty & Care Parser (/cc-patio-warranty-care-instructions/) ───────────

export type ParsedWarrantyPolicy = {
  manufactured: {
    warrantyTermMonths: number;
    warrantyCovers: string;
    careSummary: string;
  };
  resale: {
    warrantyTermMonths: number;
    warrantyCovers: string;
    careSummary: string;
  };
  rawFlags: string[];
};

export function parseWarrantyAndCarePage(
  rawHtmlOrText: string | null | undefined,
): ParsedWarrantyPolicy {
  const plain = stripHtmlToPlainText(rawHtmlOrText ?? "");
  const scrubbed = scrubPolicyCopy(plain);
  const text = scrubbed.cleaned;

  // Detect explicit frame warranty year count if mentioned (e.g. "5-year" / "10-year" / "15-year")
  const yearMatch = text.match(/(\d{1,2})\s*[- ]?year/i);
  const parsedYears = yearMatch ? Number(yearMatch[1]) : 5;
  const finMonths =
    Number.isFinite(parsedYears) && parsedYears >= 1 && parsedYears <= 25
      ? parsedYears * 12
      : 60;

  // Extract concise care snippet if present
  const careMatch = text.match(
    /(?:care\s*(?:&|and)\s*maintenance|cleaning|mild\s+soap)[\s\S]{0,420}/i,
  );
  const careExcerpt = careMatch
    ? truncateAtWordBoundary(careMatch[0].replace(/\s+/g, " "), 260)
    : "Clean powder-coated aluminum frames with mild soap and fresh water; rinse and dry with a soft cloth. Brush loose debris from Sunbrella cushions and spot-clean per Sunbrella care guidelines.";

  return {
    manufactured: {
      warrantyTermMonths: finMonths,
      warrantyCovers:
        `CC Patio Residential Structural Warranty (${Math.round(finMonths / 12)}-year marine-grade powder-coated aluminum frame weld & structural integrity).`,
      careSummary: scrubPolicyCopy(careExcerpt).cleaned,
    },
    resale: {
      warrantyTermMonths: 12,
      warrantyCovers:
        "Original third-party manufacturer warranty applies (coverage varies by brand and component). Contact CC Patio with your order number for warranty claim assistance.",
      careSummary:
        "Follow original manufacturer care and seasonal protection instructions; clean exterior surfaces with mild soap and fresh water.",
    },
    rawFlags: scrubbed.flags,
  };
}

// ── Brand Copy Reservoir Synthesizer (Zero DB Tables — JSON/In-Memory) ────────

export type BrandCopyPassage = {
  sourceUrl: string;
  sourceType: "page" | "post";
  title: string;
  excerpt: string;
  keywords: string[];
  scrubbedFlags: string[];
};

export function buildBrandCopyPassage(input: {
  sourceUrl: string;
  sourceType: "page" | "post";
  title: string;
  rawHtml: string;
}): BrandCopyPassage | null {
  const plain = stripHtmlToPlainText(input.rawHtml);
  if (plain.length < 80) return null;
  const scrubbed = scrubPolicyCopy(plain);
  const cleanTitle = scrubPolicyCopy(decodeHtmlEntities(input.title)).cleaned;
  const paragraphs = scrubbed.cleaned
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 70 && p.length <= 650 && !/^(?:home|menu|contact|cart|checkout)/i.test(p));
  const best = paragraphs[0] ?? truncateAtWordBoundary(scrubbed.cleaned, 360);
  if (!best || best.length < 60) return null;

  const keywords = [
    ...new Set(
      `${cleanTitle} ${best}`
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4),
    ),
  ].slice(0, 40);

  return {
    sourceUrl: input.sourceUrl,
    sourceType: input.sourceType,
    title: cleanTitle,
    excerpt: best,
    keywords,
    scrubbedFlags: scrubbed.flags,
  };
}

export function synthesizeBrandCopyFromReservoir(input: {
  cleanTitle: string;
  globalSku?: string | null;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
  isThirdParty?: boolean;
  reservoir: BrandCopyPassage[];
}): {
  marketingDescription: string;
  constructionDetails: string;
  matchedSourceUrl: string | null;
} {
  const arch = classifyProductMaterialArchetype({
    globalSku: input.globalSku,
    productName: input.cleanTitle,
    drawingSection: input.drawingSection,
    surfaceProfile: input.surfaceProfile,
    productArchetype: input.productArchetype,
  });

  const titleTokens = `${input.collectionLabel ?? ""} ${input.cleanTitle} ${input.drawingSection ?? ""}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4);

  let bestPassage: BrandCopyPassage | null = null;
  let bestScore = 0;

  for (const p of input.reservoir) {
    // Never pull cushion/fabric passages onto tables, fire pits, heaters, or umbrellas
    if (
      arch.isNoCushionHardscape &&
      /\b(?:sunbrella|ultraleather|cushions?|reticulated\s+foam)\b/i.test(p.excerpt)
    ) {
      continue;
    }
    // Never pull aluminum-frame passages onto soft goods (pillows / cushions / covers)
    if (
      arch.isSoftGoods &&
      /\b(?:aluminum\s+frames?|powder[- ]coated|welded|rinse\s+frames?)\b/i.test(p.excerpt)
    ) {
      continue;
    }
    let score = 0;
    const kwSet = new Set(p.keywords);
    for (const tok of titleTokens) {
      if (kwSet.has(tok)) score += tok === (input.collectionLabel ?? "").toLowerCase() ? 3 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestPassage = p;
    }
  }

  const coll = (input.collectionLabel ?? "").trim();
  const title = generateCleanFamilyTitle(input.cleanTitle).cleanTitle || input.cleanTitle;

  const intro = input.isThirdParty
    ? `Curated by CC Patio, the ${title} brings refined outdoor performance and enduring style to residential patios and luxury hospitality spaces.`
    : arch.isNoCushionHardscape || arch.isSoftGoods
      ? buildArchetypeSafeDescription({
          cleanTitle: title,
          collectionLabel: coll,
          isThirdParty: false,
          globalSku: input.globalSku,
          productName: title,
          drawingSection: input.drawingSection,
          surfaceProfile: input.surfaceProfile,
          productArchetype: input.productArchetype,
        })
      : `Handcrafted in Phoenix, Arizona by CC Patio, the ${title}${coll && !title.toLowerCase().includes(coll.toLowerCase()) ? ` from the ${coll} Collection` : ""} is engineered with a marine-grade powder-coated aluminum frame built to thrive in desert sun and coastal air.`;

  const reservoirBit =
    bestPassage && bestScore >= 2
      ? ` ${truncateAtWordBoundary(bestPassage.excerpt, 240)}`
      : "";

  const marketingDescription = sanitizeGeneratedCopyForArchetype(`${intro}${reservoirBit}`, {
    field: "marketing_description",
    cleanTitle: title,
    isThirdParty: input.isThirdParty,
    globalSku: input.globalSku,
    productName: title,
    drawingSection: input.drawingSection,
    surfaceProfile: input.surfaceProfile,
    productArchetype: input.productArchetype,
  });

  const constructionDetails = buildArchetypeSafeMaterialsAndCare({
    isThirdParty: input.isThirdParty,
    globalSku: input.globalSku,
    productName: title,
    drawingSection: input.drawingSection,
    surfaceProfile: input.surfaceProfile,
    productArchetype: input.productArchetype,
  });

  return {
    marketingDescription,
    constructionDetails,
    matchedSourceUrl: bestPassage && bestScore >= 2 ? bestPassage.sourceUrl : null,
  };
}
