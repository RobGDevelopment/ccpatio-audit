/**
 * Cryptographic Maker-Checker HITL state machine for ai_staged_actions.
 * Pure TypeScript transitions — Postgres CAS SQL exported for the adapter.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { AiActorContext } from "@/lib/ai/rbac-policy";
import type { SignoffGate } from "@/lib/ai/capabilities";

export type StagedActionStatus =
  | "pending_self_approval"
  | "pending_supervisor_signoff"
  | "approved_for_release"
  | "changes_requested"
  | "committed"
  | "rejected"
  | "expired"
  | "failed";

export type StagedActionRecord = {
  id: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  actionType: string;
  targetSystem: string;
  payloadJson: unknown;
  payloadSha256: string;
  humanDiffSummary: string;
  status: StagedActionStatus;
  requiresSupervisorSignoff: boolean;
  signoffGate: SignoffGate | null;
  assignedSupervisorEmail: string | null;
  fallbackSupervisorEmail: string | null;
  watermarkLocked: boolean;
  expiresAt: Date;
  reviewedByUserId?: string | null;
  reviewedByEmail?: string | null;
  reviewedAt?: Date | null;
  reviewDecision?: string | null;
  reviewNotes?: string | null;
  supervisorPayloadSha256?: string | null;
};

export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      );
    }
    return v;
  });
}

export function sha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function safeEqualSha256(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

export function gateRequiresSignoff(
  actor: AiActorContext,
  gate: SignoffGate | null,
): boolean {
  if (actor.isRootOwner) return false;
  if (!gate) return false;
  return actor.signoffGates.includes(gate);
}

export function buildStagedActionDraft(input: {
  id: string;
  actor: AiActorContext;
  actionType: string;
  targetSystem: string;
  payload: unknown;
  humanDiffSummary: string;
  signoffGate: SignoffGate | null;
  ttlMinutes?: number;
  now?: Date;
}): StagedActionRecord {
  const now = input.now ?? new Date();
  const ttl = input.ttlMinutes ?? 15;
  const payloadJson = input.payload;
  const payloadSha256 = sha256Hex(stableStringify(payloadJson));
  const requires = gateRequiresSignoff(input.actor, input.signoffGate);
  return {
    id: input.id,
    actorUserId: input.actor.userId ?? "",
    actorEmail: input.actor.email,
    actorRole: input.actor.isRootOwner
      ? "root_owner"
      : input.actor.isAiSuperAdmin
        ? "ai_super_admin"
        : "operator",
    actionType: input.actionType,
    targetSystem: input.targetSystem,
    payloadJson,
    payloadSha256,
    humanDiffSummary: input.humanDiffSummary,
    status: requires ? "pending_supervisor_signoff" : "pending_self_approval",
    requiresSupervisorSignoff: requires,
    signoffGate: input.signoffGate,
    assignedSupervisorEmail: requires ? input.actor.supervisorEmail : null,
    fallbackSupervisorEmail: requires
      ? input.actor.fallbackSupervisorEmail
      : null,
    watermarkLocked: requires,
    expiresAt: new Date(now.getTime() + ttl * 60_000),
  };
}

export function isExpired(row: StagedActionRecord, now = new Date()): boolean {
  return row.expiresAt.getTime() < now.getTime();
}

export function canReviewerApprove(input: {
  row: StagedActionRecord;
  reviewer: AiActorContext;
}): { ok: true } | { ok: false; code: "SELF_APPROVAL_FORBIDDEN" | "FORBIDDEN" | "EXPIRED" | "BAD_STATUS" } {
  if (isExpired(input.row)) return { ok: false, code: "EXPIRED" };
  if (input.row.status !== "pending_supervisor_signoff") {
    return { ok: false, code: "BAD_STATUS" };
  }
  if (!input.row.requiresSupervisorSignoff) {
    return { ok: false, code: "BAD_STATUS" };
  }

  const reviewerEmail = input.reviewer.email;
  const isCreator =
    reviewerEmail === input.row.actorEmail ||
    (input.reviewer.userId != null &&
      input.reviewer.userId === input.row.actorUserId);

  if (isCreator && !input.reviewer.isRootOwner) {
    return { ok: false, code: "SELF_APPROVAL_FORBIDDEN" };
  }

  if (input.reviewer.isRootOwner || input.reviewer.isAiSuperAdmin) {
    return { ok: true };
  }

  if (!input.reviewer.canApproveSupervisedWork) {
    return { ok: false, code: "FORBIDDEN" };
  }

  const assigned = input.row.assignedSupervisorEmail;
  const fallback = input.row.fallbackSupervisorEmail;
  if (reviewerEmail === assigned || reviewerEmail === fallback) {
    return { ok: true };
  }
  return { ok: false, code: "FORBIDDEN" };
}

export function applySupervisorDecision(input: {
  row: StagedActionRecord;
  reviewer: AiActorContext;
  decision: "approved_for_release" | "changes_requested";
  reviewNotes?: string;
  /** Supervisor Edit-and-Approve: new creative payload (SSOT already validated). */
  editedPayload?: unknown;
  now?: Date;
}):
  | { ok: true; next: StagedActionRecord }
  | {
      ok: false;
      code: "SELF_APPROVAL_FORBIDDEN" | "FORBIDDEN" | "EXPIRED" | "BAD_STATUS";
    } {
  const gate = canReviewerApprove({
    row: input.row,
    reviewer: input.reviewer,
  });
  if (!gate.ok) return gate;

  const now = input.now ?? new Date();
  let payloadJson = input.row.payloadJson;
  let payloadSha256 = input.row.payloadSha256;
  let supervisorPayloadSha256: string | null = null;
  if (input.editedPayload !== undefined) {
    payloadJson = input.editedPayload;
    payloadSha256 = sha256Hex(stableStringify(payloadJson));
    supervisorPayloadSha256 = payloadSha256;
  }

  if (input.decision === "changes_requested") {
    return {
      ok: true,
      next: {
        ...input.row,
        status: "changes_requested",
        watermarkLocked: true,
        reviewedByUserId: input.reviewer.userId,
        reviewedByEmail: input.reviewer.email,
        reviewedAt: now,
        reviewDecision: "changes_requested",
        reviewNotes: input.reviewNotes ?? null,
        payloadJson,
        payloadSha256,
        supervisorPayloadSha256,
      },
    };
  }

  return {
    ok: true,
    next: {
      ...input.row,
      status: "approved_for_release",
      watermarkLocked: false,
      reviewedByUserId: input.reviewer.userId,
      reviewedByEmail: input.reviewer.email,
      reviewedAt: now,
      reviewDecision: "approved_for_release",
      reviewNotes: input.reviewNotes ?? null,
      payloadJson,
      payloadSha256,
      supervisorPayloadSha256,
    },
  };
}

/**
 * Clean export / GHL dispatch / flipbook publish guard.
 */
export function assertCleanReleaseAllowed(row: StagedActionRecord):
  | { ok: true }
  | { ok: false; code: "SUPERVISOR_SIGNOFF_REQUIRED" | "EXPIRED" | "BAD_STATUS" } {
  if (isExpired(row)) return { ok: false, code: "EXPIRED" };
  if (row.watermarkLocked || row.status === "pending_supervisor_signoff") {
    return { ok: false, code: "SUPERVISOR_SIGNOFF_REQUIRED" };
  }
  if (
    row.status !== "approved_for_release" &&
    row.status !== "pending_self_approval" &&
    row.status !== "committed"
  ) {
    return { ok: false, code: "BAD_STATUS" };
  }
  return { ok: true };
}

export function assertCommitAllowed(input: {
  row: StagedActionRecord;
  actor: AiActorContext;
  payloadSha256: string;
}):
  | { ok: true }
  | {
      ok: false;
      code:
        | "SUPERVISOR_SIGNOFF_REQUIRED"
        | "SELF_APPROVAL_FORBIDDEN"
        | "EXPIRED"
        | "BAD_STATUS"
        | "HASH_MISMATCH"
        | "FORBIDDEN";
    } {
  if (isExpired(input.row)) return { ok: false, code: "EXPIRED" };
  if (!safeEqualSha256(input.row.payloadSha256, input.payloadSha256)) {
    return { ok: false, code: "HASH_MISMATCH" };
  }

  if (input.row.requiresSupervisorSignoff) {
    if (input.row.status !== "approved_for_release") {
      // Creator trying to commit while pending
      if (
        input.actor.email === input.row.actorEmail &&
        !input.actor.isRootOwner
      ) {
        return { ok: false, code: "SELF_APPROVAL_FORBIDDEN" };
      }
      return { ok: false, code: "SUPERVISOR_SIGNOFF_REQUIRED" };
    }
  } else if (input.row.status !== "pending_self_approval") {
    return { ok: false, code: "BAD_STATUS" };
  }

  return { ok: true };
}

/** Postgres CAS commit (no Redis). */
export const COMMIT_STAGED_ACTION_SQL = `
UPDATE ai_staged_actions
SET status = 'committed',
    committed_at = now(),
    watermark_locked = false
WHERE id = $1::uuid
  AND status IN ('pending_self_approval', 'approved_for_release')
  AND expires_at > now()
  AND payload_sha256 = $2
RETURNING *;
`.trim();

export const APPROVE_STAGED_ACTION_SQL = `
UPDATE ai_staged_actions
SET status = 'approved_for_release',
    watermark_locked = false,
    reviewed_by_user_id = $2::uuid,
    reviewed_by_email = $3,
    reviewed_at = now(),
    review_decision = 'approved_for_release',
    review_notes = $4,
    payload_json = COALESCE($5::jsonb, payload_json),
    payload_sha256 = COALESCE($6, payload_sha256),
    supervisor_payload_sha256 = $6
WHERE id = $1::uuid
  AND status = 'pending_supervisor_signoff'
  AND expires_at > now()
RETURNING *;
`.trim();
