/**
 * Universal commercial print-shop / showroom / catalog prepress registry.
 * Pure TypeScript geometry math — zero npm deps. PDF points = 72 pt/in.
 */

export const PDF_POINTS_PER_INCH = 72;

export type LengthUnit = "in" | "mm";

export type PrintCategory =
  | "business_card"
  | "showroom_signage"
  | "hang_tag"
  | "direct_mailer"
  | "flyer_brochure"
  | "catalog_book"
  | "large_format";

export type BindingType =
  | "none"
  | "saddle_stitch"
  | "perfect_bound"
  | "coil"
  | "wire_o"
  | "three_ring";

export type ImpositionMode = "single_pages" | "reader_spreads" | "signatures_4";

export type ColorMode = "4/0" | "4/4";

export type BleedSpec =
  | { kind: "none" }
  | { kind: "uniform"; inches: number }
  | { kind: "per_side"; top: number; right: number; bottom: number; left: number };

export type PrepressBoxes = {
  /** Trim size in PDF points */
  trimBox: { widthPt: number; heightPt: number };
  /** Media = trim + bleed */
  mediaBox: { widthPt: number; heightPt: number };
  bleedBox: { widthPt: number; heightPt: number; insetPt: BleedInsetsPt };
  safeInsetPt: { top: number; right: number; bottom: number; left: number };
  foldGuidesInches?: number[];
  spineThicknessInches?: number;
  punchKeepOutInches?: number;
  uspsClearZoneInches?: {
    addressBlock: { x: number; y: number; w: number; h: number };
    indicia: { x: number; y: number; w: number; h: number };
  };
};

export type BleedInsetsPt = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type PrintFormatPreset = {
  id: string;
  category: PrintCategory;
  label: string;
  widthIn: number;
  heightIn: number;
  binding?: BindingType;
  notes?: string;
};

function mmToIn(mm: number): number {
  return mm / 25.4;
}

function toInches(value: number, unit: LengthUnit): number {
  return unit === "mm" ? mmToIn(value) : value;
}

export function inchesToPt(inches: number): number {
  return inches * PDF_POINTS_PER_INCH;
}

export function resolveBleedInsets(bleed: BleedSpec): BleedInsetsPt {
  if (bleed.kind === "none") {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  if (bleed.kind === "uniform") {
    const pt = inchesToPt(bleed.inches);
    return { top: pt, right: pt, bottom: pt, left: pt };
  }
  return {
    top: inchesToPt(bleed.top),
    right: inchesToPt(bleed.right),
    bottom: inchesToPt(bleed.bottom),
    left: inchesToPt(bleed.left),
  };
}

/** Standard catalog of commercial formats (inches unless noted). */
export const STANDARD_PRINT_FORMATS: readonly PrintFormatPreset[] = [
  // Business & rep cards
  { id: "bc_us_standard", category: "business_card", label: "US Standard Card", widthIn: 3.5, heightIn: 2.0 },
  { id: "bc_square", category: "business_card", label: "Square Card", widthIn: 2.5, heightIn: 2.5 },
  { id: "bc_slim", category: "business_card", label: "Slim Card", widthIn: 3.5, heightIn: 1.75 },
  { id: "bc_euro", category: "business_card", label: "Euro Card", widthIn: mmToIn(85), heightIn: mmToIn(55) },
  { id: "bc_tent_flat", category: "business_card", label: "Folded Tent / Appointment (flat)", widthIn: 3.5, heightIn: 4.0, notes: "Folds to 3.5 x 2.0" },
  // Showroom signage / acrylic / hang-tags
  { id: "sg_rack_card", category: "showroom_signage", label: "Rack Card", widthIn: 4, heightIn: 9 },
  { id: "sg_half_sheet", category: "showroom_signage", label: "Half-Sheet", widthIn: 5.5, heightIn: 8.5 },
  { id: "sg_acrylic_4x6", category: "showroom_signage", label: "Acrylic 4x6", widthIn: 4, heightIn: 6 },
  { id: "sg_acrylic_5x7", category: "showroom_signage", label: "Acrylic 5x7", widthIn: 5, heightIn: 7 },
  { id: "sg_acrylic_letter", category: "showroom_signage", label: "Acrylic / Counter Letter", widthIn: 8.5, heightIn: 11 },
  { id: "sg_acrylic_11x14", category: "showroom_signage", label: "Acrylic 11x14", widthIn: 11, heightIn: 14 },
  { id: "ht_2x35", category: "hang_tag", label: "Hang-Tag 2x3.5", widthIn: 2, heightIn: 3.5 },
  { id: "ht_25x45", category: "hang_tag", label: "Hang-Tag 2.5x4.5", widthIn: 2.5, heightIn: 4.5 },
  { id: "ht_3x5", category: "hang_tag", label: "Hang-Tag 3x5", widthIn: 3, heightIn: 5 },
  // Direct mailers
  { id: "dm_4x6", category: "direct_mailer", label: "Postcard 4x6", widthIn: 4, heightIn: 6 },
  { id: "dm_5x7", category: "direct_mailer", label: "Postcard 5x7", widthIn: 5, heightIn: 7 },
  { id: "dm_6x9", category: "direct_mailer", label: "Postcard 6x9", widthIn: 6, heightIn: 9 },
  { id: "dm_6x11", category: "direct_mailer", label: "EDDM / Jumbo 6x11", widthIn: 6, heightIn: 11 },
  { id: "dm_85x55", category: "direct_mailer", label: "Self-Mailer 8.5x5.5", widthIn: 8.5, heightIn: 5.5 },
  // Flyers / tear sheets / brochures
  { id: "fl_letter", category: "flyer_brochure", label: "Letter Flyer / Tear Sheet", widthIn: 8.5, heightIn: 11 },
  { id: "fl_legal", category: "flyer_brochure", label: "Legal Flyer", widthIn: 8.5, heightIn: 14 },
  { id: "fl_tabloid", category: "flyer_brochure", label: "Tabloid", widthIn: 11, heightIn: 17 },
  { id: "br_bifold_letter", category: "flyer_brochure", label: "Bi-Fold Letter", widthIn: 11, heightIn: 8.5 },
  { id: "br_trifold_letter", category: "flyer_brochure", label: "Tri-Fold Letter", widthIn: 11, heightIn: 8.5 },
  { id: "br_zfold_letter", category: "flyer_brochure", label: "Z-Fold Letter", widthIn: 11, heightIn: 8.5 },
  { id: "br_gatefold_letter", category: "flyer_brochure", label: "Gate-Fold Letter", widthIn: 11, heightIn: 8.5 },
  // Catalogs / books
  { id: "bk_letter_portrait", category: "catalog_book", label: "Portrait Letter Catalog", widthIn: 8.5, heightIn: 11, binding: "saddle_stitch" },
  { id: "bk_letter_landscape", category: "catalog_book", label: "Landscape Coffee-Table", widthIn: 11, heightIn: 8.5, binding: "perfect_bound" },
  { id: "bk_square_85", category: "catalog_book", label: "Square Lookbook 8.5", widthIn: 8.5, heightIn: 8.5, binding: "perfect_bound" },
  { id: "bk_square_10", category: "catalog_book", label: "Square Lookbook 10", widthIn: 10, heightIn: 10, binding: "perfect_bound" },
  { id: "bk_square_12", category: "catalog_book", label: "Square Lookbook 12", widthIn: 12, heightIn: 12, binding: "perfect_bound" },
  { id: "bk_digest", category: "catalog_book", label: "Digest", widthIn: 5.5, heightIn: 8.5, binding: "saddle_stitch" },
  { id: "bk_trade_6x9", category: "catalog_book", label: "Trade Booklet 6x9", widthIn: 6, heightIn: 9, binding: "perfect_bound" },
  // Large format
  { id: "lf_18x24", category: "large_format", label: "Poster 18x24", widthIn: 18, heightIn: 24 },
  { id: "lf_24x36", category: "large_format", label: "Poster 24x36", widthIn: 24, heightIn: 36 },
  { id: "lf_36x48", category: "large_format", label: "Poster 36x48", widthIn: 36, heightIn: 48 },
  { id: "lf_rollup_33x81", category: "large_format", label: "Retractable Roll-Up Banner", widthIn: 33, heightIn: 81, notes: "Bottom roller-cassette bleed reserve" },
] as const;

export const STANDARD_BLEEDS = {
  none: { kind: "none" } as BleedSpec,
  eighth: { kind: "uniform", inches: 0.125 } as BleedSpec,
  quarter: { kind: "uniform", inches: 0.25 } as BleedSpec,
  mm3: { kind: "uniform", inches: mmToIn(3) } as BleedSpec,
  mm5: { kind: "uniform", inches: mmToIn(5) } as BleedSpec,
} as const;

/**
 * Tri-fold / letter-fold short-panel compensation on an 11" width:
 * outer panels 3.6875", fold-in panel 3.625" (industry standard).
 */
export function trifoldLetterPanelWidths(totalWidthIn = 11): number[] {
  const outer = 3.6875;
  const inner = totalWidthIn - outer * 2;
  // Expect ~3.625 on classic 11"
  return [outer, outer, Number(inner.toFixed(4))];
}

export function assertSaddleStitchPageCount(pageCount: number): {
  ok: boolean;
  code?: "SADDLE_STITCH_PAGE_MULTIPLE";
  nextValid?: number;
} {
  if (pageCount > 0 && pageCount % 4 === 0) return { ok: true };
  const next = Math.max(4, Math.ceil(pageCount / 4) * 4);
  return { ok: false, code: "SADDLE_STITCH_PAGE_MULTIPLE", nextValid: next };
}

/** Spine thickness for perfect binding: (pageCount/2) * caliper. */
export function perfectBoundSpineInches(
  pageCount: number,
  paperCaliperInches: number,
): number {
  if (pageCount < 2 || paperCaliperInches <= 0) return 0;
  return (pageCount / 2) * paperCaliperInches;
}

export type ComputePrepressInput = {
  width: number;
  height: number;
  unit?: LengthUnit;
  bleed?: BleedSpec;
  safeMarginInches?: number;
  foldGuidesInches?: number[];
  binding?: BindingType;
  pageCount?: number;
  paperCaliperInches?: number;
  punchKeepOutInches?: number;
  includeUspsClearZones?: boolean;
  /** Roll-up bottom cassette bleed reserve (inches) added to bottom bleed. */
  rollupCassetteBleedInches?: number;
};

export function computePrepressBoxes(input: ComputePrepressInput): PrepressBoxes {
  const unit = input.unit ?? "in";
  const widthIn = toInches(input.width, unit);
  const heightIn = toInches(input.height, unit);
  if (!(widthIn > 0) || !(heightIn > 0)) {
    throw new Error("Print dimensions must be positive");
  }
  // Round custom sizes to 0.01"
  const w = Math.round(widthIn * 100) / 100;
  const h = Math.round(heightIn * 100) / 100;

  let bleed = input.bleed ?? STANDARD_BLEEDS.eighth;
  if (input.rollupCassetteBleedInches && input.rollupCassetteBleedInches > 0) {
    const base =
      bleed.kind === "uniform"
        ? {
            top: bleed.inches,
            right: bleed.inches,
            bottom: bleed.inches,
            left: bleed.inches,
          }
        : bleed.kind === "per_side"
          ? { ...bleed }
          : { top: 0.125, right: 0.125, bottom: 0.125, left: 0.125 };
    bleed = {
      kind: "per_side",
      top: base.top,
      right: base.right,
      bottom: base.bottom + input.rollupCassetteBleedInches,
      left: base.left,
    };
  }

  const insets = resolveBleedInsets(bleed);
  const trimW = inchesToPt(w);
  const trimH = inchesToPt(h);
  const mediaW = trimW + insets.left + insets.right;
  const mediaH = trimH + insets.top + insets.bottom;
  const safe = Math.max(0.125, Math.min(0.5, input.safeMarginInches ?? 0.25));
  const safePt = inchesToPt(safe);

  let spineThicknessInches: number | undefined;
  if (input.binding === "perfect_bound" && input.pageCount && input.paperCaliperInches) {
    spineThicknessInches = perfectBoundSpineInches(
      input.pageCount,
      input.paperCaliperInches,
    );
  }

  let uspsClearZoneInches: PrepressBoxes["uspsClearZoneInches"];
  if (input.includeUspsClearZones) {
    // Back-panel clear zones (relative to trim, inches) — conservative EDDM-safe defaults
    uspsClearZoneInches = {
      addressBlock: { x: 0.5, y: 0.5, w: Math.min(4, w - 1), h: 2.25 },
      indicia: { x: Math.max(0.25, w - 2.0), y: Math.max(0.25, h - 1.25), w: 1.75, h: 1.0 },
    };
  }

  return {
    trimBox: { widthPt: trimW, heightPt: trimH },
    mediaBox: { widthPt: mediaW, heightPt: mediaH },
    bleedBox: { widthPt: mediaW, heightPt: mediaH, insetPt: insets },
    safeInsetPt: { top: safePt, right: safePt, bottom: safePt, left: safePt },
    foldGuidesInches: input.foldGuidesInches,
    spineThicknessInches,
    punchKeepOutInches: input.punchKeepOutInches,
    uspsClearZoneInches,
  };
}

export function customFormatPreset(input: {
  id: string;
  label: string;
  width: number;
  height: number;
  unit?: LengthUnit;
  category?: PrintCategory;
}): PrintFormatPreset {
  const unit = input.unit ?? "in";
  const widthIn = Math.round(toInches(input.width, unit) * 100) / 100;
  const heightIn = Math.round(toInches(input.height, unit) * 100) / 100;
  return {
    id: input.id,
    category: input.category ?? "showroom_signage",
    label: input.label,
    widthIn,
    heightIn,
  };
}

export type PaperStockId =
  | "14pt_c2s"
  | "16pt_c2s"
  | "100lb_cover"
  | "100lb_text"
  | "10mil_yupo_synthetic";

export type CoatingId = "none" | "matte" | "gloss" | "soft_touch" | "uv_spot";

export const DPI_TARGETS = {
  press: 300,
  wide_format: 150,
} as const;
