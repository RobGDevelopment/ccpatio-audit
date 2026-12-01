/**
 * Deterministic SketchUp filename → SKU minter.
 * Pure / injectable — no DB writes, no ledger-mode flips, no Katana/QBO/GHL I/O.
 *
 * Conventions:
 *   FIN-[COL]-[TYPE]-[DIMS][-SPEC].(dae|glb)
 *   ADDON-[COL_OR_ALL]-[CAT]-[NAME]-[DIMS][-SPEC].(dae|glb)
 *
 * Integrates with measurement-aware normalizer tokens and alias / previous_sku
 * resolution so duplicate Hub SKUs are never minted.
 */

import {
  buildUniformFinSku,
  parseProductMeasurements,
  type HubSkuRosterEntry,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";

export const SKETCHUP_CAD_EXTENSIONS = ["dae", "glb"] as const;
export type SketchUpCadExtension = (typeof SKETCHUP_CAD_EXTENSIONS)[number];

export type SketchUpAssetKind = "product" | "addon";

export type ParsedFilenameDims = {
  widthIn: number | null;
  depthIn: number | null;
  diameterIn: number | null;
  dimsToken: string | null;
  specTokens: string[];
};

export type ParsedSketchUpFilename = {
  ok: true;
  assetKind: SketchUpAssetKind;
  extension: SketchUpCadExtension;
  sourceFilename: string;
  /** Stem without extension — proposed canonical SKU. */
  canonicalSku: string;
  collectionCode: string;
  typeOrCatCode: string;
  nameToken: string | null;
  dims: ParsedFilenameDims;
};

export type SketchUpFilenameReject = {
  ok: false;
  sourceFilename: string;
  error: string;
  examples: string[];
};

export type SketchUpFilenameParseResult = ParsedSketchUpFilename | SketchUpFilenameReject;

export type BoundingBoxInches = {
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  diameterIn?: number | null;
};

export type DimMismatchFlag = {
  axis: "width" | "depth" | "diameter";
  filenameIn: number;
  measuredIn: number;
  deltaIn: number;
};

export type DimCrossCheckResult = {
  ok: boolean;
  needsReview: boolean;
  mismatches: DimMismatchFlag[];
  summary: string | null;
};

export type ExistingCadRevisionRef = {
  canonicalSku: string;
  revision: number;
  fileSha256: string;
};

export type MintDecision =
  | {
      action: "reject_malformed";
      parse: SketchUpFilenameReject;
    }
  | {
      action: "reject_sha_duplicate";
      parse: ParsedSketchUpFilename;
      existing: ExistingCadRevisionRef;
      message: string;
    }
  | {
      action: "mint_new";
      parse: ParsedSketchUpFilename;
      canonicalSku: string;
      revision: number;
      aliasCandidates: string[];
      dimCheck: DimCrossCheckResult;
    }
  | {
      action: "revise_existing";
      parse: ParsedSketchUpFilename;
      canonicalSku: string;
      revision: number;
      priorRevision: number;
      aliasCandidates: string[];
      dimCheck: DimCrossCheckResult;
      /** Prior Hub SKUs / aliases that should remain searchable. */
      previousSkus: string[];
    };

export const VALID_FILENAME_EXAMPLES = [
  "FIN-BRV-ARM-SOF-72X34.dae",
  "FIN-OCN-TAB-30X12-BAR.glb",
  "FIN-WFT-DIN-TAB-72X28.dae",
  "ADDON-BRV-PIL-SQB-17X17.glb",
  "ADDON-ALL-COV-PRO-72X34.dae",
  "ADDON-ESY-ACC-IRONWOOD-12X12.glb",
] as const;

const EXT_RE = /\.(dae|glb)$/i;
const DIM_TOKEN_RE = /^(\d+(?:\.\d+)?)(?:X(\d+(?:\.\d+)?))?$/i;
const SPEC_RE = /^(LS|RS|BAR|CNT|DIN|HEATER|LAMP|FREELO|MOON|LAYLO|SHAYZ|WOOSAH|4RISER|NORISER)$/i;
const FIN_SEGMENT_RE = /^[A-Z0-9]+$/i;
const ADDON_SEGMENT_RE = /^[A-Z0-9]+$/i;
const DIM_TOLERANCE_IN = 0.6;

function basenameOnly(filename: string): string {
  const cleaned = filename.replace(/\\/g, "/").trim();
  const slash = cleaned.lastIndexOf("/");
  return slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
}

function reject(filename: string, error: string): SketchUpFilenameReject {
  return {
    ok: false,
    sourceFilename: filename,
    error,
    examples: [...VALID_FILENAME_EXAMPLES],
  };
}

function parseDimsToken(token: string): ParsedFilenameDims | null {
  const m = DIM_TOKEN_RE.exec(token.trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] != null ? Number(m[2]) : null;
  if (!Number.isFinite(a) || a <= 0) return null;
  if (b != null && (!Number.isFinite(b) || b <= 0)) return null;
  if (b == null) {
    return {
      widthIn: a,
      depthIn: a,
      diameterIn: a,
      dimsToken: String(Math.round(a)),
      specTokens: [],
    };
  }
  return {
    widthIn: a,
    depthIn: b,
    diameterIn: null,
    dimsToken: `${Math.round(a)}X${Math.round(b)}`,
    specTokens: [],
  };
}

/**
 * Parse and validate a SketchUp CAD filename against FIN-* / ADDON-* rules.
 */
export function parseSketchUpFilename(rawFilename: string): SketchUpFilenameParseResult {
  const sourceFilename = basenameOnly(rawFilename);
  if (!sourceFilename) {
    return reject(
      rawFilename,
      "Filename is empty. Export from SketchUp using FIN-… or ADDON-… then .dae or .glb.",
    );
  }

  const extMatch = EXT_RE.exec(sourceFilename);
  if (!extMatch) {
    return reject(
      sourceFilename,
      `Unsupported extension. Use .dae or .glb only (got "${sourceFilename}"). Example: FIN-BRV-ARM-SOF-72X34.dae`,
    );
  }
  const extension = extMatch[1]!.toLowerCase() as SketchUpCadExtension;
  const stem = sourceFilename.slice(0, -extMatch[0].length).trim().toUpperCase();

  if (stem.includes(" ")) {
    return reject(
      sourceFilename,
      `Spaces are not allowed in SketchUp filenames. Rename "${sourceFilename}" to use hyphens, e.g. FIN-BRV-ARM-SOF-72X34.dae`,
    );
  }

  if (stem.startsWith("FIN-")) {
    const parts = stem.split("-").filter(Boolean);
    // FIN COL TYPE… DIMS [SPEC…]  — TYPE may be multi-token (ARM-SOF, DIN-TAB)
    if (parts.length < 4) {
      return reject(
        sourceFilename,
        `Finished-good filenames need FIN-[COLLECTION]-[TYPE]-[DIMS]. Got "${stem}". Example: FIN-BRV-ARM-SOF-72X34.dae`,
      );
    }
    const collectionCode = parts[1]!;
    if (!FIN_SEGMENT_RE.test(collectionCode) || collectionCode.length < 2) {
      return reject(
        sourceFilename,
        `Invalid collection code "${collectionCode}". Use a 2–3 letter Hub code (BRV, OCN, WFT…). Example: FIN-BRV-ARM-SOF-72X34.dae`,
      );
    }

    // Find dims token: last numeric XxY (or bare diameter) before optional specs
    let dimsIdx = -1;
    for (let i = parts.length - 1; i >= 2; i--) {
      if (DIM_TOKEN_RE.test(parts[i]!) && !SPEC_RE.test(parts[i]!)) {
        dimsIdx = i;
        break;
      }
      if (SPEC_RE.test(parts[i]!)) continue;
      // non-spec non-dim trailing token → still search earlier
    }
    if (dimsIdx < 0) {
      return reject(
        sourceFilename,
        `Missing dimensions token (e.g. 72X34). Got "${stem}". Example: FIN-OCN-TAB-30X12.glb`,
      );
    }
    if (dimsIdx < 3) {
      return reject(
        sourceFilename,
        `Finished-good TYPE is missing before dimensions. Got "${stem}". Example: FIN-BRV-ARM-SOF-72X34.dae`,
      );
    }

    const typeParts = parts.slice(2, dimsIdx);
    const typeOrCatCode = typeParts.join("-");
    if (!typeOrCatCode || typeParts.some((p) => !FIN_SEGMENT_RE.test(p))) {
      return reject(
        sourceFilename,
        `Invalid product TYPE tokens in "${stem}". Example: FIN-BRV-ARM-SOF-72X34.dae`,
      );
    }

    const dimsParsed = parseDimsToken(parts[dimsIdx]!);
    if (!dimsParsed) {
      return reject(
        sourceFilename,
        `Could not read dimensions "${parts[dimsIdx]}". Use 72X34 or a diameter like 84. Example: FIN-BRV-ARM-SOF-72X34.dae`,
      );
    }

    const specTokens = parts.slice(dimsIdx + 1);
    for (const spec of specTokens) {
      if (!SPEC_RE.test(spec) && !FIN_SEGMENT_RE.test(spec)) {
        return reject(
          sourceFilename,
          `Unrecognized SPEC "${spec}". Allowed facing/height/item tokens include LS, RS, BAR, CNT, DIN, HEATER. Example: FIN-OCN-TAB-30X12-BAR.glb`,
        );
      }
    }
    dimsParsed.specTokens = specTokens;

    return {
      ok: true,
      assetKind: "product",
      extension,
      sourceFilename,
      canonicalSku: stem,
      collectionCode,
      typeOrCatCode,
      nameToken: null,
      dims: dimsParsed,
    };
  }

  if (stem.startsWith("ADDON-")) {
    // ADDON-[COL_OR_ALL]-[CAT]-[NAME]-[DIMS][-SPEC]
    const parts = stem.split("-").filter(Boolean);
    if (parts.length < 5) {
      return reject(
        sourceFilename,
        `Add-on filenames need ADDON-[COLLECTION|ALL]-[CATEGORY]-[NAME]-[DIMS]. Got "${stem}". Example: ADDON-BRV-PIL-SQB-17X17.glb`,
      );
    }
    const collectionCode = parts[1]!;
    if (
      collectionCode !== "ALL" &&
      (!ADDON_SEGMENT_RE.test(collectionCode) || collectionCode.length < 2)
    ) {
      return reject(
        sourceFilename,
        `Invalid add-on collection "${collectionCode}". Use a Hub code (BRV, ESY…) or ALL. Example: ADDON-ALL-COV-PRO-72X34.dae`,
      );
    }

    let dimsIdx = -1;
    for (let i = parts.length - 1; i >= 4; i--) {
      if (DIM_TOKEN_RE.test(parts[i]!) && !SPEC_RE.test(parts[i]!)) {
        dimsIdx = i;
        break;
      }
    }
    if (dimsIdx < 0) {
      return reject(
        sourceFilename,
        `Missing add-on dimensions (e.g. 17X17). Got "${stem}". Example: ADDON-BRV-PIL-SQB-17X17.glb`,
      );
    }

    const catCode = parts[2]!;
    const nameParts = parts.slice(3, dimsIdx);
    if (!ADDON_SEGMENT_RE.test(catCode) || nameParts.length === 0) {
      return reject(
        sourceFilename,
        `Add-on CATEGORY and NAME are required before dimensions. Got "${stem}". Example: ADDON-ESY-ACC-IRONWOOD-12X12.glb`,
      );
    }
    if (nameParts.some((p) => !ADDON_SEGMENT_RE.test(p))) {
      return reject(
        sourceFilename,
        `Invalid add-on NAME tokens in "${stem}". Use letters/numbers only. Example: ADDON-BRV-PIL-SQB-17X17.glb`,
      );
    }

    const dimsParsed = parseDimsToken(parts[dimsIdx]!);
    if (!dimsParsed) {
      return reject(
        sourceFilename,
        `Could not read add-on dimensions "${parts[dimsIdx]}". Example: ADDON-BRV-PIL-SQB-17X17.glb`,
      );
    }
    const specTokens = parts.slice(dimsIdx + 1);
    dimsParsed.specTokens = specTokens;

    return {
      ok: true,
      assetKind: "addon",
      extension,
      sourceFilename,
      canonicalSku: stem,
      collectionCode,
      typeOrCatCode: catCode,
      nameToken: nameParts.join("-"),
      dims: dimsParsed,
    };
  }

  return reject(
    sourceFilename,
    `Filename must start with FIN- (finished good) or ADDON- (storefront add-on). Got "${stem}". Examples: FIN-BRV-ARM-SOF-72X34.dae or ADDON-BRV-PIL-SQB-17X17.glb`,
  );
}

/**
 * Cross-check measured .dae/.glb bounding box against filename dimensions.
 * Mismatches are flagged for review — they do not block staging.
 */
export function crossCheckFilenameDimsAgainstBoundingBox(
  dims: ParsedFilenameDims,
  box: BoundingBoxInches | null | undefined,
  toleranceIn: number = DIM_TOLERANCE_IN,
): DimCrossCheckResult {
  if (!box) {
    return {
      ok: true,
      needsReview: false,
      mismatches: [],
      summary: null,
    };
  }

  const mismatches: DimMismatchFlag[] = [];
  const push = (
    axis: DimMismatchFlag["axis"],
    filenameIn: number | null,
    measuredIn: number | null | undefined,
  ) => {
    if (filenameIn == null || measuredIn == null || !Number.isFinite(measuredIn)) return;
    const delta = Math.abs(filenameIn - measuredIn);
    if (delta > toleranceIn) {
      mismatches.push({
        axis,
        filenameIn,
        measuredIn: Math.round(measuredIn * 100) / 100,
        deltaIn: Math.round(delta * 100) / 100,
      });
    }
  };

  if (dims.diameterIn != null && box.diameterIn != null) {
    push("diameter", dims.diameterIn, box.diameterIn);
  } else {
    push("width", dims.widthIn, box.widthIn);
    push("depth", dims.depthIn, box.depthIn);
  }

  if (mismatches.length === 0) {
    return { ok: true, needsReview: false, mismatches: [], summary: null };
  }

  const detail = mismatches
    .map(
      (m) =>
        `${m.axis}: filename ${m.filenameIn}" vs model ${m.measuredIn}" (Δ ${m.deltaIn}")`,
    )
    .join("; ");
  return {
    ok: false,
    needsReview: true,
    mismatches,
    summary: `Dimension mismatch flagged for review — ${detail}`,
  };
}

function normalizeSha(sha: string | null | undefined): string {
  return String(sha ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sha256:/i, "");
}

/**
 * Suggest next revision number for a canonical SKU (1-based).
 */
export function nextRevisionNumber(existingRevisions: number[]): number {
  if (existingRevisions.length === 0) return 1;
  return Math.max(...existingRevisions.map((n) => (Number.isFinite(n) ? n : 0))) + 1;
}

/**
 * Format revision label used in UI / audit summaries.
 */
export function formatRevisionLabel(revision: number): string {
  return `v${Math.max(1, Math.floor(revision))}`;
}

/**
 * Resolve alias / previous_sku candidates against Hub roster for a minted FIN/ADDON.
 * Never proposes a second Hub product when an alias already maps to a canonical.
 */
export function resolveFilenameAgainstHubRoster(
  canonicalSku: string,
  roster: HubSkuRosterEntry[] = [],
): {
  hubCanonical: string | null;
  aliasCandidates: string[];
  previousSkus: string[];
  action: "mint" | "reuse" | "alias";
} {
  const upper = canonicalSku.trim().toUpperCase();
  const aliasCandidates: string[] = [];
  const previousSkus: string[] = [];

  for (const row of roster) {
    const hub = row.globalSku.trim().toUpperCase();
    const aliases = (row.aliases ?? []).map((a) => a.trim().toUpperCase());
    if (hub === upper) {
      return {
        hubCanonical: hub,
        aliasCandidates: [],
        previousSkus: aliases.filter((a) => a !== hub),
        action: "reuse",
      };
    }
    if (aliases.includes(upper) || (row.wooSku ?? "").trim().toUpperCase() === upper) {
      previousSkus.push(hub);
      aliasCandidates.push(upper);
      return {
        hubCanonical: hub,
        aliasCandidates,
        previousSkus: [...new Set([hub, ...aliases].filter((s) => s !== upper))],
        action: "alias",
      };
    }
  }

  // Soft measurement-aware check: rebuild FIN from dims and compare stem family.
  if (upper.startsWith("FIN-")) {
    const dimsMatch = upper.match(/-(\d+X\d+|\d+)(?:-|$)/i);
    const dimsToken = dimsMatch?.[1] ?? null;
    let widthIn: number | null = null;
    let depthIn: number | null = null;
    if (dimsToken?.includes("X")) {
      const [w, d] = dimsToken.split("X").map(Number);
      widthIn = w ?? null;
      depthIn = d ?? null;
    } else if (dimsToken) {
      widthIn = Number(dimsToken);
      depthIn = widthIn;
    }
    const parsed = parseProductMeasurements({
      externalSku: upper,
      title: upper,
      lengthIn: widthIn,
      depthIn,
      explicitCollectionCode: upper.split("-")[1] ?? null,
      explicitTypeCode: upper
        .replace(/^FIN-[A-Z0-9]+-/i, "")
        .replace(/-(\d+X\d+|\d+)(?:-.*)?$/i, "") || null,
    });
    const rebuilt = buildUniformFinSku(parsed);
    if (rebuilt !== upper) {
      aliasCandidates.push(rebuilt);
    }
  }

  return {
    hubCanonical: null,
    aliasCandidates: [...new Set(aliasCandidates)],
    previousSkus,
    action: "mint",
  };
}

/**
 * Full mint decision: validate filename, SHA-256 duplicate guard, revision bump,
 * Hub alias resolution, and optional bounding-box cross-check.
 */
export function decideSketchUpCadMint(input: {
  filename: string;
  fileSha256: string;
  existing: ExistingCadRevisionRef[];
  roster?: HubSkuRosterEntry[];
  boundingBox?: BoundingBoxInches | null;
}): MintDecision {
  const parse = parseSketchUpFilename(input.filename);
  if (!parse.ok) {
    return { action: "reject_malformed", parse };
  }

  const sha = normalizeSha(input.fileSha256);
  if (!sha || sha.length < 16) {
    return {
      action: "reject_malformed",
      parse: reject(
        parse.sourceFilename,
        "SHA-256 hash is required before staging a CAD upload (duplicate guard).",
      ),
    };
  }

  const hub = resolveFilenameAgainstHubRoster(parse.canonicalSku, input.roster ?? []);
  const canonicalSku = hub.hubCanonical ?? parse.canonicalSku;
  const dimCheck = crossCheckFilenameDimsAgainstBoundingBox(
    parse.dims,
    input.boundingBox,
  );

  // Per-SKU source_sha256 scope: identical bytes may be reused across different
  // SKUs (shared geometry), but same-SKU re-uploads are blocked cleanly.
  const shaHit = input.existing.find(
    (row) =>
      row.canonicalSku.toUpperCase() === canonicalSku.toUpperCase() &&
      normalizeSha(row.fileSha256) === sha,
  );
  if (shaHit) {
    return {
      action: "reject_sha_duplicate",
      parse,
      existing: shaHit,
      message: `Identical file already staged as ${shaHit.canonicalSku} ${formatRevisionLabel(shaHit.revision)} (SHA-256 match for this SKU). Re-uploads of the exact same bytes on the same SKU are blocked — export a changed model to create ${formatRevisionLabel(shaHit.revision + 1)}. Shared geometry on a different SKU is allowed.`,
    };
  }

  const sameSkuRevs = input.existing
    .filter((r) => r.canonicalSku.toUpperCase() === canonicalSku.toUpperCase())
    .map((r) => r.revision);
  const revision = nextRevisionNumber(sameSkuRevs);

  if (sameSkuRevs.length === 0) {
    return {
      action: "mint_new",
      parse,
      canonicalSku,
      revision,
      aliasCandidates: hub.aliasCandidates,
      dimCheck,
    };
  }

  return {
    action: "revise_existing",
    parse,
    canonicalSku,
    revision,
    priorRevision: Math.max(...sameSkuRevs),
    aliasCandidates: hub.aliasCandidates,
    dimCheck,
    previousSkus: hub.previousSkus,
  };
}

/** Dropdown catalogs for the Filename Helper / Builder (zero learning curve). */
export const FILENAME_HELPER_COLLECTIONS = [
  { code: "BRV", label: "Bravada" },
  { code: "OCN", label: "Ocean" },
  { code: "WFT", label: "Waterfall" },
  { code: "ESY", label: "Flexy / Easy" },
  { code: "BRK", label: "Brooklyn" },
  { code: "MLN", label: "Milan / Marina" },
  { code: "TJM", label: "Tenjam" },
  { code: "FLY", label: "Fly" },
  { code: "ALL", label: "All collections (add-ons)" },
] as const;

export const FILENAME_HELPER_PRODUCT_TYPES = [
  { code: "ARM-SOF", label: "Armless Sofa" },
  { code: "LOV-SOF", label: "Loveseat" },
  { code: "COR-SOF", label: "Corner Sofa" },
  { code: "TAB", label: "Table" },
  { code: "DIN-TAB", label: "Dining Table" },
  { code: "COF-TAB", label: "Coffee Table" },
  { code: "SID-TAB", label: "Side Table" },
  { code: "CHA", label: "Chair" },
  { code: "DIN-CHA", label: "Dining Chair" },
  { code: "OTT", label: "Ottoman" },
  { code: "CHS", label: "Chaise" },
  { code: "SWG", label: "Swing" },
  { code: "BST", label: "Barstool" },
] as const;

export const FILENAME_HELPER_ADDON_CATS = [
  { code: "N/A", label: "N/A — no add-on category" },
  { code: "PIL", label: "Pillow" },
  { code: "COV", label: "Cover" },
  { code: "ACC", label: "Accent" },
  { code: "BAS", label: "Base" },
  { code: "TBL", label: "Table upgrade" },
] as const;

/** Orientation / height-tier specs — N/A is explicit (not blank). */
export const FILENAME_HELPER_SPECS = [
  { code: "N/A", label: "N/A — no orientation / height tier" },
  { code: "LS", label: "Left-side facing" },
  { code: "RS", label: "Right-side facing" },
  { code: "BAR", label: "Bar height" },
  { code: "CNT", label: "Counter height" },
  { code: "DIN", label: "Dining height" },
] as const;

/** Seat Height (SH) dropdown for Filename Helper build specs. */
export const FILENAME_HELPER_SEAT_HEIGHTS = [
  { code: "N/A", label: "N/A — no seat height" },
  { code: "16", label: '16" SH' },
  { code: "17", label: '17" SH' },
  { code: "18", label: '18" SH' },
  { code: "24", label: '24" SH (Counter)' },
  { code: "30", label: '30" SH (Bar)' },
] as const;

/** Back Height (BH) dropdown for Filename Helper build specs. */
export const FILENAME_HELPER_BACK_HEIGHTS = [
  { code: "N/A", label: "N/A — no back height" },
  { code: "12", label: '12" BH' },
  { code: "24", label: '24" BH' },
  { code: "27", label: '27" BH' },
  { code: "31", label: '31" BH' },
  { code: "34", label: '34" BH' },
] as const;

function normalizeHelperToken(raw: string | null | undefined): string {
  const t = (raw ?? "").trim().toUpperCase();
  if (!t || t === "N/A" || t === "NA" || t === "(NONE)") return "";
  return t;
}

export function buildHelperFilename(input: {
  assetKind: SketchUpAssetKind;
  collectionCode: string;
  typeOrCatCode: string;
  nameToken?: string | null;
  widthIn: number;
  depthIn: number;
  spec?: string | null;
  extension: SketchUpCadExtension;
}): string {
  const col = input.collectionCode.trim().toUpperCase();
  const type = normalizeHelperToken(input.typeOrCatCode);
  const dims = `${Math.round(input.widthIn)}X${Math.round(input.depthIn)}`;
  const spec = normalizeHelperToken(input.spec);
  const ext = input.extension.toLowerCase();
  if (input.assetKind === "product") {
    const stem = ["FIN", col, type, dims, spec].filter(Boolean).join("-");
    return `${stem}.${ext}`;
  }
  const name = (input.nameToken ?? "OPT").trim().toUpperCase() || "OPT";
  const stem = ["ADDON", col, type || "OPT", name, dims, spec].filter(Boolean).join("-");
  return `${stem}.${ext}`;
}

/** Fabrication note for Katana / BOM from helper SH + BH selections. */
export function helperBuildSpecsSummary(input: {
  seatHeightCode?: string | null;
  backHeightCode?: string | null;
  widthIn?: number | null;
  depthIn?: number | null;
}): string {
  const parts: string[] = [];
  if (input.widthIn != null) parts.push(`W ${input.widthIn}"`);
  if (input.depthIn != null) parts.push(`D ${input.depthIn}"`);
  const sh = normalizeHelperToken(input.seatHeightCode);
  const bh = normalizeHelperToken(input.backHeightCode);
  parts.push(sh ? `SH ${sh}"` : "SH N/A");
  parts.push(bh ? `BH ${bh}"` : "BH N/A");
  return parts.join(" · ");
}
