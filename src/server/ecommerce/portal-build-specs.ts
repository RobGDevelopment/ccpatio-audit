/**
 * Portal build-spec helpers (pure): N/A selectors, SH/BH fabrication metadata,
 * Finish vs Add-On IA labels, and catalog filter chips for zero-result states.
 * No DB / network / ledger-mode I/O.
 */

export const BUILD_SPEC_NA = "N/A" as const;

/** Extended finished_goods_catalog.na_fields keys (additive; legacy keys still valid). */
export const BUILD_SPEC_NA_FIELDS = [
  "seat_height",
  "back_height",
  "arm_height",
  "table_height",
  "sit_height",
  "pillow",
  "orientation",
  "arm_style",
  "addon_arm",
] as const;

export type BuildSpecNaField = (typeof BUILD_SPEC_NA_FIELDS)[number];

export type SelectOption = {
  value: string;
  label: string;
};

/** Pillow presence for products / filename helper (explicit omit via N/A). */
export const PILLOW_OPTIONS: readonly SelectOption[] = [
  { value: BUILD_SPEC_NA, label: "N/A — no pillow" },
  { value: "none", label: "None included" },
  { value: "lumbar", label: "Lumbar" },
  { value: "throw", label: "Throw" },
  { value: "pair", label: "Pillow pair" },
] as const;

/** Arm / welded add-on axis — distinct from Finish (FAB/PWD/DKT). */
export const ARM_ADDON_OPTIONS: readonly SelectOption[] = [
  { value: BUILD_SPEC_NA, label: "N/A — no arm / add-on" },
  { value: "armless", label: "Armless" },
  { value: "with_arms", label: "With Arms" },
  { value: "per_arm", label: "Per-arm add-on" },
] as const;

/** Orientation / facing — blank is ambiguous; N/A is explicit. */
export const ORIENTATION_OPTIONS: readonly SelectOption[] = [
  { value: BUILD_SPEC_NA, label: "N/A — not handed" },
  { value: "LS", label: "Left-Side Facing (-LS)" },
  { value: "RS", label: "Right-Side Facing (-RS)" },
  { value: "standard", label: "Standard (no facing)" },
] as const;

/** Seat Height (SH) common fabrication tiers + free numeric via input elsewhere. */
export const SEAT_HEIGHT_OPTIONS: readonly SelectOption[] = [
  { value: BUILD_SPEC_NA, label: "N/A — no seat height" },
  { value: "16", label: '16" SH' },
  { value: "17", label: '17" SH' },
  { value: "18", label: '18" SH' },
  { value: "24", label: '24" SH (Counter)' },
  { value: "30", label: '30" SH (Bar)' },
] as const;

/** Back Height (BH) common fabrication tiers. */
export const BACK_HEIGHT_OPTIONS: readonly SelectOption[] = [
  { value: BUILD_SPEC_NA, label: "N/A — no back height" },
  { value: "12", label: '12" BH' },
  { value: "24", label: '24" BH' },
  { value: "27", label: '27" BH' },
  { value: "31", label: '31" BH' },
  { value: "34", label: '34" BH' },
] as const;

export function isBuildSpecNa(value: string | null | undefined): boolean {
  if (value == null) return false;
  const v = value.trim();
  return v === "" || /^n\/?a$/i.test(v) || v === BUILD_SPEC_NA;
}

export function toggleNaFieldList(
  current: readonly string[] | null | undefined,
  field: string,
): string[] {
  const set = new Set((current ?? []).map(String));
  if (set.has(field)) set.delete(field);
  else set.add(field);
  return [...set];
}

export function fieldIsNa(
  naFields: readonly string[] | null | undefined,
  field: string,
): boolean {
  return (naFields ?? []).includes(field);
}

/** Parse a select value into inches, or null when N/A / blank. */
export function parseHeightSelectInches(
  value: string | null | undefined,
): number | null {
  if (value == null || isBuildSpecNa(value)) return null;
  const n = Number(String(value).replace(/["″]/g, "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export type KatanaBuildSpecs = {
  overall_width_in: number | null;
  overall_depth_in: number | null;
  overall_height_in: number | null;
  seat_height_in: number | null;
  back_height_in: number | null;
  arm_height_in: number | null;
  table_height_in: number | null;
  seat_height_na: boolean;
  back_height_na: boolean;
  orientation: string | null;
  pillow: string | null;
  arm_style: string | null;
  /** Human-readable fabrication line for Katana recipe notes. */
  fabrication_summary: string;
};

export function buildKatanaBuildSpecs(input: {
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  seatHeightIn?: number | null;
  backHeightIn?: number | null;
  armHeightIn?: number | null;
  tableHeightIn?: number | null;
  naFields?: readonly string[] | null;
  orientation?: string | null;
  pillow?: string | null;
  armStyle?: string | null;
}): KatanaBuildSpecs {
  const na = new Set(input.naFields ?? []);
  const seatNa = na.has("seat_height") || na.has("sit_height") || input.seatHeightIn == null;
  const backNa = na.has("back_height") || input.backHeightIn == null;
  const orient =
    input.orientation && !isBuildSpecNa(input.orientation) ? input.orientation : null;
  const pillow =
    input.pillow && !isBuildSpecNa(input.pillow) ? input.pillow : null;
  const arm =
    input.armStyle && !isBuildSpecNa(input.armStyle) ? input.armStyle : null;

  const parts: string[] = [];
  if (input.widthIn != null) parts.push(`W ${input.widthIn}"`);
  if (input.depthIn != null) parts.push(`D ${input.depthIn}"`);
  if (input.heightIn != null) parts.push(`H ${input.heightIn}"`);
  if (!seatNa && input.seatHeightIn != null) parts.push(`SH ${input.seatHeightIn}"`);
  else parts.push("SH N/A");
  if (!backNa && input.backHeightIn != null) parts.push(`BH ${input.backHeightIn}"`);
  else parts.push("BH N/A");
  if (orient) parts.push(`Orient ${orient}`);
  if (arm) parts.push(`Arm ${arm}`);
  if (pillow) parts.push(`Pillow ${pillow}`);

  return {
    overall_width_in: input.widthIn ?? null,
    overall_depth_in: input.depthIn ?? null,
    overall_height_in: input.heightIn ?? null,
    seat_height_in: seatNa ? null : (input.seatHeightIn ?? null),
    back_height_in: backNa ? null : (input.backHeightIn ?? null),
    arm_height_in: na.has("arm_height") ? null : (input.armHeightIn ?? null),
    table_height_in: na.has("table_height") ? null : (input.tableHeightIn ?? null),
    seat_height_na: seatNa,
    back_height_na: backNa,
    orientation: orient,
    pillow,
    arm_style: arm,
    fabrication_summary: parts.join(" · "),
  };
}

/**
 * Merge clear SH/BH fabrication specs into a staged BOM JSON for Katana MRP.
 * Never touches pricing keys.
 */
export function enrichBomWithBuildSpecs(
  bom: Record<string, unknown> | null | undefined,
  specs: KatanaBuildSpecs,
): Record<string, unknown> {
  const base = bom && typeof bom === "object" ? { ...bom } : {};
  return {
    ...base,
    build_specs: {
      overall_width_in: specs.overall_width_in,
      overall_depth_in: specs.overall_depth_in,
      overall_height_in: specs.overall_height_in,
      seat_height_in: specs.seat_height_in,
      back_height_in: specs.back_height_in,
      arm_height_in: specs.arm_height_in,
      table_height_in: specs.table_height_in,
      seat_height_na: specs.seat_height_na,
      back_height_na: specs.back_height_na,
      orientation: specs.orientation,
      pillow: specs.pillow,
      arm_style: specs.arm_style,
      fabrication_summary: specs.fabrication_summary,
    },
  };
}

/** Audit before/after envelope for build-spec edits (portal_audit_log). */
export function buildSpecAuditEnvelope(input: {
  sku: string;
  action: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  actorName?: string | null;
  actorEmail?: string | null;
}): {
  action: string;
  entitySku: string;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  summary: string;
} {
  return {
    action: input.action,
    entitySku: input.sku,
    beforeState: {
      ...input.before,
      actor_name: (input.actorName ?? "").trim() || null,
      actor_email: (input.actorEmail ?? "").trim() || null,
    },
    afterState: {
      ...input.after,
      actor_name: (input.actorName ?? "").trim() || null,
      actor_email: (input.actorEmail ?? "").trim() || null,
    },
    summary: `Build specs updated for ${input.sku}`,
  };
}

/* ── Portal IA: Finish vs Add-On + filter chips ───────────────────── */

export const FINISH_WORKFLOW_LABEL = "Finishes (FAB / PWD / DKT)";
/** Finished-good / FIN- product workflow — do not reuse FINISH_WORKFLOW_LABEL for product kind badges. */
export const PRODUCT_WORKFLOW_LABEL = "Finished good (FIN-)";
export const ADDON_WORKFLOW_LABEL = "Storefront Add-Ons";

export type PortalFilterChip = {
  id: string;
  label: string;
  /** Live count for the chip when known; null when N/A. */
  count: number | null;
};

export function catalogActiveFilterChips(input: {
  productTypeFilter?: string;
  readinessFilter?: string;
  catalogShapeFilter?: string;
  statusFilter?: string;
  launchPhaseScope?: string;
  search?: string;
  collection?: string;
  /** Optional live result count after filters. */
  resultCount?: number | null;
  defaultLaunchPhaseScope?: string;
}): PortalFilterChip[] {
  const chips: PortalFilterChip[] = [];
  const type = input.productTypeFilter ?? "all";
  const readiness = input.readinessFilter ?? "none";
  const shape = input.catalogShapeFilter ?? "all";
  const status = input.statusFilter ?? "all";
  const launch = input.launchPhaseScope ?? input.defaultLaunchPhaseScope ?? "phase1_only";
  const defaultLaunch = input.defaultLaunchPhaseScope ?? "phase1_only";
  const search = (input.search ?? "").trim();
  const collection = (input.collection ?? "").trim();

  if (type !== "all") chips.push({ id: "productType", label: `Category: ${type}`, count: null });
  if (readiness !== "none") {
    chips.push({ id: "readiness", label: `Status: ${readiness}`, count: null });
  }
  if (shape !== "all") chips.push({ id: "shape", label: `Shape: ${shape}`, count: null });
  if (status !== "all") chips.push({ id: "status", label: `Gate: ${status}`, count: null });
  if (launch !== defaultLaunch) {
    chips.push({ id: "launchPhase", label: `Launch: ${launch}`, count: null });
  }
  if (search) chips.push({ id: "search", label: `Search: ${search}`, count: null });
  if (collection) {
    chips.push({ id: "collection", label: `Collection: ${collection}`, count: null });
  }
  if (chips.length > 0 && input.resultCount != null) {
    chips.push({ id: "results", label: `${input.resultCount} results`, count: input.resultCount });
  }
  return chips;
}

export function hasCatalogActiveFilters(input: {
  productTypeFilter?: string;
  readinessFilter?: string;
  catalogShapeFilter?: string;
  statusFilter?: string;
  launchPhaseScope?: string;
  search?: string;
  collection?: string;
  defaultLaunchPhaseScope?: string;
}): boolean {
  return catalogActiveFilterChips(input).some((c) => c.id !== "results");
}
