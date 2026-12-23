/**
 * Pure helpers for staged CAD lineage dual approval (visuals vs cut-list/BOM).
 * No DB / network / ledger-mode I/O. Hub SSOT prices are never in the promote patch.
 */

import {
  evaluateDigestBoundBomApproval,
} from "@/lib/cad/three-hash-lineage";
import {
  buildKatanaBuildSpecs,
  enrichBomWithBuildSpecs,
  type KatanaBuildSpecs,
} from "@/server/ecommerce/portal-build-specs";

export type CadVisualStatus = "pending" | "approved" | "rejected";
export type CadBomStatus = "pending" | "approved" | "rejected";
export type CadAssetKind = "product" | "addon";

export type CadRevisionSnapshot = {
  id: string;
  canonicalSku: string;
  assetKind: CadAssetKind;
  revision: number;
  fileSha256: string;
  sourceFilename: string;
  daeUrl: string | null;
  glbUrl: string | null;
  usdzUrl: string | null;
  renderUrls: string[];
  extractedBomJson: Record<string, unknown> | null;
  /** Phase B three-hash lineage — optional on legacy fixtures. */
  geometryDigest?: string | null;
  bomDigest?: string | null;
  approvedBomDigest?: string | null;
  extractorVersion?: string | null;
  supersedesRevisionId?: string | null;
  bomStale?: boolean;
  bomStaleReason?: string | null;
  katanaPushedDigest?: string | null;
  katanaReadbackDigest?: string | null;
  visualStatus: CadVisualStatus;
  bomStatus: CadBomStatus;
  uploadedByEmail: string | null;
  uploadedByName: string | null;
  approvedVisualsBy: string | null;
  approvedBomBy: string | null;
};

export type ListingVisualTargets = {
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  model_3d_poster_url: string | null;
  gallery_image_urls: string[];
  /** Lineage FK only — never touches steel_msrp / aluminum_msrp / sale_price. */
  cad_asset_lineage_id: string | null;
};

export type AddonVisualTargets = {
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  cad_asset_lineage_id: string | null;
};

/** Dual gates are independent — visuals and BOM approve separately. */
export function canApproveVisuals(revision: Pick<CadRevisionSnapshot, "visualStatus">): {
  ok: boolean;
  reason?: string;
} {
  if (revision.visualStatus === "approved") {
    return { ok: false, reason: "Visuals already approved for this revision." };
  }
  if (revision.visualStatus === "rejected") {
    return { ok: false, reason: "Visuals were rejected — upload a new revision first." };
  }
  return { ok: true };
}

export function canApproveBom(
  revision: Pick<CadRevisionSnapshot, "bomStatus" | "extractedBomJson"> & {
    bomDigest?: string | null;
    /**
     * When provided (including null), enforce digest-bound approval.
     * Omit for legacy status-only callers; server actions always pass this.
     */
    reviewedBomDigest?: string | null;
    supersededByNewerRevision?: boolean;
  },
): {
  ok: boolean;
  reason?: string;
  code?: "conflict" | "invalid";
} {
  const extractedPresent = Boolean(
    revision.extractedBomJson && Object.keys(revision.extractedBomJson).length > 0,
  );

  // Digest-bound path (Phase B): only when caller supplies reviewedBomDigest.
  if ("reviewedBomDigest" in revision) {
    const gate = evaluateDigestBoundBomApproval({
      revisionBomStatus: revision.bomStatus,
      revisionBomDigest: revision.bomDigest,
      reviewedBomDigest: revision.reviewedBomDigest,
      supersededByNewerRevision: revision.supersededByNewerRevision,
      extractedBomPresent: extractedPresent,
    });
    if (!gate.ok) {
      return { ok: false, reason: gate.reason, code: gate.code };
    }
    return { ok: true };
  }

  // Legacy status-only gate (pre–three-hash callers / fixtures).
  if (revision.bomStatus === "approved") {
    return { ok: false, reason: "Cut list / BOM already approved for this revision." };
  }
  if (revision.bomStatus === "rejected") {
    return {
      ok: false,
      reason: "Cut list / BOM was rejected — upload a new revision first.",
    };
  }
  if (!extractedPresent) {
    return {
      ok: false,
      reason: "No extracted aluminum tube cut list is staged yet for this revision.",
    };
  }
  return { ok: true };
}

/** Live visual fields read before promotion so a partial revision never blanks them. */
export type CurrentVisualFields = {
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  model_3d_poster_url?: string | null;
  gallery_image_urls?: string[] | null;
};

function nonEmptyUrl(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : null;
}

/**
 * Build the listing/addon patch for Approve Visuals.
 * Explicitly omits every pricing column so Hub SSOT floors stay intact.
 *
 * Phase 0 P0.4 — a partial revision never blanks live fields (pass `current`):
 *  - a revision with a .glb replaces glb AND usdz as a pair (usdz = the revision's,
 *    or null), so a new mesh is never paired with a stale .usdz;
 *  - a revision with only a .usdz replaces usdz and keeps the live glb;
 *  - a DAE-only revision keeps live glb + usdz;
 *  - P0-11: CAD renders fill the poster / gallery only where curated media is
 *    empty. A curated poster or gallery survives Approve Visuals unless the
 *    approver explicitly asks to replace it (`opts.replaceCuratedMedia`).
 */
export function buildVisualPromotionPatch(
  revision: CadRevisionSnapshot,
  current?: CurrentVisualFields | null,
  opts?: { replaceCuratedMedia?: boolean },
): {
  assetKind: CadAssetKind;
  listingPatch: ListingVisualTargets | null;
  addonPatch: AddonVisualTargets | null;
  forbiddenPriceKeys: string[];
} {
  const forbiddenPriceKeys = [
    "steel_msrp",
    "aluminum_msrp",
    "sale_price",
    "price_delta",
    "msrp",
  ];

  const revGlb = nonEmptyUrl(revision.glbUrl);
  const revUsdz = nonEmptyUrl(revision.usdzUrl);
  const curGlb = nonEmptyUrl(current?.model_3d_glb_url);
  const curUsdz = nonEmptyUrl(current?.model_3d_usdz_url);
  const glb = revGlb ?? curGlb;
  const usdz = revGlb ? revUsdz : (revUsdz ?? curUsdz);

  if (revision.assetKind === "addon") {
    return {
      assetKind: "addon",
      listingPatch: null,
      addonPatch: {
        model_3d_glb_url: glb,
        model_3d_usdz_url: usdz,
        cad_asset_lineage_id: revision.id,
      },
      forbiddenPriceKeys,
    };
  }

  const renders = revision.renderUrls
    .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    .map((u) => u.trim());
  const curPoster = nonEmptyUrl(current?.model_3d_poster_url);
  const curGallery = (current?.gallery_image_urls ?? [])
    .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    .map((u) => u.trim());
  const replace = opts?.replaceCuratedMedia === true && renders.length > 0;
  const poster = replace ? renders[0]! : (curPoster ?? renders[0] ?? null);
  const gallery = replace ? renders : curGallery.length > 0 ? curGallery : renders;

  return {
    assetKind: "product",
    listingPatch: {
      model_3d_glb_url: glb,
      model_3d_usdz_url: usdz,
      model_3d_poster_url: poster,
      gallery_image_urls: gallery,
      cad_asset_lineage_id: revision.id,
    },
    addonPatch: null,
    forbiddenPriceKeys,
  };
}

/** True when a proposed patch object never writes Hub SSOT price columns. */
export function assertPromotionPreservesHubPricing(
  patch: Record<string, unknown>,
): { ok: true } | { ok: false; violated: string[] } {
  const forbidden = [
    "steel_msrp",
    "aluminum_msrp",
    "sale_price",
    "price_delta",
    "msrp",
  ];
  const violated = forbidden.filter((k) => Object.prototype.hasOwnProperty.call(patch, k));
  if (violated.length > 0) return { ok: false, violated };
  return { ok: true };
}

export type CadAuditActorAttribution = {
  actor_name: string | null;
  actor_email: string | null;
};

export type CadAuditEnvelope = {
  action:
    | "cad_upload_staged"
    | "cad_revision_staged"
    | "cad_visuals_approved"
  | "cad_bom_approved"
  | "cad_visuals_rejected"
  | "cad_bom_rejected"
  | "cad_bom_marked_stale"
  | "cad_katana_digests_recorded";
  entitySku: string;
  summary: string;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  actor: CadAuditActorAttribution;
  undoable: boolean;
};

/**
 * Build undoable before/after audit envelopes for CAD staging & dual approval.
 * Always includes actor_name + actor_email for GHL attribution.
 */
export function buildCadAuditEnvelope(input: {
  action: CadAuditEnvelope["action"];
  revision: CadRevisionSnapshot;
  actorName: string | null;
  actorEmail: string | null;
  before?: Record<string, unknown>;
  afterExtra?: Record<string, unknown>;
}): CadAuditEnvelope {
  const actor = {
    actor_name: (input.actorName ?? "").trim() || null,
    actor_email: (input.actorEmail ?? "").trim() || null,
  };
  const labels: Record<CadAuditEnvelope["action"], string> = {
    cad_upload_staged: `Staged CAD upload ${input.revision.sourceFilename} as ${input.revision.canonicalSku} v${input.revision.revision}`,
    cad_revision_staged: `Staged CAD revision v${input.revision.revision} for ${input.revision.canonicalSku}`,
    cad_visuals_approved: `Approved visuals for ${input.revision.canonicalSku} v${input.revision.revision} (ready for Sync This Item)`,
    cad_bom_approved: `Approved cut list / BOM for ${input.revision.canonicalSku} v${input.revision.revision} (Katana MRP recipe)`,
    cad_visuals_rejected: `Rejected visuals for ${input.revision.canonicalSku} v${input.revision.revision}`,
    cad_bom_rejected: `Rejected cut list / BOM for ${input.revision.canonicalSku} v${input.revision.revision}`,
    cad_bom_marked_stale: `Marked BOM stale for ${input.revision.canonicalSku} v${input.revision.revision} (dimensions changed without matching CAD)`,
    cad_katana_digests_recorded: `Recorded Katana push/readback digests for ${input.revision.canonicalSku} v${input.revision.revision}`,
  };

  const beforeState = {
    ...(input.before ?? {}),
    actor_name: actor.actor_name,
    actor_email: actor.actor_email,
  };
  const afterState = {
    cad_asset_revision: {
      id: input.revision.id,
      canonical_sku: input.revision.canonicalSku,
      revision: input.revision.revision,
      visual_status: input.revision.visualStatus,
      bom_status: input.revision.bomStatus,
      glb_url: input.revision.glbUrl,
      usdz_url: input.revision.usdzUrl,
      dae_url: input.revision.daeUrl,
      render_urls: input.revision.renderUrls,
      geometry_digest: input.revision.geometryDigest ?? null,
      bom_digest: input.revision.bomDigest ?? null,
      approved_bom_digest: input.revision.approvedBomDigest ?? null,
      bom_stale: Boolean(input.revision.bomStale),
      bom_stale_reason: input.revision.bomStaleReason ?? null,
      katana_pushed_digest: input.revision.katanaPushedDigest ?? null,
      katana_readback_digest: input.revision.katanaReadbackDigest ?? null,
      supersedes_revision_id: input.revision.supersedesRevisionId ?? null,
    },
    actor_name: actor.actor_name,
    actor_email: actor.actor_email,
    ...(input.afterExtra ?? {}),
  };

  return {
    action: input.action,
    entitySku: input.revision.canonicalSku,
    summary: labels[input.action],
    beforeState,
    afterState,
    actor,
    undoable: true,
  };
}

/**
 * Pure undo plan for visual approval — restores prior 3D URLs + lineage id,
 * never restores or mutates prices.
 */
export function planVisualApprovalUndo(input: {
  assetKind: CadAssetKind;
  beforeListing?: Partial<ListingVisualTargets> | null;
  beforeAddon?: Partial<AddonVisualTargets> | null;
}): {
  listingRestore: Partial<ListingVisualTargets> | null;
  addonRestore: Partial<AddonVisualTargets> | null;
  touchesPricing: boolean;
} {
  if (input.assetKind === "addon") {
    return {
      listingRestore: null,
      addonRestore: {
        model_3d_glb_url: input.beforeAddon?.model_3d_glb_url ?? null,
        model_3d_usdz_url: input.beforeAddon?.model_3d_usdz_url ?? null,
        cad_asset_lineage_id: input.beforeAddon?.cad_asset_lineage_id ?? null,
      },
      touchesPricing: false,
    };
  }
  return {
    listingRestore: {
      model_3d_glb_url: input.beforeListing?.model_3d_glb_url ?? null,
      model_3d_usdz_url: input.beforeListing?.model_3d_usdz_url ?? null,
      model_3d_poster_url: input.beforeListing?.model_3d_poster_url ?? null,
      gallery_image_urls: input.beforeListing?.gallery_image_urls ?? [],
      cad_asset_lineage_id: input.beforeListing?.cad_asset_lineage_id ?? null,
    },
    addonRestore: null,
    touchesPricing: false,
  };
}

export function planBomApprovalUndo(beforeBomStatus: CadBomStatus): {
  bomStatus: CadBomStatus;
  touchesPricing: boolean;
} {
  return {
    bomStatus: beforeBomStatus === "approved" ? "approved" : "pending",
    touchesPricing: false,
  };
}

/**
 * Attach unambiguous SH / BH / W×D×H fabrication specs onto staged BOM JSON
 * before Katana MRP recipe promotion. Never injects pricing keys.
 */
export function attachBuildSpecsToBom(input: {
  bom: Record<string, unknown> | null | undefined;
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
}): { bom: Record<string, unknown>; specs: KatanaBuildSpecs } {
  const specs = buildKatanaBuildSpecs(input);
  return {
    bom: enrichBomWithBuildSpecs(input.bom, specs),
    specs,
  };
}

/** Queue sort: stale BOMs + pending visuals/BOM first, then newest revision. */
export function sortStagedReviewQueue(
  rows: CadRevisionSnapshot[],
): CadRevisionSnapshot[] {
  const rank = (r: CadRevisionSnapshot) => {
    let score = 0;
    if (r.bomStale) score += 8;
    if (r.visualStatus === "pending") score += 4;
    if (r.bomStatus === "pending") score += 2;
    if (r.visualStatus === "rejected" || r.bomStatus === "rejected") score += 1;
    return score;
  };
  return [...rows].sort((a, b) => {
    const d = rank(b) - rank(a);
    if (d !== 0) return d;
    return b.revision - a.revision;
  });
}
