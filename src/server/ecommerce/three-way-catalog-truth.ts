/**
 * Client-safe 3-Way Catalog Truth, Policy Scrubber, Intelligent Pre-Fill,
 * and Plain-English Readiness Helpers.
 *
 * ZERO DB / fs / next/headers imports so both Server Actions and `"use client"`
 * components inside `/embed/admin/master-catalog` can share the exact same rules.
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
      `Price changes are Admin-only in the Hub. Blocked field(s): ${forbiddenKeys.join(", ")}`,
    );
    this.name = "PriceMutationForbiddenError";
    this.forbiddenKeys = forbiddenKeys;
  }
}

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
    const p = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_PRICE_FIELD_NAMES.has(k)) {
      hits.push(p);
    }
    if (v && typeof v === "object") {
      hits.push(...findForbiddenPriceKeys(v, p));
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

// ── HTML Entity Decoding & Plain-Text Extraction ──────────────────────────────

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
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
  out = out.replace(/&#(\d+);/g, (_m, dec) => {
    const code = parseInt(dec, 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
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

// ── Silent Background Policy Scrubber (Aluminum-Only, Zero Prices/Jargon) ─────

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

export function scrubPolicyCopy(rawInput: string | null | undefined): ScrubResult {
  const original = String(rawInput ?? "");
  if (!original.trim()) {
    return { original, cleaned: "", changed: false, diffs: [], flags: [] };
  }

  const diffs: ScrubDiff[] = [];
  const flags = new Set<string>();
  let work = original;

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

  for (const rule of TYPO_PATTERNS) {
    work = work.replace(rule.re, (match) => {
      const rep = match.replace(rule.re, rule.replacement);
      if (rep !== match) {
        diffs.push({ rule: "fix_typo", original: match, replacement: rep });
        flags.add(rule.flag);
      }
      return rep;
    });
  }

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

/** Calm, non-technical pill text summarizing any silent background policy cleanup. */
export function calmScrubNotice(diffs: ScrubDiff[]): string | null {
  if (!diffs || diffs.length === 0) return null;
  const rules = new Set(diffs.map((d) => d.rule));
  if (rules.has("aluminum_only")) {
    return "Cleaned for Aluminum-Only";
  }
  if (rules.has("strip_price")) {
    return "Removed embedded price from description";
  }
  if (rules.has("strip_internal_jargon")) {
    return "Removed internal code from wording";
  }
  if (rules.has("fix_typo")) {
    return "Fixed wording typo";
  }
  return null;
}

// ── SKU-as-Title Guard & Clean Product Name Generator ─────────────────────────

/**
 * Returns true if a string looks like a raw internal SKU/code
 * (e.g. `3P-XHO-CHA-BLU-GRN`, `FIN-BRV-SOF-72X34`, `FIN-KIN-MIS`, `JOB-12345`).
 */
export function looksLikeRawSku(raw: string | null | undefined): boolean {
  const s = String(raw ?? "").trim();
  if (!s) return false;
  if (/^(?:FIN|3P|FAB|PWD|DKT|JOB|QA-TEST|RAW)-[A-Z0-9-]+$/i.test(s)) {
    return true;
  }
  // Hyphen-only code with >= 3 uppercase/digit segments and no spaces
  if (!/\s/.test(s) && /^[A-Z0-9]{2,5}(?:-[A-Z0-9]{2,8}){2,}$/.test(s)) {
    return true;
  }
  return false;
}

/** True if text looks like an uncurated ALL-CAPS internal factory/ERP memo. */
export function isAllCapsInternalMemo(raw: string | null | undefined): boolean {
  const s = String(raw ?? "").trim();
  if (!s) return false;
  if (looksLikeRawSku(s)) return true;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 8) return false;
  const upper = letters.replace(/[^A-Z]/g, "").length;
  const upperRatio = upper / letters.length;
  if (upperRatio < 0.9) return false;
  // Short brand/product titles like "BRAVADA SOFA" vs longer ERP memos with codes/dims/slashes
  return (
    /\b(?:FIN|3P)-|\d+\s*[xX×]\s*\d+|W\/|SH\b|BH\b|AH\b|LS\b|RS\b|\bCUSTOM\b|\bERP\b|\bSKU\b/.test(
      s,
    ) || s.length >= 24
  );
}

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
    // Still fix lowercase words immediately after opening parentheses, e.g. "(bar Height)" -> "(Bar Height)"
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

const KNOWN_RAW_SKU_FRIENDLY_NAMES: Record<string, string> = {
  "FIN-WFT-FLY-BST-17X21-HALFBACK": "Half Back Barstool",
  "FIN-TJM-MIS-LAYLOLOUNGER": "Laylo Lounger",
};

export type CleanTitleResult = {
  cleanTitle: string;
  hadDimensions: boolean;
  strippedTokens: string[];
  needsFriendlyName: boolean;
};

/**
 * Produce a clean customer-facing product name with ZERO dimensions and NEVER a raw SKU.
 */
export function generateCleanFriendlyProductName(
  rawTitle: string | null | undefined,
  fallbacks: Array<string | null | undefined> = [],
): CleanTitleResult {
  const candidates = [rawTitle, ...fallbacks];
  for (const candidate of candidates) {
    const raw = String(candidate ?? "").trim();
    if (!raw || looksLikeRawSku(raw)) continue;

    const strippedTokens: string[] = [];
    let work = decodeHtmlEntities(raw)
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

    const protectedRisers: string[] = [];
    work = work.replace(/\b(\d+)\s*"\s*(Risers?)\b/gi, (_m, n, word) => {
      const idx = protectedRisers.length;
      const cap = word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      protectedRisers.push(`${n}" ${cap}`);
      return `__RISER_TOK_${idx}__`;
    });

    work = work.replace(
      /\b(\d+(?:\.\d+)?)\s*("|''|in\.?)?\s*[xX×]\s*(\d+(?:\.\d+)?)\s*("|''|in\.?)?(?:\s*[xX×]\s*(\d+(?:\.\d+)?)\s*("|''|in\.?)?)?(?:\s*(SH|BH|AH|W|D|H))?(?=$|\s|[,.;:)\]-])/gi,
      (m, n1: string, u1: string | undefined, n2: string, u2: string | undefined, n3: string | undefined, u3: string | undefined, suffix: string | undefined) => {
        const hasUnit = Boolean(u1 || u2 || u3 || suffix);
        const maxNum = Math.max(Number(n1), Number(n2), n3 ? Number(n3) : 0);
        // Preserve compact model/canopy ratios like `2×2`, `8x8`, `10x10` on umbrellas & cabanas
        if (!hasUnit && !n3 && (maxNum < 10 || (isShadeOrCabana && maxNum <= 14))) {
          return m;
        }
        strippedTokens.push(m.trim());
        return " ";
      },
    );

    work = work.replace(
      /(?:Ø\s*\d+(?:\.\d+)?\s*"?(?:\s*\(\d+cm\))?|\b\d+(?:\.\d+)?\s*(?:"|in\.?)?\s*(?:Diameter|Round\s+Dia\.?|Dia\.?)\b|\bDiameter\s*\d+(?:\.\d+)?\s*"?|\bd\d+(?:\.\d+)?cm\b)/gi,
      (m) => {
        strippedTokens.push(m.trim());
        return " ";
      },
    );

    work = work.replace(
      /\b\d+(?:\.\d+)?\s*"(?:\s*(?:SH|BH|AH|W|D|H|Seat|Back|Arm))?(?=$|\s|[,.;:)\]-])/gi,
      (m) => {
        strippedTokens.push(m.trim());
        return " ";
      },
    );

    work = work.replace(/\b\d+(?:\.\d+)?\s*(?:in\.?|inches)\b/gi, (m) => {
      strippedTokens.push(m.trim());
      return " ";
    });

    work = work.replace(/\(\s*(?:right|left)[- ]?side(?:\s+facing)?\s*\)/gi, (m) => {
      strippedTokens.push(m.trim());
      return " ";
    });
    work = work.replace(/\s*-\s*(?:LS|RS)\s*$/i, (m) => {
      strippedTokens.push(m.trim());
      return "";
    });

    work = work.replace(
      /__RISER_TOK_(\d+)__/g,
      (_m, i) => protectedRisers[Number(i)] ?? "",
    );

    work = work
      .replace(/\(\s*\)/g, " ")
      .replace(/\s*[-–—|,:]+\s*$/g, "")
      .replace(/^\s*[-–—|,:]+\s*/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    const cleanTitle = smartTitleCaseTitle(work).replace(/\b(?:Laylo|Lay'd)\b/gi, "Laylo");
    if (cleanTitle && !looksLikeRawSku(cleanTitle)) {
      return {
        cleanTitle,
        hadDimensions: strippedTokens.length > 0,
        strippedTokens,
        needsFriendlyName: false,
      };
    }
  }

  for (const candidate of candidates) {
    const key = String(candidate ?? "").trim().toUpperCase();
    if (key && KNOWN_RAW_SKU_FRIENDLY_NAMES[key]) {
      return {
        cleanTitle: KNOWN_RAW_SKU_FRIENDLY_NAMES[key],
        hadDimensions: false,
        strippedTokens: [],
        needsFriendlyName: false,
      };
    }
  }

  return {
    cleanTitle: "",
    hadDimensions: false,
    strippedTokens: [],
    needsFriendlyName: true,
  };
}

// ── 3rd-Party Brand & Warranty Detection (NEVER assumes FIN-* = CC Patio) ─────

const KNOWN_THIRD_PARTY_SKU_PREFIXES = [
  "3P-",
  "FIN-KIN-", // Kindle Living Heaters
  "FIN-TJM-", // Tenjam (Freelo / Laylo / Lay'd)
  "FIN-TUC-", // Tuuci
  "FIN-SHM-", // Shademaker
  "FIN-FRK-", // Frankford Umbrellas
  "FIN-TRG-", // Treasure Garden
  "FIN-INF-", // Infratech
  "FIN-BRM-", // Bromic
  "FIN-FMG-", // Fire Magic
  "FIN-BLZ-", // Blaze
];

const KNOWN_THIRD_PARTY_BRAND_RE =
  /\b(?:kindle|tenjam|freelo|laylo|lay'd|tuuci|shademaker|frankford|treasure\s+garden|fire\s+magic|blaze|breeo|american\s+fyre|ledge\s+lounger|sunstone|infratech|bromic|galtech|tropitone|gloster|barlow\s+tyrie)\b/i;

export type WarrantyResolution = {
  isThirdParty: boolean;
  brandReason: string;
  warrantyTermMonths: number;
  warrantyLabel: string;
  warrantyCovers: string;
};

export function isThirdPartyBrandProduct(input: {
  globalSku?: string | null;
  productOrigin?: string | null;
  thirdPartyBrand?: string | null;
  hasThirdPartySource?: boolean;
  productName?: string | null;
  collectionLabel?: string | null;
}): { isThirdParty: boolean; reason: string } {
  const sku = String(input.globalSku ?? "").trim().toUpperCase();
  if (input.hasThirdPartySource || (input.thirdPartyBrand && input.thirdPartyBrand.trim())) {
    return {
      isThirdParty: true,
      reason: `3rd-party brand (${input.thirdPartyBrand?.trim() || "partner supplier"})`,
    };
  }
  const origin = String(input.productOrigin ?? "").trim().toLowerCase();
  if (origin === "resale" || origin === "third_party" || origin === "3rd_party") {
    return { isThirdParty: true, reason: "3rd-party resale catalog item" };
  }
  for (const prefix of KNOWN_THIRD_PARTY_SKU_PREFIXES) {
    if (sku.startsWith(prefix)) {
      return { isThirdParty: true, reason: `3rd-party brand line (${prefix.replace(/-$/, "")})` };
    }
  }
  const combinedText = `${input.productName ?? ""} ${input.collectionLabel ?? ""}`;
  const brandHit = combinedText.match(KNOWN_THIRD_PARTY_BRAND_RE);
  if (brandHit) {
    return { isThirdParty: true, reason: `3rd-party brand (${brandHit[0]})` };
  }
  return { isThirdParty: false, reason: "CC Patio Phoenix manufactured" };
}

// ── Archetype Material, Warranty & Orientation Guards ────────────────────────

export type ProductMaterialArchetype = {
  isNoCushionHardscape: boolean;
  isTableOrFireTable: boolean;
  isUmbrella: boolean;
  isFireOrHeater: boolean;
  hasStoneOrDektonTop: boolean;
  isUpholsteredSeating: boolean;
  isSoftGoods: boolean;
};

export function classifyProductMaterialArchetype(input: {
  globalSku?: string | null;
  productName?: string | null;
  drawingSection?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
}): ProductMaterialArchetype {
  const sku = String(input.globalSku ?? "").trim().toUpperCase();
  const name = String(input.productName ?? "").trim().toLowerCase();
  const section = String(input.drawingSection ?? "").trim().toLowerCase();
  const surface = String(input.surfaceProfile ?? "").trim().toLowerCase();
  const arch = String(input.productArchetype ?? "").trim().toLowerCase();
  const text = `${name} ${section} ${arch}`;

  const isSoftGoods =
    /-(?:PIL|CSH|COV)(?:-|$)/.test(sku) ||
    /^FIN-(?:BRV|CAB)-MIS-(?:12X24|17|17X17|23|23X23)$/i.test(sku) ||
    arch === "pillow" ||
    arch === "cushion" ||
    arch === "cover" ||
    arch === "pillow_or_cover" ||
    /\b(?:throw\s+pillow|lumbar\s+pillow|square\s+pillow|accent\s+pillow|pillow|lumbar|replacement\s+cushion|cushion\s+only|protective\s+cover|furniture\s+cover|umbrella\s+cover|cover)\b/i.test(
      `${name} ${section} ${arch}`,
    );

  const isUmbrella =
    !isSoftGoods &&
    (/-UMB(?:-|$)/.test(sku) ||
      arch === "umbrella" ||
      /\b(?:umbrella|canopy)\b/i.test(text));

  const isFireOrHeater =
    !isSoftGoods &&
    (/-(?:FIR|FTB|HTR|KIN)(?:-|$)/.test(sku) ||
      arch === "fire_table" ||
      arch === "heater_lamp" ||
      /\b(?:fire\s*pit|fire\s*table|firepit|heater|kindle|infratech|bromic|lamp)\b/i.test(text));

  const isTableOrFireTable =
    !isSoftGoods &&
    (/-(?:TAB|TBL|FTB)(?:-|$)/.test(sku) ||
      arch === "table" ||
      arch === "fire_table" ||
      /\b(?:dining\s+table|bar\s+table|coffee\s+table|side\s+table|end\s+table|console\s+table|cocktail\s+table|bistro\s+table|counter\s+table|pub\s+table|fly\s+table|fire\s+table|table)\b/i.test(
        `${name} ${arch}`,
      ));

  const isAccessoryHardscape =
    !isSoftGoods &&
    (/-PLN(?:-|$)/.test(sku) ||
      /\b(?:planter|umbrella\s+base|base\s+only|riser\s+set)\b/i.test(name));

  const isNoCushionHardscape =
    !isSoftGoods &&
    (isTableOrFireTable || isFireOrHeater || isUmbrella || isAccessoryHardscape);

  const hasStoneOrDektonTop =
    !isSoftGoods &&
    (/dekton|stone|tabletop|table\s+top/i.test(surface) ||
      /\b(?:dekton|porcelain\s+top|stone\s+top|tabletop)\b/i.test(name) ||
      (isTableOrFireTable && !isUmbrella));

  const isUpholsteredSeating = !isNoCushionHardscape && !isSoftGoods;

  return {
    isNoCushionHardscape,
    isTableOrFireTable,
    isUmbrella,
    isFireOrHeater,
    hasStoneOrDektonTop,
    isUpholsteredSeating,
    isSoftGoods,
  };
}

export function buildArchetypeSafeMaterialsAndCare(input: {
  isThirdParty?: boolean;
  globalSku?: string | null;
  productName?: string | null;
  drawingSection?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
}): string {
  if (input.isThirdParty) {
    return "Commercial-grade outdoor construction curated by CC Patio for year-round exterior durability. Clean periodically with mild soap and fresh water; avoid harsh or abrasive cleaners.";
  }
  const arch = classifyProductMaterialArchetype(input);
  if (arch.isSoftGoods) {
    const sku = String(input.globalSku ?? "").trim().toUpperCase();
    const name = String(input.productName ?? "").trim().toLowerCase();
    if (/-COV(?:-|$)/.test(sku) || /\bcover\b/i.test(name)) {
      return "Tailored from breathable, weather-resistant outdoor protective cover fabric engineered for desert sun, rain, and coastal air. Brush away surface dust and clean with mild soap and fresh water; allow to air-dry completely before folding or storing.";
    }
    return "Tailored in solution-dyed Sunbrella® or Ultraleather® outdoor performance upholstery with weather-resistant outdoor insert fill. Brush away loose debris and spot-clean fabric with mild soap and lukewarm water; allow to air-dry completely.";
  }
  if (arch.isUmbrella) {
    return "Marine-grade powder-coated aluminum pole and outdoor shade architecture engineered for desert, coastal, and humid climates. Rinse the frame with mild soap and fresh water and allow the shade top to dry completely before closing or storing.";
  }
  if (arch.isFireOrHeater) {
    return "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round desert, coastal, and humid outdoor living. Wipe exterior powder-coated aluminum surfaces with mild soap and fresh water and inspect burner and hardware seasonally.";
  }
  if (arch.isTableOrFireTable) {
    return "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round desert, coastal, and humid outdoor living, finished for lasting tabletop performance. Clean aluminum frames and tabletop surfaces with mild soap and fresh water; avoid harsh or abrasive cleaners.";
  }
  if (arch.isNoCushionHardscape) {
    return "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round desert, coastal, and humid outdoor living. Rinse frames with mild soap and fresh water and dry with a soft cloth.";
  }
  return "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round desert, coastal, and humid outdoor living. Rinse frames with mild soap and fresh water; clean Sunbrella cushions with warm water and gentle soap.";
}

export function buildArchetypeSafeDescription(input: {
  cleanTitle: string;
  collectionLabel?: string | null;
  isThirdParty?: boolean;
  globalSku?: string | null;
  productName?: string | null;
  drawingSection?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
}): string {
  const title = input.cleanTitle || "CC Patio Piece";
  if (input.isThirdParty) {
    return `Curated by CC Patio, the ${title} brings dependable outdoor performance and refined style to residential patios and commercial hospitality spaces.`;
  }
  const arch = classifyProductMaterialArchetype(input);
  if (arch.isSoftGoods) {
    const sku = String(input.globalSku ?? "").trim().toUpperCase();
    const name = String(input.productName ?? title).trim().toLowerCase();
    if (/-COV(?:-|$)/.test(sku) || /\bcover\b/i.test(name)) {
      return `Designed by CC Patio to safeguard outdoor furniture across desert sun, rain, and coastal air, the ${title} is tailored from breathable, weather-resistant outdoor cover fabric.`;
    }
    return `Tailored by CC Patio for refined outdoor lounging, the ${title} pairs solution-dyed Sunbrella® or Ultraleather® performance upholstery with plush, weather-resistant outdoor insert fill engineered for lasting color and comfort.`;
  }
  if (arch.isTableOrFireTable) {
    return `Handcrafted in Phoenix by CC Patio, the ${title} features a hand-welded marine-grade powder-coated aluminum frame engineered for outdoor dining, entertaining, and all-weather durability.`;
  }
  if (arch.isUmbrella || arch.isFireOrHeater || arch.isNoCushionHardscape) {
    return `Engineered for refined outdoor living, the ${title} delivers architectural marine-grade powder-coated aluminum construction and dependable all-weather performance for residential patios and hospitality spaces.`;
  }
  return `Handcrafted in Phoenix by CC Patio, the ${title} features a marine-grade powder-coated aluminum frame paired with custom Sunbrella outdoor cushions designed for year-round comfort.`;
}

const NO_CUSHION_FORBIDDEN_RE =
  /\b(?:sunbrella|ultraleather|cushions?|reticulated\s+foam)\b/i;

const SOFT_GOODS_FORBIDDEN_FRAME_RE =
  /\b(?:aluminum\s+frames?|powder[- ]coated\s+aluminum|rinse\s+frames?|hand[- ]welded|structural\s+weld)\b/i;

export function sanitizeGeneratedCopyForArchetype(
  text: string,
  input: {
    field: "marketing_description" | "construction_details" | "warranty_covers";
    cleanTitle?: string;
    isThirdParty?: boolean;
    globalSku?: string | null;
    productName?: string | null;
    drawingSection?: string | null;
    surfaceProfile?: string | null;
    productArchetype?: string | null;
  },
): string {
  const clean = scrubPolicyCopy(text).cleaned;
  const arch = classifyProductMaterialArchetype(input);
  if (arch.isSoftGoods && SOFT_GOODS_FORBIDDEN_FRAME_RE.test(clean)) {
    if (input.field === "construction_details") {
      return buildArchetypeSafeMaterialsAndCare(input);
    }
    if (input.field === "marketing_description") {
      return buildArchetypeSafeDescription({
        ...input,
        cleanTitle: input.cleanTitle || input.productName || "CC Patio Piece",
      });
    }
    return "CC Patio Soft-Goods & Performance Fabric Warranty covering seam tailoring and outdoor fabric durability per Sunbrella® / Ultraleather® manufacturer guidelines.";
  }
  if (arch.isNoCushionHardscape && NO_CUSHION_FORBIDDEN_RE.test(clean)) {
    if (input.field === "construction_details") {
      return buildArchetypeSafeMaterialsAndCare(input);
    }
    if (input.field === "marketing_description") {
      return buildArchetypeSafeDescription({
        ...input,
        cleanTitle: input.cleanTitle || input.productName || "CC Patio Piece",
      });
    }
    return clean
      .replace(/,?\s*quick[- ]dry\s+outdoor\s+cushions?/gi, "")
      .replace(/,?\s*(?:and\s+)?(?:Sunbrella|Ultraleather)(?:\s+or\s+(?:Sunbrella|Ultraleather))?(?:\s+(?:fabrics?|upholstery|cushions?))?/gi, "")
      .replace(/,?\s*reticulated\s+foam/gi, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .trim();
  }
  if (!arch.hasStoneOrDektonTop && /\bdekton\b/i.test(clean)) {
    if (input.field === "warranty_covers") {
      return clean
        .replace(/\s*(?:and|,)\s*Dekton\s+surfaces/gi, "")
        .replace(/;\s*manufacturer\s+warranty\s+applies\s+to\s+Dekton[^.)]*/gi, "")
        .replace(/\bDekton\s+surfaces\b/gi, "outdoor surfaces")
        .replace(/\bDekton\b/gi, "outdoor")
        .replace(/\s{2,}/g, " ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .trim();
    }
    if (input.field === "construction_details") {
      return clean
        .replace(/\s*(?:and|,|with)\s*(?:premium\s+)?Dekton(?:\s+(?:stone|surfaces?|tabletops?))?/gi, "")
        .replace(/\s{2,}/g, " ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .trim();
    }
  }
  return clean;
}

/** Detect embedded WxD size in a display title that contradicts the canonical SKU (e.g. `36" X 36"` on `...-42X42`). */
export function detectSkuTitleSizeMismatch(
  globalSku: string,
  title: string | null | undefined,
): { mismatched: boolean; skuSize: string | null; titleSize: string | null } {
  const rawTitle = decodeHtmlEntities(title ?? "").trim();
  if (!rawTitle) return { mismatched: false, skuSize: null, titleSize: null };
  const skuMatch = globalSku.toUpperCase().match(/-(\d{2,3})X(\d{2,3})(?:-|$)/);
  const titleMatch = rawTitle.match(/\b(\d{2,3})(?:\.\d+)?\s*(?:"|''|in\.?)?\s*[xX×]\s*(\d{2,3})(?:\.\d+)?\s*(?:"|''|in\.?)?/);
  if (!titleMatch) return { mismatched: false, skuSize: skuMatch ? `${skuMatch[1]}x${skuMatch[2]}` : null, titleSize: null };
  const titleSize = `${titleMatch[1]}x${titleMatch[2]}`;
  if (!skuMatch) return { mismatched: false, skuSize: null, titleSize };
  const skuSize = `${skuMatch[1]}x${skuMatch[2]}`;
  const skuSwapped = `${skuMatch[2]}x${skuMatch[1]}`;
  return {
    mismatched: titleSize !== skuSize && titleSize !== skuSwapped,
    skuSize,
    titleSize,
  };
}

/** Validate and repair `-LS` (Left-Side) vs `-RS` (Right-Side) orientation copy consistency. */
export function fixOrientationCopyForSku(
  globalSku: string,
  text: string | null | undefined,
): { changed: boolean; fixed: string; expectedFacing: "left" | "right" | null } {
  const raw = String(text ?? "");
  const sku = globalSku.trim().toUpperCase();
  const isLs = /(?:^|-)LS(?:-|$)/.test(sku);
  const isRs = /(?:^|-)RS(?:-|$)/.test(sku);
  if ((!isLs && !isRs) || (isLs && isRs) || !raw.trim()) {
    return { changed: false, fixed: raw, expectedFacing: null };
  }
  // Ignore copy explicitly describing BOTH orientations ("left or right-side facing")
  if (
    /\bleft[- ]?(?:(?:side|hand)\s+)?(?:arm\s+)?(?:or|and|\/)\s*right[- ]?(?:side|facing|hand)(?:\s+arm)?\b/i.test(
      raw,
    )
  ) {
    return { changed: false, fixed: raw, expectedFacing: isLs ? "left" : "right" };
  }
  if (
    /\bright[- ]?(?:(?:side|hand)\s+)?(?:arm\s+)?(?:or|and|\/)\s*left[- ]?(?:side|facing|hand)(?:\s+arm)?\b/i.test(
      raw,
    )
  ) {
    return { changed: false, fixed: raw, expectedFacing: isLs ? "left" : "right" };
  }

  let fixed = raw;
  if (isLs) {
    fixed = fixed
      .replace(
        /\bright([- ])side(\s+arm)?\s+facing\b/gi,
        (m, sep: string, arm: string | undefined) =>
          `${m[0] === "R" ? "Left" : "left"}${sep}side${arm ?? ""} facing`,
      )
      .replace(
        /\bright([- ])facing\b/gi,
        (m, sep: string) => `${m[0] === "R" ? "Left" : "left"}${sep}facing`,
      )
      .replace(
        /\bright([- ])hand(\s+arm)?(\s+facing)?\b/gi,
        (m, sep: string, arm: string | undefined, facing: string | undefined) =>
          `${m[0] === "R" ? "Left" : "left"}${sep}hand${arm ?? ""}${facing ?? ""}`,
      )
      .replace(/\(\s*right[- ]side\s*\)/gi, "(Left-Side)");
    return { changed: fixed !== raw, fixed, expectedFacing: "left" };
  }
  fixed = fixed
    .replace(
      /\bleft([- ])side(\s+arm)?\s+facing\b/gi,
      (m, sep: string, arm: string | undefined) =>
        `${m[0] === "L" ? "Right" : "right"}${sep}side${arm ?? ""} facing`,
    )
    .replace(
      /\bleft([- ])facing\b/gi,
      (m, sep: string) => `${m[0] === "L" ? "Right" : "right"}${sep}facing`,
    )
    .replace(
      /\bleft([- ])hand(\s+arm)?(\s+facing)?\b/gi,
      (m, sep: string, arm: string | undefined, facing: string | undefined) =>
        `${m[0] === "L" ? "Right" : "right"}${sep}hand${arm ?? ""}${facing ?? ""}`,
    )
    .replace(/\(\s*left[- ]side\s*\)/gi, "(Right-Side)");
  return { changed: fixed !== raw, fixed, expectedFacing: "right" };
}

export function resolveWarrantyDefaults(input: {
  globalSku?: string | null;
  productOrigin?: string | null;
  thirdPartyBrand?: string | null;
  hasThirdPartySource?: boolean;
  productName?: string | null;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
}): WarrantyResolution {
  const check = isThirdPartyBrandProduct(input);
  if (check.isThirdParty) {
    return {
      isThirdParty: true,
      brandReason: check.reason,
      warrantyTermMonths: 12,
      warrantyLabel: "1-Year Manufacturer Warranty",
      warrantyCovers:
        "1-Year Manufacturer Warranty backed by the original brand; coverage details vary by manufacturer and component.",
    };
  }
  const arch = classifyProductMaterialArchetype(input);
  if (arch.isSoftGoods) {
    return {
      isThirdParty: false,
      brandReason: check.reason,
      warrantyTermMonths: 60,
      warrantyLabel: "5-Year Performance Fabric & Tailoring Warranty",
      warrantyCovers:
        "CC Patio Soft-Goods & Performance Fabric Warranty covering seam tailoring and outdoor fabric durability per Sunbrella® / Ultraleather® manufacturer guidelines.",
    };
  }
  const warrantyCovers = arch.hasStoneOrDektonTop
    ? "5-Year CC Patio Structural Warranty on marine-grade powder-coated aluminum frames against structural weld and manufacturing defects; manufacturer warranty applies to Dekton tabletop surfaces."
    : "5-Year CC Patio Structural Warranty on marine-grade powder-coated aluminum frames against structural weld and manufacturing defects.";
  return {
    isThirdParty: false,
    brandReason: check.reason,
    warrantyTermMonths: 60,
    warrantyLabel: "5-Year CC Patio Structural Warranty",
    warrantyCovers,
  };
}

export function formatWarrantySummary(
  termMonths: number | null | undefined,
  covers: string | null | undefined,
): string | null {
  const cleanCovers = covers ? scrubPolicyCopy(covers).cleaned : "";
  if (termMonths != null && termMonths > 0) {
    const years = termMonths % 12 === 0 ? `${termMonths / 12}-Year` : `${termMonths}-Month`;
    if (cleanCovers) {
      if (new RegExp(`\\b${years.replace("-", "[- ]")}\\b`, "i").test(cleanCovers)) {
        return cleanCovers;
      }
      return `${years} Warranty — ${cleanCovers}`;
    }
    return termMonths >= 60
      ? "5-Year CC Patio Structural Warranty"
      : `${years} Manufacturer Warranty`;
  }
  return cleanCovers || null;
}

// ── Clean SEO Metadata Generator (Zero "Uncategorized" & Zero Duplicates) ─────

const PLACEHOLDER_LABELS = new Set([
  "uncategorized",
  "general",
  "misc",
  "miscellaneous",
  "n/a",
  "na",
  "none",
  "other",
  "default",
  "unknown",
]);

function isPlaceholderLabel(val: string | null | undefined): boolean {
  const s = String(val ?? "").trim().toLowerCase();
  return !s || PLACEHOLDER_LABELS.has(s);
}

/** Deduplicate repeated consecutive words or 2-word phrases (e.g. "Outdoor Furniture Outdoor Furniture"). */
export function deduplicateRepeatedPhrases(text: string): string {
  return text
    .replace(/\b(\w+\s+\w+)\s+\1\b/gi, "$1")
    .replace(/\b(\w+)\s+\1\b/gi, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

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

// ── Phase 0c: whole-sentence meta descriptions (no "..." cut-offs) ──────────

export const SEO_DESCRIPTION_MIN = 120;
export const SEO_DESCRIPTION_TARGET_MAX = 155;
export const SEO_DESCRIPTION_HARD_MAX = 160;

/**
 * Hub's pre-0c generator cut copy at ~152 chars and appended "..." (39 of 42 stored Woo
 * descriptions, 206 of 213 Hub descriptions). Copy ending in "..." / "…" is that pattern.
 */
export function isLegacyTruncatedSeoDescription(value: string | null | undefined): boolean {
  return /(?:\.{3}|…)\s*$/.test(String(value ?? "").trim());
}

/** Blank or legacy-truncated copy may be regenerated; anything else is treated as human copy. */
export function shouldRegenerateSeoDescription(value: string | null | undefined): boolean {
  const trimmed = String(value ?? "").trim();
  return !trimmed || isLegacyTruncatedSeoDescription(trimmed);
}

const SENTENCE_END_RE = /[.!?]["'”’)]*$/;

/**
 * Periods after these never end a sentence ("2x2m (approx. 6.5 ft)", "Ste. 100", "U.S. made").
 * Matched against the word just before the period, case-insensitively.
 */
const NON_TERMINAL_ABBREVIATION_RE =
  /(?:^|[\s(“"'])(?:approx|appx|in|ft|sq|lbs?|oz|no|nos|ste|vs|u\.s|e\.g|i\.e|dia|est|incl|max|min|qty|w|h|d|l)\.$/i;

/**
 * One line → sentences. Splits after `.` `!` `?` (plus closing quotes/parens) when the next word
 * starts with a capital or digit, but never after a known abbreviation and never while a `(` is
 * still open, so "(approx. 6.5 x 6.5 ft.)" stays inside its sentence.
 */
function splitLineIntoSentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    let end = i + 1;
    while (end < line.length && /["'”’)]/.test(line[end])) {
      if (line[end] === ")") depth = Math.max(0, depth - 1);
      end += 1;
    }
    const gap = /^\s+/.exec(line.slice(end));
    if (!gap) continue;
    const nextStart = end + gap[0].length;
    if (!/["“(]?[A-Z0-9]/.test(line.slice(nextStart, nextStart + 2))) continue;
    if (depth > 0) continue;
    if (ch === "." && NON_TERMINAL_ABBREVIATION_RE.test(line.slice(start, i + 1))) continue;
    out.push(line.slice(start, end));
    start = nextStart;
    i = nextStart - 1;
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

/**
 * Plain text → complete sentences, in order. A fragment ending in "..." / "…" is an earlier
 * cut-off and ends the list; short unpunctuated lines (headings such as "Features") are dropped.
 */
export function splitWholeSentences(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const rawLine of String(text ?? "").split(/\n+/)) {
    let line = rawLine.replace(/\s+/g, " ").trim();
    if (!line) continue;
    if (!SENTENCE_END_RE.test(line) && !/(?:\.{3}|…)$/.test(line)) {
      if (line.length < 40) continue;
      line = `${line.replace(/[,;:\s–—-]+$/, "")}.`;
    }
    for (const piece of splitLineIntoSentences(line)) {
      const sentence = piece.trim();
      if (!sentence) continue;
      if (/(?:\.{3}|…)$/.test(sentence)) return out;
      out.push(sentence);
    }
  }
  return out;
}

/**
 * Longest independent-clause prefix (`;` `:` `–` `—`, never a comma, which would leave a
 * fragment) of an over-long sentence, closed with a period.
 */
function clausePrefix(sentence: string, max: number): string | null {
  const room = sentence.slice(0, max);
  let cut = -1;
  for (const m of room.matchAll(/\s*(?:[;:]|\s[–—])\s/g)) {
    if ((m.index ?? 0) >= 60) cut = m.index ?? -1;
  }
  if (cut < 0) return null;
  return `${sentence.slice(0, cut).replace(/[,;:\s–—-]+$/, "")}.`;
}

/** Greedy whole sentences in order; the sentence at `clauseAt` may fall back to a clause prefix. */
function fitWholeSentences(sentences: string[], max: number, clauseAt = 0): { text: string; used: number } {
  let out = "";
  let used = 0;
  for (const [i, raw] of sentences.entries()) {
    const room = max - (out ? out.length + 1 : 0);
    const sentence = raw.length > room && i === clauseAt ? clausePrefix(raw, room - 1) : raw;
    if (!sentence) break;
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > max) break;
    out = next;
    used += 1;
  }
  return { text: out, used };
}

function padWholeSentences(text: string, pads: readonly string[], min: number, max: number): string {
  let out = text;
  for (const pad of pads) {
    if (out.length >= min) break;
    const lower = out.toLowerCase();
    if (lower.includes(pad.toLowerCase())) continue;
    if (/\bphoenix\b/i.test(pad) && /\bphoenix\b/.test(lower)) continue;
    const next = out ? `${out} ${pad}` : pad;
    if (next.length <= max) out = next;
  }
  return out;
}

const normForMatch = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * True when a body sentence opens by naming the product ("The Ocean Round Side Table …",
 * "The Waterfall Table …" for "Fly Waterfall Table", "The Tenjam Moon Chair is …"): its first
 * two or more words, after an optional "the"/"our", are a run of the title's words. Prefixing
 * "Shop the <Name> by CC Patio." to such a sentence would say the name twice in a row.
 */
export function bodyOpensWithProductName(sentence: string, title: string): boolean {
  const titleWords = normForMatch(title).split(" ").filter(Boolean);
  const words = normForMatch(sentence).split(" ").filter(Boolean);
  if (words[0] === "the" || words[0] === "our") words.shift();
  if (titleWords.length === 0 || words.length === 0) return false;
  for (let t = 0; t < titleWords.length; t += 1) {
    let n = 0;
    while (t + n < titleWords.length && n < words.length && titleWords[t + n] === words[n]) n += 1;
    // A brand alone ("Kindle Living designs …") is not the product name: the run must reach a
    // product noun ("… Side Table", "… Moon Chair").
    if (n >= Math.min(2, titleWords.length) && words.slice(0, n).some((w) => PRODUCT_NOUN_RE.test(w))) return true;
  }
  return false;
}

const PRODUCT_NOUN_RE =
  /^(?:tables?|chairs?|sofas?|loveseats?|loungers?|lounge|chaises?|ottomans?|benches|bench|umbrellas?|heaters?|swings?|daybeds?|sectionals?|stools?|pillows?|cabanas?|shades?|lamps?|pits?|beds?|sets?|systems?|daybed)$/;

/**
 * Deterministic 120–155 char meta description built from whole sentences (clause boundary as a
 * last resort), ending in clean punctuation, never "..." / "…", hard cap 160.
 * Prefers body copy that names the product; otherwise leads with the product title so sibling
 * products that share body copy (e.g. Ocean Loveseat / Ocean Mini Loveseat) still differ.
 */
export function buildWholeSentenceMetaDescription(input: {
  baseTitle: string;
  body?: string | null;
  fallback: string;
  isThirdParty?: boolean;
  /** Body sentences that make a claim this product cannot carry (cushions on a shade, "handcrafted in Phoenix" on a curated brand). */
  rejectSentence?: (sentence: string) => boolean;
}): string {
  const min = SEO_DESCRIPTION_MIN;
  const max = SEO_DESCRIPTION_TARGET_MAX;
  const title = String(input.baseTitle ?? "").replace(/\s+/g, " ").trim() || "outdoor furniture";
  const pads = input.isThirdParty
    ? [
        "Available with nationwide delivery from CC Patio.",
        "Visit a CC Patio showroom or shop online.",
        "Shop online at CC Patio.",
      ]
    : [
        "Custom finishes and nationwide delivery from Phoenix, AZ.",
        "Made to order.",
        "Visit a CC Patio showroom or shop online.",
        "Shop online at CC Patio.",
      ];
  const lead = input.isThirdParty ? `Shop the ${title} at CC Patio.` : `Shop the ${title} by CC Patio.`;
  const reject = input.rejectSentence;
  const body = splitWholeSentences(input.body).filter((s) => !reject?.(s));
  const candidates: string[] = [];
  if (body.length > 0) {
    // 1) Body copy that already names the product. 2) Product-name lead + real body copy, unless
    //    the body itself opens with the product name (no "Shop the X. The X …" stutter).
    const bodyOnly = fitWholeSentences(body, max).text;
    const opensWithName = bodyOpensWithProductName(body[0], title);
    if (bodyOnly && (opensWithName || normForMatch(bodyOnly).includes(normForMatch(title)))) {
      candidates.push(bodyOnly);
    }
    if (!opensWithName) {
      const led = fitWholeSentences([lead, ...body], max, 1);
      if (led.used > 1) candidates.push(led.text);
    }
  }
  // 3) Archetype-accurate brand copy (aluminum frame / Sunbrella / hardscape wording), whole; if a
  //    long title pushes its material sentence out, the short lead + that material sentence.
  // 4) Lead only.
  const brand = splitWholeSentences(input.fallback);
  const brandFit = fitWholeSentences(brand, max);
  if (brandFit.used === brand.length) candidates.push(brandFit.text);
  if (brand.length > 1) {
    const ledBrand = fitWholeSentences([lead, ...brand.slice(1)], max);
    if (ledBrand.used > 1) candidates.push(ledBrand.text);
  }
  candidates.push(brandFit.text);
  candidates.push(lead.length <= max ? lead : "Shop CC Patio outdoor furniture.");

  let best = "";
  for (const raw of candidates) {
    const padded = padWholeSentences(raw, pads, min, max);
    if (padded.length >= min && padded.length <= max && SENTENCE_END_RE.test(padded)) return padded;
    if (padded.length > best.length && padded.length <= max) best = padded;
  }
  const finalText = (best || lead).slice(0, SEO_DESCRIPTION_HARD_MAX).trim();
  return SENTENCE_END_RE.test(finalText) ? finalText : `${finalText.replace(/[,;:\s–—-]+$/, "")}.`;
}

// ── Phase 0c: product image alt text + titles ───────────────────────────────

export const WOO_IMAGE_ALT_MAX = 125;
export const WOO_IMAGE_NAME_MAX = 120;

const MEDIA_FILE_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|heic|heif|tiff?|svg)\b/i;
const MEDIA_FILENAME_SUFFIX_RE = /-(?:img|image|scaled)(?:-\d+)?(?=$|[-\s.])/i;
const MEDIA_SPACED_SUFFIX_RE = /\b(?:img|image|scaled)\s*\d+\s*$/i;
const MEDIA_CAMERA_NAME_RE = /^(?:img|dsc|dscn|pxl|photo)[_\s-]?\d+/i;
const MEDIA_AUTO_PLACEHOLDER_RE = /\s[-–—|]\s*image\s*\d+\s*$/i;
const MEDIA_SKU_RE = /\bFIN-[A-Z0-9]/i;

/**
 * True only for real prose a person wrote: not a filename, not a raw `-img-4` / `-scaled`
 * title, not a `FIN-...` SKU, not WordPress's automatic "<Name> - Image 2" placeholder.
 */
export function isGenuineHumanMediaText(value: string | null | undefined): boolean {
  const text = decodeHtmlEntities(String(value ?? "")).replace(/\s+/g, " ").trim();
  if (text.length < 3 || !/[a-z]/i.test(text) || !/\s/.test(text)) return false;
  return !(
    MEDIA_FILE_EXT_RE.test(text) ||
    MEDIA_FILENAME_SUFFIX_RE.test(text) ||
    MEDIA_SPACED_SUFFIX_RE.test(text) ||
    MEDIA_CAMERA_NAME_RE.test(text) ||
    MEDIA_AUTO_PLACEHOLDER_RE.test(text) ||
    MEDIA_SKU_RE.test(text)
  );
}

/** Product name with SKU tokens, filename noise and entities removed. */
export function cleanMediaSubject(value: string | null | undefined): string {
  return decodeHtmlEntities(String(value ?? ""))
    .replace(/\bFIN-[A-Z0-9][A-Z0-9-]*\b/gi, " ")
    .replace(MEDIA_FILE_EXT_RE, " ")
    .replace(/-(?:img|image|scaled)(?:-\d+)?\b/gi, " ")
    .replace(/(?:\.{3}|…)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:|–—-]+|[\s,;:|–—-]+$/g, "")
    .trim();
}

/** Word-boundary trim with no ellipsis. */
export function trimAtWordBoundary(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const room = flat.slice(0, max + 1);
  const space = room.lastIndexOf(" ");
  return (space > 0 ? room.slice(0, space) : flat.slice(0, max)).replace(/[\s,;:|–—-]+$/, "");
}

function viewPhrase(viewLabel: string | null | undefined): string {
  return cleanMediaSubject(viewLabel).toLowerCase().replace(/\s+view$/, "");
}

/** Deterministic descriptive alt text (<= 125 chars) for one gallery slot. */
export function buildWooImageAltText(input: {
  productName: string;
  collectionLabel?: string | null;
  material?: string | null;
  viewLabel?: string | null;
  index: number;
}): string {
  let subject = cleanMediaSubject(input.productName);
  const collection = cleanMediaSubject(input.collectionLabel);
  if (collection && !isPlaceholderLabel(collection) && !subject.toLowerCase().includes(collection.toLowerCase())) {
    subject = `${collection} ${subject}`.trim();
  }
  if (!subject) subject = "Outdoor furniture";
  const view = viewPhrase(input.viewLabel);
  const slot = view ? `${view} view` : input.index > 0 ? `view ${input.index + 1}` : "";
  const material = cleanMediaSubject(input.material);
  const build = (withMaterial: boolean, subj: string) =>
    `${subj}${withMaterial && material ? ` in ${material}` : ""} from CC Patio${slot ? `, ${slot}` : ""}`;
  let alt = build(true, subject);
  if (alt.length > WOO_IMAGE_ALT_MAX) alt = build(false, subject);
  if (alt.length > WOO_IMAGE_ALT_MAX) {
    const tail = build(false, "").length;
    alt = build(false, trimAtWordBoundary(subject, Math.max(10, WOO_IMAGE_ALT_MAX - tail)));
  }
  return trimAtWordBoundary(alt, WOO_IMAGE_ALT_MAX);
}

/** Clean WordPress attachment title for one gallery slot (replaces raw filename titles). */
export function buildWooImageTitle(input: { productName: string; viewLabel?: string | null; index: number }): string {
  const subject = cleanMediaSubject(input.productName) || "CC Patio Outdoor Furniture";
  const view = viewPhrase(input.viewLabel);
  const label = view
    ? view.replace(/\b[a-z]/g, (c) => c.toUpperCase())
    : input.index > 0
      ? `View ${input.index + 1}`
      : "";
  return trimAtWordBoundary(label ? `${subject} - ${label}` : subject, WOO_IMAGE_NAME_MAX);
}

export type WooImageAltSource = "hub" | "wordpress" | "generated";

/** Priority: (1) Hub-approved custom alt, (2) genuine human WordPress alt, (3) generated. */
export function resolveWooImageAlt(input: {
  hubAlt?: string | null;
  wpAlt?: string | null;
  generated: string;
}): { alt: string; source: WooImageAltSource } {
  const hub = cleanMediaSubject(input.hubAlt);
  if (hub) return { alt: trimAtWordBoundary(hub, WOO_IMAGE_ALT_MAX), source: "hub" };
  if (isGenuineHumanMediaText(input.wpAlt)) {
    return { alt: trimAtWordBoundary(String(input.wpAlt).trim(), WOO_IMAGE_ALT_MAX), source: "wordpress" };
  }
  return { alt: input.generated, source: "generated" };
}

/** Keeps a human WordPress title; replaces filename-derived ones. */
export function resolveWooImageName(input: { wpName?: string | null; generated: string }): string {
  return isGenuineHumanMediaText(input.wpName) ? String(input.wpName).trim() : input.generated;
}

/** Curated third-party brands CC Patio resells: never "handcrafted in Phoenix", never "made to order". */
const CURATED_BRAND_RE = /\b(?:tenjam|scolaro|flexy|fim|kindle\s+living)\b/i;
const CURATED_SKU_RE = /^3P-|(?:^|-)(?:TJM|SCO|FIM|FLX|KDL)(?:-|$)/i;
/** Umbrellas, shade systems, cabanas, canopies: no cushions. */
const SHADE_RE = /\b(?:umbrellas?|flexy|shade|cabanas?|canopy|canopies|pergolas?)\b/i;
const SHADE_SKU_RE = /(?:^|-)(?:UMB|CAB|FLE|ESY)(?:-|$)/i;
/** Tables, fire pits, heaters, lamps, pillows: no "custom Sunbrella cushions" claim. */
const NO_CUSHION_RE = /\b(?:tables?|fire\s*pits?|heaters?|lamps?|lanterns?|pillows?)\b/i;
const NO_CUSHION_SKU_RE = /(?:^|-)(?:TAB|FIR|HEATER|LAMP)(?:-|$)/i;
const AMBIANCE_RE = /\b(?:heaters?|lamps?|lanterns?)\b/i;
const CUSHION_CLAIM_RE = /\b(?:sunbrella|custom|plush|outdoor)\s+(?:outdoor\s+)?cushions?\b/i;
const PHOENIX_MADE_CLAIM_RE = /\b(?:hand-?crafted|hand-?welded|hand-?built|made|built|welded|finished|manufactured)\b[^.!?]{0,60}\b(?:phoenix|arizona)\b|\bphoenix[- ](?:made|built)\b/i;

export type SeoCopyProfile = {
  isCuratedThirdParty: boolean;
  isShade: boolean;
  isNoCushion: boolean;
  isAmbianceAccessory: boolean;
};

/**
 * Which claims a product's generated copy may make. Curated brands (Tenjam/TJM, Scolaro,
 * FIM/Flexy, Kindle Living, `3P-` SKUs) are detected from the SKU, the name, or the body copy.
 */
export function classifySeoCopyProfile(input: {
  globalSku?: string | null;
  name?: string | null;
  body?: string | null;
  isThirdParty?: boolean;
}): SeoCopyProfile {
  const sku = String(input.globalSku ?? "").trim();
  const name = String(input.name ?? "");
  const body = String(input.body ?? "");
  const isShade = SHADE_RE.test(name) || SHADE_SKU_RE.test(sku);
  return {
    isCuratedThirdParty:
      Boolean(input.isThirdParty) || CURATED_SKU_RE.test(sku) || CURATED_BRAND_RE.test(name) || CURATED_BRAND_RE.test(body),
    isShade,
    isNoCushion: isShade || NO_CUSHION_RE.test(name) || NO_CUSHION_SKU_RE.test(sku),
    isAmbianceAccessory: AMBIANCE_RE.test(name) || /(?:^|-)(?:HEATER|LAMP)(?:-|$)/i.test(sku),
  };
}

export function generateCleanSeoMetadata(input: {
  cleanTitle: string;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  marketingDescription?: string | null;
  isThirdParty?: boolean;
  existingSlug?: string | null;
  globalSku?: string | null;
  surfaceProfile?: string | null;
  productArchetype?: string | null;
  /** Stored Hub/Woo meta description. Kept unless blank or legacy "..."-truncated. */
  existingSeoDescription?: string | null;
}): GeneratedSeo {
  const cleanedName = generateCleanFriendlyProductName(input.cleanTitle);
  const title = cleanedName.cleanTitle || "Luxury Outdoor Piece";
  const rawCollection = (input.collectionLabel ?? "").trim();
  const collection = isPlaceholderLabel(rawCollection) ? "" : rawCollection;

  let baseTitle =
    collection && !title.toLowerCase().includes(collection.toLowerCase())
      ? `${collection} ${title}`
      : title;
  baseTitle = deduplicateRepeatedPhrases(scrubPolicyCopy(baseTitle).cleaned);

  const suffix = " | CC Patio";
  const alreadyDescriptive =
    /\b(?:outdoor|patio|furniture|heater|umbrella|fire|pillow|cover|cushion|table|sofa|chair|lounger|ottoman|daybed|sectional)\b/i.test(
      baseTitle,
    );
  const categoryAddon = alreadyDescriptive ? "" : " Outdoor Furniture";

  let seoTitle: string;
  const candidateLong = deduplicateRepeatedPhrases(`${baseTitle}${categoryAddon}${suffix}`);
  const candidateShort = deduplicateRepeatedPhrases(`${baseTitle}${suffix}`);
  if (candidateLong.length <= 60) {
    seoTitle = candidateLong;
  } else if (candidateShort.length <= 60) {
    seoTitle = candidateShort;
  } else {
    seoTitle = `${baseTitle.slice(0, Math.max(10, 60 - suffix.length)).trim()}${suffix}`;
  }
  seoTitle = deduplicateRepeatedPhrases(scrubPolicyCopy(seoTitle).cleaned)
    .slice(0, 60)
    .trim();

  const arch = classifyProductMaterialArchetype({
    globalSku: input.globalSku,
    productName: title,
    drawingSection: input.drawingSection,
    surfaceProfile: input.surfaceProfile,
    productArchetype: input.productArchetype,
  });
  const scrubbedBody = deduplicateRepeatedPhrases(
    scrubPolicyCopy(stripHtmlToPlainText(input.marketingDescription ?? "")).cleaned,
  );
  const bodySafe =
    (arch.isNoCushionHardscape && NO_CUSHION_FORBIDDEN_RE.test(scrubbedBody)) ||
    (arch.isSoftGoods && SOFT_GOODS_FORBIDDEN_FRAME_RE.test(scrubbedBody))
      ? ""
      : scrubbedBody;
  const profile = classifySeoCopyProfile({
    globalSku: input.globalSku,
    name: `${baseTitle} ${input.cleanTitle ?? ""}`,
    body: scrubbedBody,
    isThirdParty: input.isThirdParty,
  });
  const curated = profile.isCuratedThirdParty;
  const fallbackDesc = curated
    ? profile.isShade
      ? `Shop the ${baseTitle} curated by CC Patio. Premium outdoor shade with a weather-resistant canopy for lasting sun protection.`
      : `Shop the ${baseTitle} curated by CC Patio. Commercial-grade outdoor design built for lasting patio comfort and style in Phoenix and nationwide.`
    : profile.isShade
      ? `Shop the ${baseTitle} by CC Patio. Weather-resistant outdoor shade with a durable frame, built for lasting sun protection.`
      : arch.isSoftGoods
        ? `Shop the ${baseTitle} tailored by CC Patio. Solution-dyed Sunbrella® or Ultraleather® outdoor performance upholstery with weather-resistant insert fill.`
        : profile.isAmbianceAccessory
          ? `Shop the ${baseTitle} by CC Patio. Outdoor-rated design built for lasting patio warmth, ambiance and style, with nationwide delivery.`
          : arch.isNoCushionHardscape || profile.isNoCushion
            ? `Shop the ${baseTitle} handcrafted in Phoenix by CC Patio. Marine-grade powder-coated aluminum design engineered for lasting outdoor style and durability.`
            : `Shop the ${baseTitle} handcrafted in Phoenix by CC Patio. Marine-grade powder-coated aluminum frame with custom Sunbrella cushions built to last.`;

  // Phase 0c: whole sentences / clauses only (120–155 chars), never a "..." cut-off. Human copy
  // that does not carry the legacy auto-truncation is preserved verbatim.
  const existingDesc = String(input.existingSeoDescription ?? "").trim();
  const seoDescription = !shouldRegenerateSeoDescription(existingDesc)
    ? existingDesc
    : buildWholeSentenceMetaDescription({
        baseTitle,
        body: bodySafe.length >= 115 ? bodySafe : "",
        fallback: fallbackDesc,
        isThirdParty: curated,
        rejectSentence: (s) =>
          ((profile.isNoCushion || profile.isShade) && CUSHION_CLAIM_RE.test(s)) ||
          (curated && PHOENIX_MADE_CLAIM_RE.test(s)),
      });

  const slug =
    input.existingSlug && !/-(?:sync|copy)(?:-\d+)?$/i.test(input.existingSlug)
      ? input.existingSlug.trim().toLowerCase()
      : slugifyClean(cleanedName.cleanTitle || title);

  return { slug, seoTitle, seoDescription };
}

// ── Staging -> Live Media URL Upgrade ─────────────────────────────────────────

export function isStagingMediaUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /ccpatiodev2\.primeview\.com/i.test(url);
}

export function upgradeStagingMediaUrlToLive(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!/ccpatiodev2\.primeview\.com\/wp-content\/uploads\//i.test(trimmed)) {
    return null;
  }
  return trimmed.replace(
    /^https?:\/\/ccpatiodev2\.primeview\.com/i,
    "https://www.ccpatio.com",
  );
}

/** Always rewrite staging media hosts to the live www.ccpatio.com canonical host. */
export function normalizeLiveMediaHost(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  return trimmed.replace(
    /^https?:\/\/ccpatiodev2\.primeview\.com/i,
    "https://www.ccpatio.com",
  );
}

/** Path-only key so www vs staging (or query bust) do not create false uniqueness. */
export function mediaUrlPathKey(url: string | null | undefined): string | null {
  const normalized = normalizeLiveMediaHost(url);
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    return decodeURIComponent(parsed.pathname).toLowerCase();
  } catch {
    return normalized.split("?")[0]?.toLowerCase() ?? null;
  }
}

/**
 * Normalize hosts, drop exact/path duplicates (first-seen wins), and optionally
 * exclude the hero so it never repeats inside a gallery array.
 */
export function dedupeGalleryImageUrls(
  urls: Array<string | null | undefined> | null | undefined,
  opts?: { excludeHeroUrl?: string | null },
): string[] {
  const excludeKey = mediaUrlPathKey(opts?.excludeHeroUrl ?? null);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls ?? []) {
    const normalized = normalizeLiveMediaHost(raw);
    if (!normalized) continue;
    const key = mediaUrlPathKey(normalized);
    if (!key) continue;
    if (excludeKey && key === excludeKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

/**
 * Canonical Hub media invariant for Woo Featured + secondary gallery:
 * 1) host-normalize hero (ccpatiodev2.primeview.com → www.ccpatio.com)
 * 2) demote previous hero into gallery when distinct
 * 3) path-dedupe gallery and strictly exclude the active hero
 */
export function applyHeroAndGalleryInvariant(input: {
  nextHeroUrl: string | null | undefined;
  previousHeroUrl?: string | null | undefined;
  galleryUrls?: Array<string | null | undefined> | null;
}): { heroImageUrl: string | null; galleryUrls: string[] } {
  const heroImageUrl = normalizeLiveMediaHost(input.nextHeroUrl);
  const previousHero = normalizeLiveMediaHost(input.previousHeroUrl);
  const merged: Array<string | null | undefined> = [
    ...(input.galleryUrls ?? []),
  ];
  if (previousHero) {
    const prevKey = mediaUrlPathKey(previousHero);
    const nextKey = mediaUrlPathKey(heroImageUrl);
    if (prevKey && prevKey !== nextKey) merged.unshift(previousHero);
  }
  return {
    heroImageUrl,
    galleryUrls: dedupeGalleryImageUrls(merged, {
      excludeHeroUrl: heroImageUrl,
    }),
  };
}

// ── Intelligent Pre-Fill Recommendation Engine ────────────────────────────────

export type IntelligentChoice =
  | "keep_hub"
  | "accept_woo"
  | "accept_live"
  | "brand_default";

export type IntelligentPreFillResult = {
  recommendedChoice: IntelligentChoice;
  recommendedValue: string | null;
  recommendedReason: string | null;
  cleanedForAluminumOnly: boolean;
  cleanedNotice: string | null;
  shouldGlowRecommend: boolean;
  needsFriendlyName: boolean;
};

export function evaluateIntelligentPreFill(input: {
  field: string;
  hubValue: string | number | null;
  wooValue: string | number | null;
  liveValue?: string | number | null;
  brandDefaultValue?: string | null;
  operatorLocked?: boolean;
  verifiedLiveMediaUrls?: ReadonlySet<string>;
}): IntelligentPreFillResult {
  const { field, operatorLocked } = input;
  const hubStr = input.hubValue == null ? "" : String(input.hubValue).trim();
  const wooStr = input.wooValue == null ? "" : String(input.wooValue).trim();
  const liveStr = input.liveValue == null ? "" : String(input.liveValue).trim();
  const brandStr = input.brandDefaultValue == null ? "" : String(input.brandDefaultValue).trim();

  // Admin-locked prices: never pre-fill or mutate from website
  if (field === "aluminum_msrp" || field === "sale_price") {
    return {
      recommendedChoice: "keep_hub",
      recommendedValue: hubStr || null,
      recommendedReason: "Hub holds the approved showroom price (Admin Only).",
      cleanedForAluminumOnly: false,
      cleanedNotice: null,
      shouldGlowRecommend: false,
      needsFriendlyName: false,
    };
  }

  // Operator-locked fields stay locked on Hub
  if (operatorLocked && hubStr) {
    return {
      recommendedChoice: "keep_hub",
      recommendedValue: hubStr,
      recommendedReason: "Locked in Hub — keeping your curated entry.",
      cleanedForAluminumOnly: false,
      cleanedNotice: null,
      shouldGlowRecommend: false,
      needsFriendlyName: false,
    };
  }

  // Website Categories & Options always protect Website assignments by default
  if (field === "category_attributes") {
    return {
      recommendedChoice: "accept_woo",
      recommendedValue: wooStr || hubStr || null,
      recommendedReason:
        "Recommended — Keeps this product on its existing Website categories and featured pages.",
      cleanedForAluminumOnly: false,
      cleanedNotice: null,
      shouldGlowRecommend: false,
      needsFriendlyName: false,
    };
  }

  // Main / Gallery photos: upgrade staging URLs or fill empty Hub
  if (field === "image_url" || field === "gallery_images") {
    const hubHasStaging = isStagingMediaUrl(hubStr);
    const hubEmpty = !hubStr || hubStr === "—";

    const upgradeGalleryOrSingle = (raw: string): { value: string; upgraded: boolean } => {
      const parts = raw
        .split(/\n+|\s*\|\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      let upgraded = false;
      const out = parts.map((u) => {
        const cand = upgradeStagingMediaUrlToLive(u);
        if (cand && (!input.verifiedLiveMediaUrls || input.verifiedLiveMediaUrls.has(cand))) {
          upgraded = true;
          return cand;
        }
        return u;
      });
      return { value: field === "gallery_images" ? out.join("\n") : (out[0] ?? ""), upgraded };
    };

    if (hubHasStaging) {
      const upgraded = upgradeGalleryOrSingle(hubStr);
      if (upgraded.upgraded) {
        return {
          recommendedChoice: "accept_live",
          recommendedValue: upgraded.value,
          recommendedReason: "Recommended — Upgraded to live ccpatio.com photo.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
    }

    if (hubEmpty) {
      if (liveStr) {
        const cleaned = upgradeGalleryOrSingle(liveStr);
        return {
          recommendedChoice: "accept_live",
          recommendedValue: cleaned.value,
          recommendedReason: "Recommended — Hub is blank; pre-filled from Live Website.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
      if (wooStr) {
        const cleaned = upgradeGalleryOrSingle(wooStr);
        return {
          recommendedChoice: cleaned.upgraded ? "accept_live" : "accept_woo",
          recommendedValue: cleaned.value,
          recommendedReason: cleaned.upgraded
            ? "Recommended — Hub is blank; upgraded to live ccpatio.com photo."
            : "Recommended — Hub is blank; pre-filled from Website.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
    }

    return {
      recommendedChoice: "keep_hub",
      recommendedValue: hubStr || null,
      recommendedReason: "Hub already has a curated photo.",
      cleanedForAluminumOnly: false,
      cleanedNotice: null,
      shouldGlowRecommend: false,
      needsFriendlyName: false,
    };
  }

  // Product Name: never propose a raw SKU, strip dimensions cleanly
  if (field === "storefront_display_title") {
    const hubIsWeak = !hubStr || looksLikeRawSku(hubStr) || isAllCapsInternalMemo(hubStr);
    const liveClean = liveStr ? generateCleanFriendlyProductName(liveStr) : null;
    const wooClean = wooStr ? generateCleanFriendlyProductName(wooStr) : null;
    const hubClean = hubStr ? generateCleanFriendlyProductName(hubStr) : null;

    if (hubIsWeak) {
      if (liveClean && !liveClean.needsFriendlyName) {
        return {
          recommendedChoice: "accept_live",
          recommendedValue: liveClean.cleanTitle,
          recommendedReason: looksLikeRawSku(hubStr)
            ? "Recommended — Replaced internal code with clean Live Website name."
            : "Recommended — Hub is blank; pre-filled from Live Website.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
      if (wooClean && !wooClean.needsFriendlyName) {
        return {
          recommendedChoice: "accept_woo",
          recommendedValue: wooClean.cleanTitle,
          recommendedReason: looksLikeRawSku(hubStr)
            ? "Recommended — Replaced internal code with clean Website name."
            : "Recommended — Hub is blank; pre-filled from Website.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
      if (hubClean && !hubClean.needsFriendlyName) {
        return {
          recommendedChoice: "brand_default",
          recommendedValue: hubClean.cleanTitle,
          recommendedReason: "Recommended — Cleaned size codes out of product name.",
          cleanedForAluminumOnly: false,
          cleanedNotice: null,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
      return {
        recommendedChoice: "keep_hub",
        recommendedValue: "",
        recommendedReason: "Needs Friendly Name — enter a customer-facing name inline.",
        cleanedForAluminumOnly: false,
        cleanedNotice: null,
        shouldGlowRecommend: false,
        needsFriendlyName: true,
      };
    }

    // Hub has a title, check if it still has dimensions in it
    if (hubClean && hubClean.hadDimensions && !hubClean.needsFriendlyName) {
      return {
        recommendedChoice: "brand_default",
        recommendedValue: hubClean.cleanTitle,
        recommendedReason:
          "Recommended — Removed size numbers from main title (selected size shows right underneath).",
        cleanedForAluminumOnly: false,
        cleanedNotice: null,
        shouldGlowRecommend: true,
        needsFriendlyName: false,
      };
    }

    return {
      recommendedChoice: "keep_hub",
      recommendedValue: hubStr,
      recommendedReason: "Hub already has a clean product name.",
      cleanedForAluminumOnly: false,
      cleanedNotice: null,
      shouldGlowRecommend: false,
      needsFriendlyName: false,
    };
  }

  // Copy / Materials & Care / Warranty / SEO / Subtitle / Slug fields
  const hubEmptyOrMemo = !hubStr || hubStr === "—" || isAllCapsInternalMemo(hubStr);

  if (hubEmptyOrMemo) {
    if (liveStr) {
      const scrubbed = scrubPolicyCopy(liveStr);
      const notice = calmScrubNotice(scrubbed.diffs);
      const alu = scrubbed.diffs.some((d) => d.rule === "aluminum_only");
      if (scrubbed.cleaned) {
        return {
          recommendedChoice: "accept_live",
          recommendedValue: scrubbed.cleaned,
          recommendedReason: !hubStr
            ? "Recommended — Hub is blank; pre-filled from Live Website."
            : "Recommended — Replaced internal memo with Live Website copy.",
          cleanedForAluminumOnly: alu,
          cleanedNotice: notice,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
    }
    if (wooStr) {
      const scrubbed = scrubPolicyCopy(wooStr);
      const notice = calmScrubNotice(scrubbed.diffs);
      const alu = scrubbed.diffs.some((d) => d.rule === "aluminum_only");
      if (scrubbed.cleaned) {
        return {
          recommendedChoice: "accept_woo",
          recommendedValue: scrubbed.cleaned,
          recommendedReason: !hubStr
            ? "Recommended — Hub is blank; pre-filled from Website."
            : "Recommended — Replaced internal memo with Website copy.",
          cleanedForAluminumOnly: alu,
          cleanedNotice: notice,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
    }
    if (brandStr) {
      const scrubbed = scrubPolicyCopy(brandStr);
      const notice = calmScrubNotice(scrubbed.diffs);
      const alu = scrubbed.diffs.some((d) => d.rule === "aluminum_only");
      if (scrubbed.cleaned) {
        return {
          recommendedChoice: "brand_default",
          recommendedValue: scrubbed.cleaned,
          recommendedReason: "Recommended — Hub is blank; pre-filled from CC Patio defaults.",
          cleanedForAluminumOnly: alu,
          cleanedNotice: notice,
          shouldGlowRecommend: true,
          needsFriendlyName: false,
        };
      }
    }
  }

  // Hub has copy — check if Hub copy itself needs silent Aluminum-Only cleanup
  if (hubStr) {
    const hubScrub = scrubPolicyCopy(hubStr);
    const alu = hubScrub.diffs.some((d) => d.rule === "aluminum_only");
    if (alu && hubScrub.cleaned !== hubStr) {
      return {
        recommendedChoice: "brand_default",
        recommendedValue: hubScrub.cleaned,
        recommendedReason: "Recommended — Cleaned Hub wording for Aluminum-Only.",
        cleanedForAluminumOnly: true,
        cleanedNotice: "Cleaned for Aluminum-Only",
        shouldGlowRecommend: true,
        needsFriendlyName: false,
      };
    }
  }

  return {
    recommendedChoice: "keep_hub",
    recommendedValue: hubStr || null,
    recommendedReason: "Hub already has curated content.",
    cleanedForAluminumOnly: false,
    cleanedNotice: null,
    shouldGlowRecommend: false,
    needsFriendlyName: false,
  };
}

// ── Plain-English Readiness Pills (Zero Technical Lock Jargon) ────────────────

export type PlainReadinessPill =
  | "Ready for Website"
  | "Needs Box Size"
  | "Needs Katana Link"
  | "Needs Admin Price"
  | "Needs Factory Cost"
  | "Needs Margin Review";

export function plainEnglishReadinessPills(input: {
  hasKatanaLink: boolean;
  hasBoxSize: boolean;
  hasAdminPrice: boolean;
  hasFactoryCost?: boolean;
  hasPositiveMargin?: boolean;
}): { ready: boolean; pills: PlainReadinessPill[] } {
  const pills: PlainReadinessPill[] = [];
  if (!input.hasBoxSize) pills.push("Needs Box Size");
  if (!input.hasKatanaLink) pills.push("Needs Katana Link");
  if (!input.hasAdminPrice) {
    pills.push("Needs Admin Price");
  } else if (input.hasFactoryCost === false) {
    pills.push("Needs Factory Cost");
  } else if (input.hasPositiveMargin === false) {
    pills.push("Needs Margin Review");
  }
  if (pills.length === 0) {
    return { ready: true, pills: ["Ready for Website"] };
  }
  return { ready: false, pills };
}
