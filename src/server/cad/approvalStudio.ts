/**
 * PR #47 — Before/After Approval Studio pure helpers.
 * Hard Stand-In block + staged approval (0 Woo writes until PR #48).
 */
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";
import { STAND_IN_3D_ENTRIES } from "@/server/sentinel/standIns";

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

/** Candidate statuses that may be (re-)staged. Anything else is 409 candidate_not_ready. */
export const STAGE_APPROVABLE_STATUSES = ["candidate_ready", "approved_staged"] as const;

export function isStageApprovableStatus(status: string | null | undefined): boolean {
  return (STAGE_APPROVABLE_STATUSES as readonly string[]).includes(String(status ?? ""));
}

const STAND_IN_FAMILY_SKUS: ReadonlySet<string> = new Set(
  STAND_IN_3D_ENTRIES.map((e) => e.familySku.trim().toUpperCase()),
);

/** Stand-in families are blocked by SKU from the server roster, never by a body flag. */
export function isStandInFamilySku(sku: string): boolean {
  return STAND_IN_FAMILY_SKUS.has(sku.trim().toUpperCase());
}

type Lwh = [number, number, number];

function readLwh(value: unknown): Lwh | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const nums = value.map((v) => (typeof v === "number" ? v : Number.NaN));
  if (!nums.every((n) => Number.isFinite(n))) return null;
  return [nums[0]!, nums[1]!, nums[2]!];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Gate A dimensions from a stored `v2_gate_a_report_json`. Two writers exist:
 *  - TS `evaluateGateA` (hub3dFinisher.ts:785 → pr47/pr48 batch scripts):
 *    `checks.targetLwh` / `checks.measuredLwh`
 *  - Python `qa-assert-glb.py` (`runGateACli` fallback, pr45/pr47 canaries):
 *    `checks.target_lwh` / `checks.measured_lwh`
 * Failure reports written by the batch scripts (`no_cad_source`, download/compile
 * errors) carry no `checks` at all and resolve to nulls.
 */
export function readGateADims(report: unknown): { targetLwh: Lwh | null; measuredLwh: Lwh | null } {
  const checks = asRecord(asRecord(report)?.checks);
  return {
    targetLwh: readLwh(checks?.targetLwh) ?? readLwh(checks?.target_lwh),
    measuredLwh: readLwh(checks?.measuredLwh) ?? readLwh(checks?.measured_lwh),
  };
}

/**
 * Gate C badge from a stored `v2_gate_c_report_json` (Vision3DQAGateReport shape).
 * No writer persists Gate C today (column default `{}`), so live rows stay
 * "ready_no_key" exactly as before; a stored verdict maps to pass / warn / block.
 */
export function gateCStatusFromReport(report: unknown): ApprovalCandidateView["gateCStatus"] {
  const obj = asRecord(report);
  if (!obj || Object.keys(obj).length === 0) return "ready_no_key";
  if (obj.deferred === true || obj.ready === false) return "ready_no_key";
  if (obj.ok === false) return "not_run";
  const verdict = asRecord(obj.result)?.verdict;
  if (verdict === "PASS_READY_FOR_REVIEW") return "pass";
  if (verdict === "WARN_NEEDS_HUMAN_CHECK") return "warn";
  if (verdict === "BLOCK_DEFECT_DETECTED") return "block";
  return "not_run";
}

export type StageApprovalInput = Parameters<typeof stageApproveCandidate>[0];

/**
 * Phase 0 P0.2 — inputs for stageApproveCandidate derived ONLY from the Hub row.
 * Request bodies never supply gateAOk / isStandIn / catalogLwh / measuredLwh / productUrl.
 * Gate A passes only when the stored report says ok === true AND carries both target
 * and measured dims in either writer's key style (an empty or partial report fails
 * closed). The batch scripts set v2_candidate_status = candidate_ready only when the
 * combined gate (Gate A + poster + fixed-accent + Gate B) passed; the stage route
 * checks that status separately (isStageApprovableStatus).
 */
export function deriveServerStageInputs(row: {
  sku: string;
  candidateGlbUrl: string | null;
  gateAReport: unknown;
  productUrl: string | null;
}): StageApprovalInput {
  const report = asRecord(row.gateAReport);
  const { targetLwh: target, measuredLwh: measured } = readGateADims(row.gateAReport);
  return {
    hasCandidate: Boolean(row.candidateGlbUrl && row.candidateGlbUrl.trim()),
    isStandIn: isStandInFamilySku(row.sku),
    catalogLwh: target ?? [0, 0, 0],
    measuredLwh: target ? measured : null,
    gateAOk: report?.ok === true && target !== null && measured !== null,
    productUrl:
      row.productUrl?.trim() || `https://www.ccpatio.com/?sku=${encodeURIComponent(row.sku)}`,
  };
}
