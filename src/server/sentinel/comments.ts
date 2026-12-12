import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { family_comments } from "@/server/db/schema";
import { writePortalAuditEntry } from "@/server/ecommerce/portal-audit-log";

export async function listOpenFamilyComments(opts?: {
  wooProductId?: number | null;
  familySku?: string | null;
}) {
  const db = getDb();
  const clauses = [isNull(family_comments.resolved_at)];
  if (opts?.wooProductId != null) {
    clauses.push(eq(family_comments.woo_product_id, opts.wooProductId));
  }
  if (opts?.familySku) {
    clauses.push(eq(family_comments.family_sku, opts.familySku));
  }
  return db
    .select()
    .from(family_comments)
    .where(and(...clauses))
    .orderBy(desc(family_comments.created_at))
    .limit(500);
}

export async function addFamilyComment(input: {
  wooProductId?: number | null;
  familySku?: string | null;
  authorName: string;
  authorEmail: string;
  body: string;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const body = input.body.trim();
  if (!body) return { ok: false, error: "Comment body is required." };
  const db = getDb();
  const [row] = await db
    .insert(family_comments)
    .values({
      woo_product_id: input.wooProductId ?? null,
      family_sku: input.familySku ?? null,
      author_name: input.authorName.trim() || input.authorEmail,
      author_email: input.authorEmail.trim().toLowerCase(),
      body,
    })
    .returning({ id: family_comments.id });
  if (!row) return { ok: false, error: "Failed to save comment." };

  await writePortalAuditEntry({
    actor: { email: input.authorEmail, label: input.authorName },
    actionType: "family_comment_add",
    entityType: "family_comment",
    entityId: row.id,
    entitySku: input.familySku ?? null,
    summary: `Added family note on Woo #${input.wooProductId ?? "—"}`,
    beforeState: {},
    afterState: { body },
    undoable: false,
  });

  return { ok: true, id: row.id };
}

export async function resolveFamilyComment(input: {
  commentId: string;
  resolvedByEmail: string;
  resolvedByName: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const [updated] = await db
    .update(family_comments)
    .set({
      resolved_at: new Date(),
      resolved_by: input.resolvedByEmail,
    })
    .where(
      and(
        eq(family_comments.id, input.commentId),
        isNull(family_comments.resolved_at),
      ),
    )
    .returning();
  if (!updated) return { ok: false, error: "Comment not found or already resolved." };

  await writePortalAuditEntry({
    actor: { email: input.resolvedByEmail, label: input.resolvedByName },
    actionType: "family_comment_resolve",
    entityType: "family_comment",
    entityId: input.commentId,
    entitySku: updated.family_sku,
    summary: `Resolved family note on Woo #${updated.woo_product_id ?? "—"}`,
    beforeState: { resolved_at: null },
    afterState: { resolved_at: updated.resolved_at },
    undoable: false,
  });

  return { ok: true };
}
