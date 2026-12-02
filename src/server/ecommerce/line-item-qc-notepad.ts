/**
 * Line-Item QC Notepad — staff_notes persistence + audit.
 * panel_location = "line_item_qc"; Open ↔ pending, Resolved ↔ completed.
 * No schema changes. Optional sku_mappings.attributes.qc_open_count stamp for list filters.
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sku_mappings, staff_notes } from "@/server/db/schema";
import {
  resolvePortalActorLabel,
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import {
  QC_NOTEPAD_PANEL,
  QC_OPEN_COUNT_ATTR,
  countOpenQcNotes,
  qcStatusToStaff,
  staffStatusToQc,
  type LineItemQcNote,
  type QcNoteStatus,
} from "@/server/ecommerce/line-item-qc-notepad-pure";

export * from "@/server/ecommerce/line-item-qc-notepad-pure";

function mapRow(row: typeof staff_notes.$inferSelect): LineItemQcNote {
  return {
    id: row.id,
    globalSku: row.global_sku,
    body: row.note,
    authorEmail: row.operator_email,
    authorLabel: resolvePortalActorLabel(row.operator_email),
    status: staffStatusToQc(row.status),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listLineItemQcNotes(input: {
  globalSku: string;
  includeResolved?: boolean;
}): Promise<LineItemQcNote[]> {
  const sku = input.globalSku.trim().toUpperCase();
  if (!sku) return [];
  const db = getDb();
  const rows = await db
    .select()
    .from(staff_notes)
    .where(
      and(
        eq(staff_notes.panel_location, QC_NOTEPAD_PANEL),
        eq(staff_notes.global_sku, sku),
      ),
    )
    .orderBy(desc(staff_notes.created_at))
    .limit(100);

  const mapped = rows.map(mapRow);
  if (input.includeResolved === false) {
    return mapped.filter((n) => n.status === "open");
  }
  return mapped;
}

/** SKUs (uppercase) that currently have at least one open QC note. */
export async function listSkusWithOpenQcNotes(limit = 500): Promise<string[]> {
  const db = getDb();
  const rows = await db
    .select({
      sku: staff_notes.global_sku,
    })
    .from(staff_notes)
    .where(
      and(
        eq(staff_notes.panel_location, QC_NOTEPAD_PANEL),
        eq(staff_notes.status, "pending"),
      ),
    )
    .limit(Math.min(Math.max(limit, 1), 2000));
  const set = new Set<string>();
  for (const r of rows) {
    if (r.sku) set.add(r.sku.trim().toUpperCase());
  }
  return [...set];
}

async function stampQcOpenCount(globalSku: string): Promise<number> {
  const sku = globalSku.trim().toUpperCase();
  const notes = await listLineItemQcNotes({ globalSku: sku, includeResolved: true });
  const openCount = countOpenQcNotes(notes);
  const db = getDb();
  const [row] = await db
    .select({ attributes: sku_mappings.attributes })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  if (!row) return openCount;
  const next = {
    ...(row.attributes ?? {}),
    [QC_OPEN_COUNT_ATTR]: openCount,
  };
  await db
    .update(sku_mappings)
    .set({
      attributes: next,
      updated_at: new Date(),
    })
    .where(eq(sku_mappings.global_sku, sku));
  return openCount;
}

export async function addLineItemQcNote(input: {
  globalSku: string;
  body: string;
  actor: PortalAuditActor;
}): Promise<
  | { ok: true; note: LineItemQcNote; openCount: number }
  | { ok: false; error: string }
> {
  const sku = input.globalSku.trim().toUpperCase();
  const body = input.body.trim();
  if (!sku) return { ok: false, error: "SKU is required." };
  if (!body) return { ok: false, error: "Note body is required." };
  if (body.length > 4000) return { ok: false, error: "Note is too long (max 4000 chars)." };

  const email = (input.actor.email ?? "").trim() || "system@ccpatio.com";
  const db = getDb();
  const [inserted] = await db
    .insert(staff_notes)
    .values({
      global_sku: sku,
      panel_location: QC_NOTEPAD_PANEL,
      operator_email: email,
      note: body,
      is_urgent: false,
      status: "pending",
    })
    .returning();

  if (!inserted) return { ok: false, error: "Failed to insert QC note." };

  const note = mapRow(inserted);
  const openCount = await stampQcOpenCount(sku);

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "qc_notepad_note_added",
    entityType: sku.startsWith("FIN-") || sku.startsWith("3P-") ? "product" : "finish",
    entityId: note.id,
    entitySku: sku,
    summary: `QC note added on ${sku}: ${body.slice(0, 80)}${body.length > 80 ? "…" : ""}`,
    beforeState: { staff_notes: [] },
    afterState: {
      staff_notes: [
        {
          id: inserted.id,
          global_sku: sku,
          panel_location: QC_NOTEPAD_PANEL,
          operator_email: email,
          note: body,
          status: "pending",
        },
      ],
      qc_open_count: openCount,
    },
    undoable: true,
  });

  return { ok: true, note, openCount };
}

export async function setLineItemQcNoteStatus(input: {
  noteId: string;
  status: QcNoteStatus;
  actor: PortalAuditActor;
}): Promise<
  | { ok: true; note: LineItemQcNote; openCount: number }
  | { ok: false; error: string }
> {
  const id = input.noteId.trim();
  if (!id) return { ok: false, error: "Note id is required." };

  const db = getDb();
  const [existing] = await db
    .select()
    .from(staff_notes)
    .where(
      and(eq(staff_notes.id, id), eq(staff_notes.panel_location, QC_NOTEPAD_PANEL)),
    )
    .limit(1);
  if (!existing) return { ok: false, error: "QC note not found." };

  const nextStaff = qcStatusToStaff(input.status);
  if (existing.status === nextStaff) {
    const note = mapRow(existing);
    const openCount = await stampQcOpenCount(existing.global_sku ?? "");
    return { ok: true, note, openCount };
  }

  const [updated] = await db
    .update(staff_notes)
    .set({ status: nextStaff, updated_at: new Date() })
    .where(eq(staff_notes.id, id))
    .returning();

  if (!updated) return { ok: false, error: "Failed to update QC note status." };

  const note = mapRow(updated);
  const sku = (updated.global_sku ?? "").trim().toUpperCase();
  const openCount = sku ? await stampQcOpenCount(sku) : 0;

  await writePortalAuditEntry({
    actor: input.actor,
    actionType:
      input.status === "resolved"
        ? "qc_notepad_note_resolved"
        : "qc_notepad_note_reopened",
    entityType: sku.startsWith("FIN-") || sku.startsWith("3P-") ? "product" : "finish",
    entityId: note.id,
    entitySku: sku || null,
    summary: `QC note ${input.status} on ${sku || "—"}`,
    beforeState: {
      staff_notes: [
        {
          id: existing.id,
          global_sku: existing.global_sku,
          panel_location: existing.panel_location,
          operator_email: existing.operator_email,
          note: existing.note,
          status: existing.status,
        },
      ],
    },
    afterState: {
      staff_notes: [
        {
          id: updated.id,
          global_sku: updated.global_sku,
          panel_location: updated.panel_location,
          operator_email: updated.operator_email,
          note: updated.note,
          status: updated.status,
        },
      ],
      qc_open_count: openCount,
    },
    undoable: true,
  });

  return { ok: true, note, openCount };
}

/**
 * Undo restore for qc_notepad_* audits.
 * - Added note: delete the inserted staff_notes row.
 * - Resolved/reopened: restore prior status.
 */
export async function restoreQcNotepadFromAudit(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<void> {
  const db = getDb();
  const beforeNotes = Array.isArray(before.staff_notes)
    ? (before.staff_notes as Array<Record<string, unknown>>)
    : [];
  const afterNotes = Array.isArray(after.staff_notes)
    ? (after.staff_notes as Array<Record<string, unknown>>)
    : [];

  // Add undo: after has the new row, before is empty → delete after ids.
  if (beforeNotes.length === 0 && afterNotes.length > 0) {
    const ids = afterNotes
      .map((n) => (typeof n.id === "string" ? n.id : null))
      .filter((x): x is string => Boolean(x));
    if (ids.length > 0) {
      await db.delete(staff_notes).where(inArray(staff_notes.id, ids));
    }
  } else {
    for (const n of beforeNotes) {
      const id = typeof n.id === "string" ? n.id : null;
      if (!id) continue;
      const status =
        typeof n.status === "string" && n.status
          ? n.status
          : "pending";
      await db
        .update(staff_notes)
        .set({
          status: status as "pending" | "acknowledged" | "completed",
          updated_at: new Date(),
        })
        .where(eq(staff_notes.id, id));
    }
  }

  const skuFrom =
    (afterNotes[0]?.global_sku as string | undefined) ||
    (beforeNotes[0]?.global_sku as string | undefined);
  if (skuFrom) {
    await stampQcOpenCount(String(skuFrom));
  }
}
