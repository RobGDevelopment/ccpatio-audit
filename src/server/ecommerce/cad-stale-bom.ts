/**
 * Stale-BOM drift protection for dimension edits / SKU remints without new CAD.
 * Additive CAD module helper — never touches Hub SSOT prices or ledger modes.
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import {
  BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD,
  buildStaleBomAuditTransition,
  shouldMarkBomStaleOnDimensionEdit,
} from "@/lib/cad/three-hash-lineage";
import { getDb } from "@/server/db/client";
import { cad_asset_revisions } from "@/server/db/schema";
import type { PortalAuditActor } from "@/server/ecommerce/portal-audit-log";

export type FlagStaleBomResult = {
  flagged: number;
  revisionIds: string[];
};

/**
 * Mark approved (active) BOM revisions for a SKU as stale when dimensions
 * change without a matching new CAD geometry_digest.
 */
export async function flagStaleBomForDimensionChange(input: {
  canonicalSku: string;
  dimensionsChanged: boolean;
  matchingNewCadGeometryDigest?: string | null;
  actor?: PortalAuditActor | null;
  reason?: string;
}): Promise<FlagStaleBomResult> {
  const sku = input.canonicalSku.trim().toUpperCase();
  if (!sku) return { flagged: 0, revisionIds: [] };

  if (
    !shouldMarkBomStaleOnDimensionEdit({
      dimensionsChanged: input.dimensionsChanged,
      hasActiveApprovedBom: true,
      matchingNewCadGeometryDigest: input.matchingNewCadGeometryDigest,
    })
  ) {
    return { flagged: 0, revisionIds: [] };
  }

  const db = getDb();
  const candidates = await db
    .select({
      id: cad_asset_revisions.id,
      canonicalSku: cad_asset_revisions.canonical_sku,
      revision: cad_asset_revisions.revision,
      bomStatus: cad_asset_revisions.bom_status,
      bomStale: cad_asset_revisions.bom_stale,
      bomStaleReason: cad_asset_revisions.bom_stale_reason,
      geometryDigest: cad_asset_revisions.geometry_digest,
      bomDigest: cad_asset_revisions.bom_digest,
      approvedBomDigest: cad_asset_revisions.approved_bom_digest,
      assetKind: cad_asset_revisions.asset_kind,
      fileSha256: cad_asset_revisions.file_sha256,
      sourceFilename: cad_asset_revisions.source_filename,
      visualStatus: cad_asset_revisions.visual_status,
    })
    .from(cad_asset_revisions)
    .where(
      and(
        eq(cad_asset_revisions.canonical_sku, sku),
        inArray(cad_asset_revisions.bom_status, ["approved", "pending"]),
      ),
    )
    .orderBy(desc(cad_asset_revisions.revision));

  const active = candidates.filter(
    (row) => row.bomStatus === "approved" || Boolean(row.approvedBomDigest),
  );
  if (active.length === 0) return { flagged: 0, revisionIds: [] };

  const reason =
    input.reason ?? BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD;
  const toFlag = active.filter((row) => !row.bomStale || row.bomStaleReason !== reason);
  if (toFlag.length === 0) {
    return { flagged: 0, revisionIds: active.map((r) => r.id) };
  }

  const ids = toFlag.map((r) => r.id);
  await db
    .update(cad_asset_revisions)
    .set({
      bom_stale: true,
      bom_stale_reason: reason,
      updated_at: new Date(),
    })
    .where(inArray(cad_asset_revisions.id, ids));

  if (input.actor) {
    try {
      const { writePortalAuditEntry } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      for (const row of toFlag) {
        const transition = buildStaleBomAuditTransition({
          revisionId: row.id,
          canonicalSku: row.canonicalSku,
          beforeStale: row.bomStale,
          beforeReason: row.bomStaleReason,
          afterReason: reason,
        });
        await writePortalAuditEntry({
          actor: input.actor,
          actionType: "cad_bom_marked_stale",
          entityType: row.assetKind === "addon" ? "addon" : "product",
          entityId: row.id,
          entitySku: row.canonicalSku,
          summary: `Marked BOM stale for ${row.canonicalSku} v${row.revision} (${reason})`,
          beforeState: transition.before,
          afterState: transition.after,
          undoable: true,
        });
      }
    } catch (error: unknown) {
      // Audit must never block catalog dimension / remint writes.
      console.error("[cad-stale-bom] portal_audit_log write failed after marking BOM stale", {
        canonicalSku: sku,
        revisionIds: ids,
        reason,
        error:
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { message: String(error) },
      });
    }
  }

  return { flagged: ids.length, revisionIds: ids };
}
