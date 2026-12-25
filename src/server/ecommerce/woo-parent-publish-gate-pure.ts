/**
 * Fail-closed Woo publish gate for Phase-1 + Mia approval + consumer preflight.
 * Pure helpers — no DB / network I/O. Enforced inside `pushParentToWoo` and
 * surfaced by dry-run preview (`canPublish` / `blockReasons`).
 */

export const MIA_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "needs_changes",
] as const;

export type MiaApprovalStatus = (typeof MIA_APPROVAL_STATUSES)[number];

/** Raw CAD / SketchUp placeholder hero filenames must never go live. */
export const CAD_PLACEHOLDER_HERO_RE = /\/FIN-[A-Z0-9-]+\.(png|jpg|webp)(?:\?|#|$)/i;

export type PublishGateListingRow = {
  globalSku: string;
  archivedAt?: Date | string | null;
  launchPhase?: string | null;
  /**
   * Soft-inactive twin (e.g. #30749 FIN-BRV-DYB-84X84-RND). When explicitly
   * false, excluded from active phase_1 publishing and drafted on Woo.
   */
  isActive?: boolean | null;
  miaApprovalStatus?: string | null;
  /** Fallback when `mia_approval_status` column not yet hydrated. */
  miaPhase1ApprovedAttr?: boolean | null;
  netLengthIn?: number | null;
  netWidthIn?: number | null;
  netDepthIn?: number | null;
  netHeightIn?: number | null;
  retailPrice?: number | null;
  heroImageUrl?: string | null;
  /** Pre-computed consumer-facing variation / config label for dupe checks. */
  variationLabel?: string | null;
  /**
   * Phase 7: true when this row was a Phase 2 (Showroom / Holding) listing that passed every
   * readiness check with an explicit `mia_approval_status = approved` and is being pushed live
   * as phase_1 (see `applyCertifiedHoldingPromotion`). Its `launch_phase` is promoted to
   * `phase_1` only after a successful live (non-Practice) push.
   */
  promotedFromHolding?: boolean;
  /**
   * Stage 4 QC: true when the listing carries curated customer copy (marketing or SEO description).
   * Required (Copy ✓) before a holding row may be promoted; ignored for rows already on phase_1.
   */
  hasCuratedCopy?: boolean | null;
};

export type PublishGateChecklistItem = {
  id:
    | "phase_1"
    | "mia_approved"
    | "net_dimensions"
    | "retail_price"
    | "clean_hero"
    | "unique_labels";
  label: string;
  ok: boolean;
  detail: string;
};

export type ParentWooPublishGateResult = {
  canPublish: boolean;
  blockReasons: string[];
  checklist: PublishGateChecklistItem[];
  /** Active phase_1 rows that may be pushed (later children stripped). */
  phase1Rows: PublishGateListingRow[];
  /** Later / non-phase_1 siblings that must never be pushed as Woo variations. */
  strippedLaterSkus: string[];
  /** Phase 7: certified holding rows in `phase1Rows` that a successful live push promotes. */
  promotedHoldingSkus?: string[];
};

export function normalizeMiaApprovalStatus(
  raw: string | null | undefined,
  attrApproved?: boolean | null,
): MiaApprovalStatus {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (s === "approved" || s === "needs_changes" || s === "pending") {
    return s;
  }
  if (attrApproved === true) return "approved";
  return "pending";
}

export function isActivePhase1Listing(
  row: Pick<PublishGateListingRow, "archivedAt" | "launchPhase" | "isActive">,
): boolean {
  if (row.archivedAt != null && String(row.archivedAt).trim() !== "") {
    return false;
  }
  if (row.isActive === false) return false;
  return String(row.launchPhase ?? "").trim().toLowerCase() === "phase_1";
}

export function isCadPlaceholderHeroUrl(url: string | null | undefined): boolean {
  const u = String(url ?? "").trim();
  if (!u) return false;
  return CAD_PLACEHOLDER_HERO_RE.test(u);
}

export function isCleanConsumerHeroUrl(url: string | null | undefined): boolean {
  const u = String(url ?? "").trim();
  if (!u) return false;
  if (!/^https?:\/\//i.test(u)) return false;
  if (isCadPlaceholderHeroUrl(u)) return false;
  return true;
}

export function hasCompleteNetDimensions(row: PublishGateListingRow): boolean {
  const length = Number(row.netLengthIn ?? row.netWidthIn);
  const depth = Number(row.netDepthIn ?? row.netWidthIn);
  const height = Number(row.netHeightIn);
  // Prefer explicit L/W/D/H: length/width > 0, depth > 0, height > 0.
  const L = Number(row.netLengthIn);
  const W = Number(row.netWidthIn);
  const D = Number(row.netDepthIn);
  const H = Number(row.netHeightIn);
  const lengthOk =
    (Number.isFinite(L) && L > 0) || (Number.isFinite(W) && W > 0);
  const widthOk = Number.isFinite(W) && W > 0;
  const depthOk =
    (Number.isFinite(D) && D > 0) ||
    (Number.isFinite(W) && W > 0 && Number.isFinite(L) && L > 0);
  const heightOk = Number.isFinite(H) && H > 0;
  // Accept either (L×W×H) or (L×D×H) Hub layouts: require two footprint dims + height.
  const footprintOk =
    (lengthOk && depthOk) ||
    (lengthOk && widthOk) ||
    (Number.isFinite(length) &&
      length > 0 &&
      Number.isFinite(depth) &&
      depth > 0);
  return footprintOk && heightOk;
}

export function hasValidRetailPrice(row: PublishGateListingRow): boolean {
  const n = Number(row.retailPrice);
  return Number.isFinite(n) && n > 25;
}

export function findDuplicateVariationLabels(
  rows: readonly PublishGateListingRow[],
): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const label = String(row.variationLabel ?? "")
      .trim()
      .toLowerCase();
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([label]) => label);
}

/**
 * True when every non-archived family row is Phase-2 Hold (`later`) — never
 * auto-promote these parents to Woo `publish`, even if stale
 * `mia_phase1_approved` remains on `sku_mappings.attributes`.
 */
export function isLaterOnlyFamily(
  familyRows: readonly PublishGateListingRow[],
): boolean {
  const active = familyRows.filter(
    (r) => r.archivedAt == null || String(r.archivedAt).trim() === "",
  );
  if (active.length === 0) return true;
  return active.every((r) => !isActivePhase1Listing(r));
}

/**
 * Evaluate the non-bypassable parent Woo publish gate.
 * Dry-run callers still receive structured `blockReasons` without writing.
 */
export function evaluateParentWooPublishGate(
  familyRows: readonly PublishGateListingRow[],
): ParentWooPublishGateResult {
  const active = familyRows.filter(
    (r) => r.archivedAt == null || String(r.archivedAt).trim() === "",
  );
  const phase1Rows = active.filter(isActivePhase1Listing);
  // Later + explicitly inactive twins must be drafted on Woo when present.
  const strippedLaterSkus = active
    .filter((r) => !isActivePhase1Listing(r) || r.isActive === false)
    .map((r) => r.globalSku)
    .filter((sku, i, arr) => arr.indexOf(sku) === i);

  const blockReasons: string[] = [];
  const checklist: PublishGateChecklistItem[] = [];

  // Rule 1 — Phase 1 only (PR #26: later-only families hard-block publish)
  const phase1Ok = phase1Rows.length > 0;
  if (!phase1Ok) {
    blockReasons.push(
      isLaterOnlyFamily(familyRows)
        ? "Blocked: launch_phase=later (Phase 2 Hold) — never auto-publish"
        : "Blocked: Not in Phase 1",
    );
  }
  checklist.push({
    id: "phase_1",
    label: "Phase 1 active variations",
    ok: phase1Ok,
    detail: phase1Ok
      ? `${phase1Rows.length} active phase_1 row(s); ${strippedLaterSkus.length} later held`
      : "No active phase_1 rows under this parent",
  });

  // Rule 2 — Mia approved on every active phase_1 row
  let miaOk = phase1Ok;
  let miaDetail = "No phase_1 rows to approve";
  if (phase1Ok) {
    const statuses = phase1Rows.map((r) =>
      normalizeMiaApprovalStatus(r.miaApprovalStatus, r.miaPhase1ApprovedAttr),
    );
    const bad = statuses.find((s) => s !== "approved");
    miaOk = !bad;
    if (bad) {
      blockReasons.push(
        `Blocked: Requires Mia Approval — current status: ${bad}`,
      );
      miaDetail = `At least one phase_1 row is ${bad}`;
    } else {
      miaDetail = "All active phase_1 rows are Mia-approved";
    }
  }
  checklist.push({
    id: "mia_approved",
    label: "Mia approved",
    ok: miaOk,
    detail: miaDetail,
  });

  // Rule 3a — net dimensions
  const dimFails = phase1Rows.filter((r) => !hasCompleteNetDimensions(r));
  const dimsOk = phase1Ok && dimFails.length === 0;
  if (phase1Ok && !dimsOk) {
    blockReasons.push(
      `Blocked: Incomplete net dimensions on ${dimFails.map((r) => r.globalSku).join(", ")}`,
    );
  }
  checklist.push({
    id: "net_dimensions",
    label: "Complete net L × W/D × H",
    ok: dimsOk,
    detail: dimsOk
      ? "All phase_1 rows have net dimensions > 0"
      : dimFails.map((r) => r.globalSku).join(", ") || "Missing phase_1 rows",
  });

  // Rule 3b — retail price > 25
  const priceFails = phase1Rows.filter((r) => !hasValidRetailPrice(r));
  const priceOk = phase1Ok && priceFails.length === 0;
  if (phase1Ok && !priceOk) {
    blockReasons.push(
      `Blocked: Retail price must be > $25 on ${priceFails.map((r) => r.globalSku).join(", ")}`,
    );
  }
  checklist.push({
    id: "retail_price",
    label: "Retail price > $25",
    ok: priceOk,
    detail: priceOk
      ? "All phase_1 retail prices valid"
      : priceFails.map((r) => r.globalSku).join(", ") || "Missing phase_1 rows",
  });

  // Rule 3c — clean hero
  const heroFails = phase1Rows.filter(
    (r) => !isCleanConsumerHeroUrl(r.heroImageUrl),
  );
  const heroOk = phase1Ok && heroFails.length === 0;
  if (phase1Ok && !heroOk) {
    const cadHit = heroFails.find((r) => isCadPlaceholderHeroUrl(r.heroImageUrl));
    blockReasons.push(
      cadHit
        ? `Blocked: Hero image is a raw CAD placeholder (FIN-*.png/jpg/webp) on ${cadHit.globalSku}`
        : `Blocked: Missing or invalid Hero image on ${heroFails.map((r) => r.globalSku).join(", ")}`,
    );
  }
  checklist.push({
    id: "clean_hero",
    label: "Clean lifestyle Hero (no FIN-*.png CAD)",
    ok: heroOk,
    detail: heroOk
      ? "Hero URLs are clean lifestyle images"
      : heroFails.map((r) => r.globalSku).join(", ") || "Missing phase_1 rows",
  });

  // Rule 3d — unique variation labels among phase_1 siblings
  const dupes = findDuplicateVariationLabels(phase1Rows);
  const labelsOk = phase1Ok && dupes.length === 0;
  if (phase1Ok && !labelsOk) {
    blockReasons.push(
      `Blocked: Duplicate variation dropdown labels among phase_1 siblings: ${dupes.join(", ")}`,
    );
  }
  checklist.push({
    id: "unique_labels",
    label: "Unique configuration labels",
    ok: labelsOk,
    detail: labelsOk
      ? "No duplicate phase_1 variation labels"
      : `Duplicates: ${dupes.join(", ")}`,
  });

  return {
    canPublish: blockReasons.length === 0,
    blockReasons,
    checklist,
    phase1Rows,
    strippedLaterSkus,
    promotedHoldingSkus: phase1Rows.filter((r) => r.promotedFromHolding === true).map((r) => r.globalSku),
  };
}

/**
 * Phase 7 (Workstream 3C): a Phase 2 (Showroom / Holding) row may go live — no holding deadlock —
 * only when ALL hold: active, not archived, the explicit `ecommerce_listings.mia_approval_status`
 * column is `approved` (never the stale `mia_phase1_approved` attribute alone), complete net
 * dimensions, retail price > $25, curated customer copy, a clean (non-CAD) Hub hero photo, and no open blocking catalog
 * review card. `blockedSkus === null` (review queue unreadable) fails closed: nothing is promoted.
 */
export function isCertifiedHoldingPromotable(
  row: PublishGateListingRow,
  input: { miaApprovalColumn: string | null | undefined; blockedSkus: ReadonlySet<string> | null },
): boolean {
  if (input.blockedSkus == null) return false;
  if (row.archivedAt != null && String(row.archivedAt).trim() !== "") return false;
  if (row.isActive === false) return false;
  if (isActivePhase1Listing(row)) return false;
  if (String(input.miaApprovalColumn ?? "").trim().toLowerCase() !== "approved") return false;
  if (!hasCompleteNetDimensions(row)) return false;
  if (!hasValidRetailPrice(row)) return false;
  // Stage 4 QC: Copy ✓ — curated customer copy must exist (fail closed when unknown).
  if (row.hasCuratedCopy !== true) return false;
  if (!isCleanConsumerHeroUrl(row.heroImageUrl)) return false;
  if (input.blockedSkus.has(row.globalSku.trim().toUpperCase())) return false;
  return true;
}

/**
 * Returns gate rows where every promotable holding row is presented as `phase_1` with
 * `promotedFromHolding: true`. Non-promotable rows are returned unchanged (still stripped).
 * Pure: the database `launch_phase` is changed only by the caller after a successful live push.
 */
export function applyCertifiedHoldingPromotion(
  rows: readonly PublishGateListingRow[],
  input: {
    miaApprovalColumnBySku: ReadonlyMap<string, string | null | undefined>;
    blockedSkus: ReadonlySet<string> | null;
  },
): PublishGateListingRow[] {
  return rows.map((row) => {
    const mia = input.miaApprovalColumnBySku.get(row.globalSku.trim().toUpperCase());
    return isCertifiedHoldingPromotable(row, { miaApprovalColumn: mia, blockedSkus: input.blockedSkus })
      ? { ...row, launchPhase: "phase_1", miaApprovalStatus: "approved", promotedFromHolding: true }
      : row;
  });
}

/**
 * Phase 7: SKUs whose `launch_phase` may be promoted to `phase_1` after a push. Empty unless the
 * push really went live (`live === true`, i.e. not Practice / dry-run) and the gate allowed publish.
 */
export function holdingSkusToPromoteAfterPush(
  gate: Pick<ParentWooPublishGateResult, "canPublish" | "promotedHoldingSkus">,
  outcome: { live: boolean; ok: boolean },
): string[] {
  if (!outcome.live || !outcome.ok || !gate.canPublish) return [];
  return [...new Set((gate.promotedHoldingSkus ?? []).map((s) => s.trim().toUpperCase()))];
}

/**
 * Strip raw CAD placeholder URLs from outbound Woo gallery arrays.
 * Never returns an empty array when the caller should preserve live Woo gallery —
 * return `null` to signal "do not wipe".
 */
export function sanitizeOutboundWooGalleryUrls(
  urls: readonly string[] | null | undefined,
): string[] | null {
  if (!Array.isArray(urls)) return null;
  const cleaned = urls
    .map((u) => String(u ?? "").trim())
    .filter((u) => u && !isCadPlaceholderHeroUrl(u));
  if (cleaned.length === 0) return null;
  return cleaned;
}

export class WooParentPublishGateError extends Error {
  readonly blockReasons: string[];
  readonly checklist: PublishGateChecklistItem[];

  constructor(result: ParentWooPublishGateResult) {
    super(result.blockReasons.join(" | ") || "Blocked: Woo publish gate");
    this.name = "WooParentPublishGateError";
    this.blockReasons = result.blockReasons;
    this.checklist = result.checklist;
  }
}
