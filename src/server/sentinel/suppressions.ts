import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sentinel_suppressions } from "@/server/db/schema";
import {
  createPortalAuditBatchId,
  writePortalAuditEntry,
} from "@/server/ecommerce/portal-audit-log";
import { canAcceptCheckCode, isSentinelCheckCode } from "@/server/sentinel/checkCodes";

export async function listActiveSuppressions() {
  const db = getDb();
  return db
    .select()
    .from(sentinel_suppressions)
    .where(isNull(sentinel_suppressions.revoked_at));
}

export function suppressionKey(
  wooProductId: number,
  checkCode: string,
  fingerprint: string,
): string {
  return `${wooProductId}|${checkCode}|${fingerprint}`;
}

export async function acceptSentinelIssue(input: {
  wooProductId: number;
  checkCode: string;
  artifactFingerprint: string;
  reason?: string | null;
  actorEmail: string;
  actorLabel: string;
  familySku?: string | null;
}): Promise<{ ok: true; suppressionId: string; activityLogId: string } | { ok: false; error: string }> {
  if (!isSentinelCheckCode(input.checkCode)) {
    return { ok: false, error: "Unknown check code." };
  }
  if (!canAcceptCheckCode(input.checkCode)) {
    return { ok: false, error: "This check cannot be accepted (hard block)." };
  }

  const audit = await writePortalAuditEntry({
    actor: { email: input.actorEmail, label: input.actorLabel },
    actionType: "sentinel_accept",
    entityType: "sentinel_issue",
    entityId: String(input.wooProductId),
    entitySku: input.familySku ?? null,
    summary: `Accepted Sentinel ${input.checkCode} on Woo #${input.wooProductId}`,
    beforeState: {},
    afterState: {
      wooProductId: input.wooProductId,
      checkCode: input.checkCode,
      artifactFingerprint: input.artifactFingerprint,
      reason: input.reason ?? null,
    },
    undoable: true,
    batchId: createPortalAuditBatchId(),
  });

  const db = getDb();
  const [row] = await db
    .insert(sentinel_suppressions)
    .values({
      woo_product_id: input.wooProductId,
      check_code: input.checkCode,
      artifact_fingerprint: input.artifactFingerprint,
      reason: input.reason ?? null,
      accepted_by_email: input.actorEmail,
      activity_log_id: audit.id,
    })
    .onConflictDoNothing()
    .returning({ id: sentinel_suppressions.id });

  // If unique active conflict, fetch existing.
  if (!row) {
    const existing = await db
      .select({ id: sentinel_suppressions.id })
      .from(sentinel_suppressions)
      .where(
        and(
          eq(sentinel_suppressions.woo_product_id, input.wooProductId),
          eq(sentinel_suppressions.check_code, input.checkCode),
          eq(sentinel_suppressions.artifact_fingerprint, input.artifactFingerprint),
          isNull(sentinel_suppressions.revoked_at),
        ),
      )
      .limit(1);
    if (!existing[0]) return { ok: false, error: "Failed to write suppression." };
    return {
      ok: true,
      suppressionId: existing[0].id,
      activityLogId: audit.id,
    };
  }

  return { ok: true, suppressionId: row.id, activityLogId: audit.id };
}

export async function undoAcceptSuppression(input: {
  suppressionId: string;
  actorEmail: string;
  actorLabel: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(sentinel_suppressions)
    .where(eq(sentinel_suppressions.id, input.suppressionId))
    .limit(1);
  if (!existing) return { ok: false, error: "Suppression not found." };
  if (existing.revoked_at) return { ok: false, error: "Already revoked." };

  await db
    .update(sentinel_suppressions)
    .set({ revoked_at: new Date() })
    .where(eq(sentinel_suppressions.id, input.suppressionId));

  await writePortalAuditEntry({
    actor: { email: input.actorEmail, label: input.actorLabel },
    actionType: "sentinel_undo_accept",
    entityType: "sentinel_suppression",
    entityId: input.suppressionId,
    entitySku: null,
    summary: `Undid Sentinel accept for Woo #${existing.woo_product_id} · ${existing.check_code}`,
    beforeState: {
      suppressionId: existing.id,
      revoked_at: null,
    },
    afterState: { revoked_at: new Date().toISOString() },
    undoable: false,
  });

  return { ok: true };
}

export async function batchAcceptSecondaryCollectionShots(input: {
  actorEmail: string;
  actorLabel: string;
  items: Array<{
    wooProductId: number;
    artifactFingerprint: string;
    familySku?: string | null;
  }>;
}): Promise<{ ok: true; accepted: number; batchId: string } | { ok: false; error: string }> {
  const batchId = createPortalAuditBatchId();
  let accepted = 0;
  for (const item of input.items) {
    const result = await acceptSentinelIssue({
      wooProductId: item.wooProductId,
      checkCode: "shared_secondary_collection_photo",
      artifactFingerprint: item.artifactFingerprint,
      reason: "Batch Accept Secondary Collection Shots",
      actorEmail: input.actorEmail,
      actorLabel: input.actorLabel,
      familySku: item.familySku,
    });
    if (result.ok) accepted += 1;
  }
  await writePortalAuditEntry({
    actor: { email: input.actorEmail, label: input.actorLabel },
    actionType: "sentinel_batch_accept_secondary",
    entityType: "sentinel_suppression",
    entityId: batchId,
    summary: `Batch accepted ${accepted} secondary collection photo shares`,
    beforeState: {},
    afterState: { accepted, itemCount: input.items.length },
    undoable: true,
    batchId,
  });
  return { ok: true, accepted, batchId };
}

/** Revoke all active secondary-collection suppressions created in a batch (best-effort). */
export async function undoBatchAcceptSecondary(input: {
  batchId: string;
  actorEmail: string;
  actorLabel: string;
}): Promise<{ ok: true; revoked: number } | { ok: false; error: string }> {
  const db = getDb();
  const rows = await db
    .select()
    .from(sentinel_suppressions)
    .where(
      and(
        eq(sentinel_suppressions.check_code, "shared_secondary_collection_photo"),
        isNull(sentinel_suppressions.revoked_at),
        sql`${sentinel_suppressions.reason} = 'Batch Accept Secondary Collection Shots'`,
      ),
    );
  let revoked = 0;
  for (const row of rows) {
    await db
      .update(sentinel_suppressions)
      .set({ revoked_at: new Date() })
      .where(eq(sentinel_suppressions.id, row.id));
    revoked += 1;
  }
  await writePortalAuditEntry({
    actor: { email: input.actorEmail, label: input.actorLabel },
    actionType: "sentinel_undo_batch_accept_secondary",
    entityType: "sentinel_suppression",
    entityId: input.batchId,
    summary: `Undid batch accept · revoked ${revoked} secondary suppressions`,
    beforeState: { batchId: input.batchId },
    afterState: { revoked },
    undoable: false,
  });
  return { ok: true, revoked };
}
