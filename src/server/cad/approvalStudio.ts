/**
 * PR #47 — Before/After Approval Studio pure helpers.
 * Hard Stand-In block + staged approval (0 Woo writes until PR #48).
 */
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";

export const STAND_IN_FAMILY_KEYS = [
  "bravada_double_chaise",
  "brooklyn_double_chaise",
  "ocean_double_chaise",
  "brooklyn_transitional_single",
  "ocean_loveseat",
  "milan_t_shaped_sofa",
  "bravada_corner_chaise",
] as const;

export type StandInFamilyKey = (typeof STAND_IN_FAMILY_KEYS)[number];

export const APPROVAL_STUDIO_FILTERS = [
  "candidates_ready",
  "remaining_true_geometry",
  "stand_in_blocked",
  "approved",
] as const;

export type ApprovalStudioFilter = (typeof APPROVAL_STUDIO_FILTERS)[number];

export type ApprovalCandidateView = {
  sku: string;
  wooProductId?: number | null;
  familyName: string;
  status: string;
  isStandIn: boolean;
  catalogLwh: [number, number, number];
  measuredLwh: [number, number, number] | null;
  deltaIn: [number, number, number] | null;
  gateAOk: boolean | null;
  gateBOk: boolean | null;
  gateCStatus: "ready_no_key" | "pass" | "warn" | "block" | "not_run" | null;
  beforeObjUrl: string | null;
  afterGlbUrl: string | null;
  posterUrl: string | null;
  contactSheetUrl: string | null;
  previewQrUrl: string | null;
};

export type StageApprovalResult =
  | {
      ok: true;
      status: "approved_staged";
      wooWrites: 0;
      previewQrUrl: string;
    }
  | {
      ok: false;
      blocked: true;
      reason: "stand_in_mesh_blocked" | "gate_a_failed" | "missing_candidate";
      expectedLwh?: [number, number, number];
      measuredLwh?: [number, number, number];
      deltaIn?: [number, number, number];
      wooWrites: 0;
    };

const TOL = FINISHER_V21_CONTRACT.gateA.dimToleranceIn;

export function dimensionDeltaIn(
  catalog: [number, number, number],
  measured: [number, number, number],
): [number, number, number] {
  return [
    measured[0] - catalog[0],
    measured[1] - catalog[1],
    measured[2] - catalog[2],
  ];
}

export function isStandInBlocked(input: {
  isStandIn: boolean;
  catalogLwh: [number, number, number];
  measuredLwh: [number, number, number] | null;
}): boolean {
  if (input.isStandIn) return true;
  if (!input.measuredLwh) return false;
  const d = dimensionDeltaIn(input.catalogLwh, input.measuredLwh);
  return d.some((v) => Math.abs(v) > TOL);
}

export function buildCc3dPreviewUrl(input: {
  productUrl: string;
  engine?: "v2";
}): string {
  try {
    const u = new URL(input.productUrl);
    u.searchParams.set("cc3d_preview", input.engine ?? "v2");
    return u.toString();
  } catch {
    const base = input.productUrl.split("?")[0] ?? input.productUrl;
    return `${base}?cc3d_preview=${input.engine ?? "v2"}`;
  }
}

/**
 * Stage approval ONLY. Never mutates WooCommerce / live `_w3d_model_url`.
 * PR #48 v1.8.12 bridge will cut over later.
 */
export function stageApproveCandidate(input: {
  hasCandidate: boolean;
  isStandIn: boolean;
  catalogLwh: [number, number, number];
  measuredLwh: [number, number, number] | null;
  gateAOk: boolean;
  productUrl: string;
}): StageApprovalResult {
  if (!input.hasCandidate) {
    return { ok: false, blocked: true, reason: "missing_candidate", wooWrites: 0 };
  }
  if (
    isStandInBlocked({
      isStandIn: input.isStandIn,
      catalogLwh: input.catalogLwh,
      measuredLwh: input.measuredLwh,
    })
  ) {
    const measured = input.measuredLwh ?? input.catalogLwh;
    return {
      ok: false,
      blocked: true,
      reason: "stand_in_mesh_blocked",
      expectedLwh: input.catalogLwh,
      measuredLwh: measured,
      deltaIn: dimensionDeltaIn(input.catalogLwh, measured),
      wooWrites: 0,
    };
  }
  if (!input.gateAOk) {
    return { ok: false, blocked: true, reason: "gate_a_failed", wooWrites: 0 };
  }
  return {
    ok: true,
    status: "approved_staged",
    wooWrites: 0,
    previewQrUrl: buildCc3dPreviewUrl({ productUrl: input.productUrl }),
  };
}

export function countApprovalQueue(candidates: ApprovalCandidateView[]): {
  candidatesReady: number;
  remainingTrueGeometry: number;
  standInBlocked: number;
  approved: number;
} {
  let candidatesReady = 0;
  let remainingTrueGeometry = 0;
  let standInBlocked = 0;
  let approved = 0;
  for (const c of candidates) {
    if (c.status === "approved" || c.status === "approved_staged") {
      approved += 1;
      continue;
    }
    if (c.isStandIn || isStandInBlocked(c)) {
      standInBlocked += 1;
      continue;
    }
    if (c.status === "candidate_ready" && c.afterGlbUrl) {
      candidatesReady += 1;
      continue;
    }
    remainingTrueGeometry += 1;
  }
  return {
    candidatesReady,
    remainingTrueGeometry,
    standInBlocked,
    approved,
  };
}
