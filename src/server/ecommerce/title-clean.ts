/**
 * Raw product-title cleanup, dimension extraction, and config-pill formatting.
 * Pure string transforms — no DB, no I/O.
 */

export const RECORDING_NOTE_RE =
  /SELECTED VIA THE DROPDOWNS|slated for E-Commerce now/gi;

/** Strip operator recording-note phrases and collapse whitespace. */
export function scrubRecordingNotes(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(RECORDING_NOTE_RE, " ").replace(/\s{2,}/g, " ").trim();
}

const PRESERVED_ACRONYMS_FOR_CAPS_CHECK = new Set([
  "BBQ",
  "LED",
  "BTU",
  "USB",
  "SPF",
  "UV",
  "USA",
  "II",
  "III",
  "SH",
  "BH",
  "AH",
  "LS",
  "RS",
  "4R",
  "NR",
  "OD",
  "LP",
  "NG",
  "SKU",
  "FIN",
]);

/**
 * True when 2+ words of >=3 letters are ALL-CAPS factory text (excluding preserved
 * acronyms/codes like BBQ, LED, BTU, USB, SPF, UV, USA, II, III, SH, BH, AH, LS, RS, 4R, NR).
 * Catches mixed ALL-CAPS titles like `FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH`
 * or `KINDLE LIVING HEATER (Allison)` that contain lowercase `"x"`, `"w/"`, or parentheticals.
 */
export function hasAllCapsFactoryWords(raw: string | null | undefined): boolean {
  const cleaned = (raw ?? "")
    .replace(/\s*\[FIN-[^\]]*\]\s*/gi, " ")
    .trim();
  if (!cleaned) return false;
  const tokens = cleaned.split(/[^A-Za-z0-9]+/).filter(Boolean);
  let capsWordCount = 0;
  for (const tok of tokens) {
    if (tok.length < 3) continue;
    if (PRESERVED_ACRONYMS_FOR_CAPS_CHECK.has(tok.toUpperCase())) continue;
    if (/^[A-Z]{3,}$/.test(tok)) {
      capsWordCount += 1;
      if (capsWordCount >= 2) return true;
    }
  }
  return false;
}

/**
 * True when the title looks like an operator-cleaned custom name rather than
 * raw ALL-CAPS factory workbook text. Mixed-case with at least one lowercase
 * letter qualifies, unless it has 2+ ALL-CAPS factory words or is a raw dim token.
 */
export function isLikelyOperatorCustomTitle(productName: string): boolean {
  const s = productName.trim();
  if (!s || s.length < 2) return false;
  if (hasAllCapsFactoryWords(s)) return false;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 2) return false;
  const hasLower = /[a-z]/.test(letters);
  const isAllCaps = letters === letters.toUpperCase();
  if (hasLower && !isAllCaps) return true;
  // Already looks like a clean family title (title-cased, no raw dim noise)
  if (/^[A-Z][a-z]/.test(s) && !/\d{2,}"\s*[Xx×]\s*\d{2,}"/.test(s)) return true;
  return false;
}

// ── Internal regexes ──────────────────────────────────────────────

/** WxDxH or WxD or single-dim with inch marks. */
const DIM_WDH_RE =
  /\b(\d+(?:\.\d+)?)\s*"\s*[Xx×]\s*(\d+(?:\.\d+)?)\s*"\s*(?:[Xx×]\s*(\d+(?:\.\d+)?)\s*")?/;

/** Standalone single dimension like `72"` (not part of WxD). */
const DIM_SINGLE_RE = /\b(\d+(?:\.\d+)?)\s*"/;

/** `64" Diameter` or `Diameter 64"` */
const DIAMETER_RE =
  /(?:(\d+(?:\.\d+)?)\s*"\s*Diameter|Diameter\s*(\d+(?:\.\d+)?)\s*")/i;

/** Metric diameter token: d15cm → 15 cm. */
const METRIC_DIAM_RE = /\bd(\d+(?:\.\d+)?)cm\b/i;

/** `(right-side Facing)` / `(left-side Facing)` / `-RS` / `-LS` suffixes. */
const FACING_PAREN_RE = /\(\s*(right|left)[- ]?side\s+Facing\s*\)/gi;
const FACING_SUFFIX_RE = /\s*-\s*(RS|LS)\s*$/i;

/** Height-tier parenthetical: `(DINING HEIGHT)`, `(COUNTER HEIGHT)`, `(BAR HEIGHT)`. */
const HEIGHT_TIER_RE = /\(\s*(DINING|COUNTER|BAR|COFFEE|SIDE)\s+HEIGHT\s*\)/gi;

/** `W/NO ARMS` → Without Arms. */
const W_NO_ARMS_RE = /\bW\/NO\s+ARMS\b/gi;

/** `W/ARMS` → With Arms. */
const W_ARMS_RE = /\bW\/ARMS\b/gi;

/** `W/BASE` → With Base. */
const W_BASE_RE = /\bW\/BASE\b/gi;

/** `W/6" Risers` → With 6" Risers. */
const W_RISERS_RE = /\bW\/(\d+"\s*Risers?\b)/gi;

/** Legacy BH / SH / AH suffixes in dim text. */
const BH_SH_SUFFIX_RE = /\s+(?:BH|SH|AH)\s*$/i;

const LAYLO_RE = /\bLAYLO\b|\bLaylo\b/g;

// ── Helpers ───────────────────────────────────────────────────────

function cmToInLocal(cm: number): number {
  return Math.round((cm / 2.54) * 100) / 100;
}

function titleCaseSegment(seg: string): string {
  if (!seg) return seg;
  const m = /^([^A-Za-z]*)([A-Za-z])(.*)$/.exec(seg);
  if (!m) return seg;
  return `${m[1]}${m[2]!.toUpperCase()}${m[3]!.toLowerCase()}`;
}

function titleCase(word: string): string {
  if (!word) return word;
  return word.split("-").map(titleCaseSegment).join("-");
}

const PRESERVE_UPPER = new Set([
  "BH", "SH", "AH", "OD", "LED", "UV", "LP", "NG", "BBQ", "LS", "RS",
]);

function smartTitleCase(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const bare = w.replace(/[^A-Za-z0-9']/g, "");
      if (PRESERVE_UPPER.has(bare.toUpperCase())) return w.toUpperCase();
      if (/^\d/.test(w)) return w;
      return titleCase(w);
    })
    .join(" ");
}

function fixLaylo(s: string): string {
  return s.replace(LAYLO_RE, "Lay'd");
}

// ── Exports ───────────────────────────────────────────────────────

export type ParsedTitleConfig = {
  familyTitle: string;
  sizeLabel: string | null;
  facingLabel: string | null;
  heightTierLabel: string | null;
  diameterLabel: string | null;
};

/**
 * Parse dimensions, facing, height-tier, and diameter from a raw factory title.
 *
 * Examples:
 * - `BRAVADA OTTOMAN 22" X 42" X 16"` → familyTitle `Bravada Ottoman`, sizeLabel `22" × 42" × 16"`
 * - `BRAVADA ROUND DAYBED 84" DIAMETER` → familyTitle `Bravada Round Daybed`, diameterLabel `84"`
 * - `LAYLO LOUNGER W/6" Risers` → familyTitle `Lay'd Lounger With 6" Risers`
 * - `d15cm` → diameterLabel `Ø 5.9" (15cm)`
 */
export function parseConfigFromRawTitle(raw: string): ParsedTitleConfig {
  // Strike J: strip `[FIN-…]` / `[Fin-…]` memo brackets (any casing) before parsing so a
  // bracketed workbook title never leaks `[Fin-Brv-Cof-Tab-28x42]` into a family title / key.
  let work = raw.replace(/\[fin-[^\]]*\]/gi, " ").replace(/\s{2,}/g, " ").trim();

  // ── Facing ──
  let facingLabel: string | null = null;
  const facingParen = FACING_PAREN_RE.exec(work);
  if (facingParen) {
    const side = facingParen[1]!.toLowerCase();
    facingLabel = side === "right" ? "Right-Side" : "Left-Side";
    work = work.replace(FACING_PAREN_RE, " ");
  }
  const facingSuffix = FACING_SUFFIX_RE.exec(work);
  if (facingSuffix && !facingLabel) {
    const tag = facingSuffix[1]!.toUpperCase();
    facingLabel = tag === "RS" ? "Right-Side" : "Left-Side";
  }
  work = work.replace(FACING_SUFFIX_RE, "");

  // ── Height tier ──
  let heightTierLabel: string | null = null;
  const htMatch = HEIGHT_TIER_RE.exec(work);
  if (htMatch) {
    heightTierLabel = titleCase(htMatch[1]!) + " Height";
    work = work.replace(HEIGHT_TIER_RE, " ");
  }

  // ── Metric diameter (d15cm → Ø 5.9" (15cm)) ──
  let diameterLabel: string | null = null;
  const metricDiam = METRIC_DIAM_RE.exec(work);
  if (metricDiam) {
    const cm = Number(metricDiam[1]);
    const inches = cmToInLocal(cm);
    const dispIn = inches % 1 === 0 ? String(inches) : inches.toFixed(1);
    diameterLabel = `Ø ${dispIn}" (${cm}cm)`;
    work = work.replace(METRIC_DIAM_RE, " ");
  }

  // ── Imperial diameter (64" Diameter) ──
  if (!diameterLabel) {
    const impDiam = DIAMETER_RE.exec(work);
    if (impDiam) {
      const val = impDiam[1] ?? impDiam[2]!;
      diameterLabel = `${val}"`;
      work = work.replace(DIAMETER_RE, " ");
    }
  }

  // ── WxDxH dimensions ──
  let sizeLabel: string | null = null;
  const wdh = DIM_WDH_RE.exec(work);
  if (wdh) {
    const w = wdh[1]!;
    const d = wdh[2]!;
    const h = wdh[3];
    sizeLabel = h ? `${w}" × ${d}" × ${h}"` : `${w}" × ${d}"`;
    work = work.replace(DIM_WDH_RE, " ");
  }

  // Standalone single-dim (only when no WxD and no diameter already captured)
  if (!sizeLabel && !diameterLabel) {
    const single = DIM_SINGLE_RE.exec(work);
    if (single) {
      sizeLabel = `${single[1]!}"`;
      work = work.replace(DIM_SINGLE_RE, " ");
    }
  }

  // ── Clean up remaining dim noise from the title ──
  // Remove stray inch-mark dimensions left after primary extraction
  work = work.replace(/\b\d+(?:\.\d+)?"\s*/g, " ");
  // Strip BH/SH trailing suffixes
  work = work.replace(BH_SH_SUFFIX_RE, "");

  // ── Text transforms ──
  work = work.replace(W_NO_ARMS_RE, "Without Arms");
  work = work.replace(W_RISERS_RE, "With $1");
  work = work.replace(W_ARMS_RE, "With Arms");
  work = work.replace(W_BASE_RE, "With Base");
  work = work.replace(/\bW\/([A-Za-z0-9])/gi, "With $1");
  work = fixLaylo(work);
  work = work.replace(/\s{2,}/g, " ").trim();

  const familyTitle = smartTitleCase(work);

  return { familyTitle, sizeLabel, facingLabel, heightTierLabel, diameterLabel };
}

/** Extract just the clean family title from a raw factory product name. */
export function deriveCleanFamilyTitle(raw: string): string {
  return parseConfigFromRawTitle(raw).familyTitle;
}

const FIN_BRACKET_STRIP_RE = /\s*\[FIN-[^\]]*\]\s*/gi;

/**
 * Derive a clean Title Case customer-facing storefront title from raw factory or
 * bracketed titles (strips `[FIN-…]` / `[fin-…]` and recording notes).
 */
export function deriveStorefrontDisplayTitle(raw: string | null | undefined): string {
  const scrubbed = scrubRecordingNotes(
    (raw ?? "").replace(FIN_BRACKET_STRIP_RE, " ").replace(/\s{2,}/g, " ").trim(),
  );
  if (!scrubbed) return "";
  if (isLikelyOperatorCustomTitle(scrubbed)) {
    return scrubbed.replace(/\s*[xX]\s*(?=\d)/g, " × ");
  }

  const parsed = parseConfigFromRawTitle(scrubbed);
  let base = parsed.familyTitle;

  // Normalize throw pillow naming cleanly
  if (/\b(?:Square|Lumbar)\s+Pillow\b/i.test(base) && !/\bThrow\s+Pillow\b/i.test(base)) {
    base = base.replace(/\b(Square|Lumbar)\s+Pillow\b/i, "$1 Throw Pillow");
  }

  const parts: string[] = [base];
  if (parsed.heightTierLabel && !base.toLowerCase().includes(parsed.heightTierLabel.toLowerCase())) {
    parts.push(`(${parsed.heightTierLabel})`);
  }
  if (parsed.diameterLabel) {
    parts.push(`${parsed.diameterLabel} Diameter`);
  } else if (parsed.sizeLabel) {
    parts.push(parsed.sizeLabel);
  }
  if (parsed.facingLabel) {
    parts.push(`(${parsed.facingLabel})`);
  }

  return parts.filter(Boolean).join(" ").replace(/\s{2,}/g, " ").trim();
}

export type DimPillParts = {
  w?: number | string | null;
  d?: number | string | null;
  h?: number | string | null;
  diameter?: number | string | null;
  radius?: number | string | null;
  facing?: string | null;
};

/**
 * Format a dimension config-pill string for UI display.
 *
 * - `{w:22, d:42, h:16}` → `22" × 42" × 16"`
 * - `{diameter:64, radius:32}` → `Ø 64" · R 32"`
 * - `{w:72, facing:'Right-Side'}` → `72" · Right-Side (-RS)`
 */
export function formatDimPill(parts: DimPillParts): string {
  const segs: string[] = [];

  const w = num(parts.w);
  const d = num(parts.d);
  const h = num(parts.h);
  const diam = num(parts.diameter);
  const rad = num(parts.radius);

  if (diam != null) {
    segs.push(`Ø ${fmt(diam)}"`);
  }
  if (rad != null) {
    segs.push(`R ${fmt(rad)}"`);
  }
  if (w != null && d != null && h != null) {
    segs.push(`${fmt(w)}" × ${fmt(d)}" × ${fmt(h)}"`);
  } else if (w != null && d != null) {
    segs.push(`${fmt(w)}" × ${fmt(d)}"`);
  } else if (w != null) {
    segs.push(`${fmt(w)}"`);
  }

  const facing = (parts.facing ?? "").trim();
  if (facing) {
    const tag = /left/i.test(facing) ? "-LS" : /right/i.test(facing) ? "-RS" : "";
    segs.push(tag ? `${facing} (${tag})` : facing);
  }

  return segs.join(" · ");
}

// ── Cloned size-child title normalization ─────────────────────────

export type SkuDimensionTokens = {
  primaryIn: number | null;
  secondaryIn: number | null;
  isDiameter: boolean;
};

/**
 * Extract canonical dimension numbers embedded in a Hub FIN-* SKU.
 * Examples:
 * - `FIN-BRV-SOF-84X34` → `{ primaryIn: 84, secondaryIn: 34, isDiameter: false }`
 * - `FIN-BRV-SOF-96X34-LS` → `{ primaryIn: 96, secondaryIn: 34, isDiameter: false }`
 * - `FIN-BRV-DAY-84RD` → `{ primaryIn: 84, secondaryIn: null, isDiameter: true }`
 */
export function extractSkuDimensionTokens(
  globalSku: string | null | undefined,
): SkuDimensionTokens {
  const sku = (globalSku ?? "").trim().toUpperCase();
  if (!sku) return { primaryIn: null, secondaryIn: null, isDiameter: false };

  const wxd = sku.match(/-(\d{2,3}(?:\.\d+)?)X(\d{2,3}(?:\.\d+)?)(?:-|$)/);
  if (wxd) {
    return {
      primaryIn: Number(wxd[1]),
      secondaryIn: Number(wxd[2]),
      isDiameter: false,
    };
  }

  const diam = sku.match(/-(\d{2,3}(?:\.\d+)?)(?:RD|DIA|D)(?:-|$)/);
  if (diam) {
    return {
      primaryIn: Number(diam[1]),
      secondaryIn: null,
      isDiameter: true,
    };
  }

  const single = sku.match(/-(\d{2,3})(?:IN)?(?:-(?:LS|RS|ARMLESS|ARMS|4R|6R))?$/);
  if (single) {
    const n = Number(single[1]);
    if (n >= 14 && n <= 240) {
      return { primaryIn: n, secondaryIn: null, isDiameter: false };
    }
  }

  return { primaryIn: null, secondaryIn: null, isDiameter: false };
}

export type NormalizedSizeChildTitle = {
  /** Safe display title for SKU-level views (`All SKUs`, drawer preview). */
  displayTitle: string;
  /** Clean family title without size dimensions (`Website Families` grouping). */
  familyTitle: string;
  /** Primary inch size derived from SKU (or explicit width/diameter fallback). */
  skuPrimarySizeIn: number | null;
  /** True when the stored title baked in a sibling's dimension (e.g. `72"` on an `84X34` SKU). */
  titleHadMismatchedSize: boolean;
  /** The conflicting size token found in the stored title (e.g. `72"`). */
  mismatchedSizeToken: string | null;
  /** Idempotent corrected title suggested for 1-click persistence. */
  suggestedTitle: string;
};

/**
 * Safe, idempotent display-title normalizer for size-child SKUs.
 *
 * Fixes cloned sibling dimensions baked into stored titles (e.g. `FIN-BRV-SOF-84X34`
 * or `FIN-BRV-SOF-96X34` displaying `"Bravada Sofa 72\""`) so `All SKUs` shows the
 * true size (`"Bravada Sofa 84\""` / `"Bravada Sofa 96\""`) while `Website Families`
 * groups cleanly under `"Bravada Sofa"`.
 *
 * Never mutates risers (`6" Risers`), seat/back/arm heights (`16" SH`, `31" BH`),
 * or titles whose size already matches the SKU.
 */
export function normalizeSizeChildDisplayTitle(input: {
  globalSku: string;
  title?: string | null;
  productName?: string | null;
  widthIn?: number | string | null;
  depthIn?: number | string | null;
  diameterIn?: number | string | null;
}): NormalizedSizeChildTitle {
  const rawTitle =
    deriveStorefrontDisplayTitle(input.title || input.productName || "") ||
    (input.title ?? input.productName ?? "").trim();
  const skuDims = extractSkuDimensionTokens(input.globalSku);
  const fallbackWidth = num(input.diameterIn) ?? num(input.widthIn);
  const fallbackDepth = num(input.depthIn);
  const primaryIn = skuDims.primaryIn ?? fallbackWidth;
  const secondaryIn = skuDims.secondaryIn ?? fallbackDepth;

  const familyTitle = deriveCleanFamilyTitle(rawTitle) || rawTitle;

  if (!rawTitle || primaryIn == null || primaryIn < 14) {
    return {
      displayTitle: rawTitle,
      familyTitle,
      skuPrimarySizeIn: primaryIn,
      titleHadMismatchedSize: false,
      mismatchedSizeToken: null,
      suggestedTitle: rawTitle,
    };
  }

  const allowedNums = new Set<number>([primaryIn]);
  if (secondaryIn != null) allowedNums.add(secondaryIn);

  // 1) Check W" × D" (or WxD) dimension pair in title first.
  const pairRe = /\b(\d{2,3}(?:\.\d+)?)\s*"?\s*[Xx×]\s*(\d{2,3}(?:\.\d+)?)\s*"?/;
  const pairMatch = pairRe.exec(rawTitle);
  if (pairMatch) {
    const tW = Number(pairMatch[1]);
    const tD = Number(pairMatch[2]);
    const pairMatchesSku =
      (allowedNums.has(tW) && (secondaryIn == null || allowedNums.has(tD))) ||
      (tW === primaryIn && tD === secondaryIn);
    if (!pairMatchesSku && secondaryIn != null) {
      const replacement = `${fmt(primaryIn)}" × ${fmt(secondaryIn)}"`;
      const fixed = rawTitle
        .replace(pairRe, replacement)
        .replace(/\s{2,}/g, " ")
        .trim();
      return {
        displayTitle: fixed,
        familyTitle,
        skuPrimarySizeIn: primaryIn,
        titleHadMismatchedSize: true,
        mismatchedSizeToken: pairMatch[0],
        suggestedTitle: fixed,
      };
    }
    return {
      displayTitle: rawTitle,
      familyTitle,
      skuPrimarySizeIn: primaryIn,
      titleHadMismatchedSize: false,
      mismatchedSizeToken: null,
      suggestedTitle: rawTitle,
    };
  }

  // 2) Check standalone inch dimension like `72"` (ignoring risers / SH / BH / AH / small specs).
  const singleRe = /\b(\d{2,3}(?:\.\d+)?)\s*"(?!\s*(?:Riser|Risers|SH|BH|AH|Seat|Back|Arm)\b)/gi;
  let match: RegExpExecArray | null;
  let mismatch: { token: string; index: number; length: number } | null = null;
  while ((match = singleRe.exec(rawTitle)) !== null) {
    const val = Number(match[1]);
    if (!Number.isFinite(val) || val < 14) continue;
    if (!allowedNums.has(val)) {
      mismatch = { token: match[0], index: match.index, length: match[0].length };
      break;
    }
  }

  if (mismatch) {
    const replacement = `${fmt(primaryIn)}"`;
    const fixed = (
      rawTitle.slice(0, mismatch.index) +
      replacement +
      rawTitle.slice(mismatch.index + mismatch.length)
    )
      .replace(/\s{2,}/g, " ")
      .trim();
    return {
      displayTitle: fixed,
      familyTitle,
      skuPrimarySizeIn: primaryIn,
      titleHadMismatchedSize: true,
      mismatchedSizeToken: mismatch.token,
      suggestedTitle: fixed,
    };
  }

  return {
    displayTitle: rawTitle,
    familyTitle,
    skuPrimarySizeIn: primaryIn,
    titleHadMismatchedSize: false,
    mismatchedSizeToken: null,
    suggestedTitle: rawTitle,
  };
}

// ── private formatters ──

function num(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function fmt(n: number): string {
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}
