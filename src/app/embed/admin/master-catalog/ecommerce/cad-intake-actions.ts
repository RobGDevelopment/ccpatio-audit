"use server";

/**
 * Staged SketchUp CAD intake — filename mint, SHA-256 duplicate guard,
 * revision bump, dual visual/BOM approval. Never mutates Hub SSOT prices.
 */

import { revalidatePath } from "next/cache";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import {
  CAD_EXTRACTOR_VERSION,
  CAD_STOCK_TABLE_VERSION,
  bomLinesFromExtractedJson,
  bomLinesFromGeometryParts,
  buildKatanaDigestTransition,
  computeBomDigest,
  computeGeometryDigest,
  computeLineDigest,
  type GeometryPartMeasurement,
} from "@/lib/cad/three-hash-lineage";
import { getDb } from "@/server/db/client";
import {
  cad_asset_revisions,
  cad_bom_lines,
  ecommerce_listings,
  ecommerce_storefront_addons,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  decideSketchUpCadMint,
  type BoundingBoxInches,
  type ExistingCadRevisionRef,
} from "@/server/ecommerce/sketchup-filename-minter";
import {
  assertPromotionPreservesHubPricing,
  buildCadAuditEnvelope,
  buildVisualPromotionPatch,
  canApproveBom,
  canApproveVisuals,
  planBomApprovalUndo,
  planVisualApprovalUndo,
  sortStagedReviewQueue,
  type CadRevisionSnapshot,
} from "@/server/ecommerce/cad-staged-intake-pure";
import type { HubSkuRosterEntry } from "@/server/ecommerce/measurement-aware-sku-normalizer";

type PortalSession = NonNullable<Awaited<ReturnType<typeof getPimSession>>> & {
  email: string;
  name?: string | null;
  ghl_role?: string | null;
};

async function resolvePortalSession(
  embedToken?: string | null,
): Promise<PortalSession | null> {
  const session = await getPimSession(embedToken ?? undefined);
  if (!session?.email) return null;
  return session as PortalSession;
}

function requireMerch(session: PortalSession): string | null {
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return "Forbidden: catalog merchandising edit denied.";
  }
  return null;
}

function rowToSnapshot(
  row: typeof cad_asset_revisions.$inferSelect,
): CadRevisionSnapshot {
  return {
    id: row.id,
    canonicalSku: row.canonical_sku,
    assetKind: row.asset_kind,
    revision: row.revision,
    fileSha256: row.file_sha256,
    sourceFilename: row.source_filename,
    daeUrl: row.dae_url,
    glbUrl: row.glb_url,
    usdzUrl: row.usdz_url,
    renderUrls: Array.isArray(row.render_urls) ? row.render_urls : [],
    extractedBomJson: (row.extracted_bom_json as Record<string, unknown> | null) ?? null,
    geometryDigest: row.geometry_digest ?? null,
    bomDigest: row.bom_digest ?? null,
    approvedBomDigest: row.approved_bom_digest ?? null,
    extractorVersion: row.extractor_version ?? null,
    supersedesRevisionId: row.supersedes_revision_id ?? null,
    bomStale: Boolean(row.bom_stale),
    bomStaleReason: row.bom_stale_reason ?? null,
    katanaPushedDigest: row.katana_pushed_digest ?? null,
    katanaReadbackDigest: row.katana_readback_digest ?? null,
    visualStatus: row.visual_status,
    bomStatus: row.bom_status,
    uploadedByEmail: row.uploaded_by_email,
    uploadedByName: row.uploaded_by_name,
    approvedVisualsBy: row.approved_visuals_by,
    approvedBomBy: row.approved_bom_by,
  };
}

function resolveLineageDigests(input: {
  extractedBomJson?: Record<string, unknown> | null;
  geometryParts?: GeometryPartMeasurement[] | null;
}): {
  geometryDigest: string | null;
  bomDigest: string | null;
  lines: ReturnType<typeof bomLinesFromGeometryParts>;
} {
  const parts = input.geometryParts ?? [];
  const linesFromParts = parts.length > 0 ? bomLinesFromGeometryParts(parts) : [];
  const linesFromJson =
    linesFromParts.length === 0
      ? bomLinesFromExtractedJson(input.extractedBomJson)
      : [];
  const lines = linesFromParts.length > 0 ? linesFromParts : linesFromJson;
  const geometryDigest =
    parts.length > 0
      ? computeGeometryDigest(parts)
      : lines.length > 0
        ? computeGeometryDigest(
            lines.map((l) => ({
              partClass: l.partClass,
              longPointIn: l.longPointIn,
              shortPointIn: l.shortPointIn,
              miterDegA: l.miterDegA,
              miterDegB: l.miterDegB,
              stockCode: l.stockCode,
              mirrored: l.handedness === "mirrored",
              nodeName: l.notes,
            })),
          )
        : null;
  const bomDigest =
    lines.length > 0
      ? computeBomDigest({
          lines,
          extractorVersion: CAD_EXTRACTOR_VERSION,
          stockTableVersion: CAD_STOCK_TABLE_VERSION,
        })
      : null;
  return { geometryDigest, bomDigest, lines };
}

async function loadExistingRefs(): Promise<ExistingCadRevisionRef[]> {
  const db = getDb();
  const rows = await db
    .select({
      canonicalSku: cad_asset_revisions.canonical_sku,
      revision: cad_asset_revisions.revision,
      fileSha256: cad_asset_revisions.file_sha256,
    })
    .from(cad_asset_revisions);
  return rows.map((r) => ({
    canonicalSku: r.canonicalSku,
    revision: r.revision,
    fileSha256: r.fileSha256,
  }));
}

async function loadHubRoster(): Promise<HubSkuRosterEntry[]> {
  const db = getDb();
  const mappings = await db
    .select({
      globalSku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
    })
    .from(sku_mappings)
    .limit(5000);
  const aliases = await db
    .select({
      aliasSku: sku_aliases.alias_sku,
      canonicalSku: sku_aliases.canonical_sku,
    })
    .from(sku_aliases)
    .limit(8000);

  const aliasByCanonical = new Map<string, string[]>();
  for (const a of aliases) {
    const key = a.canonicalSku.toUpperCase();
    const list = aliasByCanonical.get(key) ?? [];
    list.push(a.aliasSku.toUpperCase());
    aliasByCanonical.set(key, list);
  }

  return mappings.map((m) => {
    const attrs = (m.attributes ?? {}) as Record<string, unknown>;
    const previous = Array.isArray(attrs.previous_skus)
      ? attrs.previous_skus.filter((s): s is string => typeof s === "string")
      : [];
    const fromAlias = aliasByCanonical.get(m.globalSku.toUpperCase()) ?? [];
    return {
      globalSku: m.globalSku,
      aliases: [...new Set([...fromAlias, ...previous.map((s) => s.toUpperCase())])],
    };
  });
}

export type CadRevisionView = CadRevisionSnapshot & {
  dimMismatchSummary: string | null;
  createdAt: string;
  updatedAt: string;
  sourceSha256: string;
};

export async function listCadAssetRevisionsAction(input?: {
  embedToken?: string | null;
}): Promise<
  { ok: true; revisions: CadRevisionView[] } | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input?.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(cad_asset_revisions)
      .orderBy(desc(cad_asset_revisions.created_at))
      .limit(200);
    const snapshots = sortStagedReviewQueue(rows.map(rowToSnapshot));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      ok: true,
      revisions: snapshots.map((s) => {
        const raw = byId.get(s.id)!;
        return {
          ...s,
          dimMismatchSummary: raw.dim_mismatch_summary,
          createdAt: raw.created_at.toISOString(),
          updatedAt: raw.updated_at.toISOString(),
          sourceSha256: raw.file_sha256,
        };
      }),
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}

/**
 * Stage a SketchUp .dae/.glb after client upload + SHA-256.
 * Rejects malformed filenames and identical-byte duplicates.
 * Never writes Hub pricing columns.
 */
export async function stageCadAssetRevisionAction(input: {
  filename: string;
  fileSha256: string;
  daeUrl?: string | null;
  glbUrl?: string | null;
  usdzUrl?: string | null;
  renderUrls?: string[];
  extractedBomJson?: Record<string, unknown> | null;
  /** Optional Phase A parser measurements for geometry_digest. */
  geometryParts?: GeometryPartMeasurement[] | null;
  boundingBox?: BoundingBoxInches | null;
  embedToken?: string | null;
}): Promise<
  | { ok: true; revision: CadRevisionView; dimMismatchSummary: string | null }
  | { ok: false; error: string; examples?: string[] }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const denied = requireMerch(session);
  if (denied) return { ok: false, error: denied };

  try {
    const existing = await loadExistingRefs();
    const roster = await loadHubRoster();
    const decision = decideSketchUpCadMint({
      filename: input.filename,
      fileSha256: input.fileSha256,
      existing,
      roster,
      boundingBox: input.boundingBox,
    });

    if (decision.action === "reject_malformed") {
      return {
        ok: false,
        error: decision.parse.error,
        examples: decision.parse.examples,
      };
    }
    if (decision.action === "reject_sha_duplicate") {
      return { ok: false, error: decision.message };
    }

    const ext = decision.parse.extension;
    const daeUrl =
      input.daeUrl ?? (ext === "dae" ? input.glbUrl ?? null : null);
    const glbUrl =
      input.glbUrl ?? (ext === "glb" ? input.daeUrl ?? null : null);

    const lineage = resolveLineageDigests({
      extractedBomJson: input.extractedBomJson,
      geometryParts: input.geometryParts,
    });

    const db = getDb();

    // Immutable lineage: new revision supersedes the latest approved BOM revision.
    const [priorApproved] = await db
      .select({ id: cad_asset_revisions.id })
      .from(cad_asset_revisions)
      .where(
        and(
          eq(cad_asset_revisions.canonical_sku, decision.canonicalSku),
          eq(cad_asset_revisions.bom_status, "approved"),
        ),
      )
      .orderBy(desc(cad_asset_revisions.revision))
      .limit(1);

    const [inserted] = await db
      .insert(cad_asset_revisions)
      .values({
        canonical_sku: decision.canonicalSku,
        asset_kind: decision.parse.assetKind,
        revision: decision.revision,
        file_sha256: input.fileSha256.trim().toLowerCase().replace(/^sha256:/i, ""),
        source_filename: decision.parse.sourceFilename,
        dae_url: daeUrl,
        glb_url: glbUrl,
        usdz_url: input.usdzUrl ?? null,
        render_urls: input.renderUrls ?? [],
        extracted_bom_json: input.extractedBomJson ?? null,
        geometry_digest: lineage.geometryDigest,
        bom_digest: lineage.bomDigest,
        extractor_version: lineage.bomDigest ? CAD_EXTRACTOR_VERSION : null,
        stock_table_version: lineage.bomDigest ? CAD_STOCK_TABLE_VERSION : null,
        supersedes_revision_id: priorApproved?.id ?? null,
        bom_stale: false,
        bom_stale_reason: null,
        visual_status: "pending",
        bom_status: "pending",
        uploaded_by_email: session.email,
        uploaded_by_name: session.name ?? null,
        dim_mismatch_summary: decision.dimCheck.summary,
      })
      .returning();

    if (!inserted) return { ok: false, error: "Failed to stage CAD revision." };

    if (lineage.lines.length > 0) {
      await db.insert(cad_bom_lines).values(
        lineage.lines.map((line) => ({
          revision_id: inserted.id,
          canonical_sku: decision.canonicalSku,
          line_order: line.lineOrder,
          part_class: line.partClass,
          stock_code: line.stockCode,
          material_name: line.materialName,
          quantity: String(line.quantity),
          unit: line.unit,
          long_point_in:
            line.longPointIn != null ? String(line.longPointIn) : null,
          short_point_in:
            line.shortPointIn != null ? String(line.shortPointIn) : null,
          miter_deg_a: line.miterDegA != null ? String(line.miterDegA) : null,
          miter_deg_b: line.miterDegB != null ? String(line.miterDegB) : null,
          miter_face: line.miterFace,
          handedness: line.handedness,
          flags_json: line.flags,
          line_digest: computeLineDigest(line),
          notes: line.notes,
          review_required: line.reviewRequired,
        })),
      );
    }

    const snapshot = rowToSnapshot(inserted);
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const actorLabel = resolvePortalActorLabel(session.email, session.name);
    const envelope = buildCadAuditEnvelope({
      action:
        decision.action === "revise_existing"
          ? "cad_revision_staged"
          : "cad_upload_staged",
      revision: snapshot,
      actorName: session.name ?? actorLabel,
      actorEmail: session.email,
      before: {
        cad_asset_revision: null,
        staged_revision_id: inserted.id,
      },
      afterExtra: {
        alias_candidates: decision.aliasCandidates,
        dim_mismatch: decision.dimCheck,
        previous_skus:
          decision.action === "revise_existing" ? decision.previousSkus : [],
        geometry_digest: lineage.geometryDigest,
        bom_digest: lineage.bomDigest,
        bom_line_count: lineage.lines.length,
        supersedes_revision_id: priorApproved?.id ?? null,
      },
    });

    await writePortalAuditEntry({
      actor: { email: session.email, label: actorLabel },
      actionType: envelope.action,
      entityType: decision.parse.assetKind === "addon" ? "addon" : "product",
      entityId: inserted.id,
      entitySku: envelope.entitySku,
      summary: envelope.summary,
      beforeState: envelope.beforeState,
      afterState: envelope.afterState,
      undoable: true,
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      revision: {
        ...snapshot,
        dimMismatchSummary: inserted.dim_mismatch_summary,
        createdAt: inserted.created_at.toISOString(),
        updatedAt: inserted.updated_at.toISOString(),
        sourceSha256: inserted.file_sha256,
      },
      dimMismatchSummary: inserted.dim_mismatch_summary,
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}

/**
 * Approve Visuals — promotes .glb / .usdz / renders onto listing or add-on.
 * Never touches steel_msrp / aluminum_msrp / sale_price / price_delta.
 */
export async function approveCadVisualsAction(input: {
  revisionId: string;
  /**
   * P0-11: CAD renders replace a curated poster / gallery only when this is true.
   * By default they only fill empty curated media.
   */
  replaceCuratedMedia?: boolean;
  embedToken?: string | null;
}): Promise<{ ok: true; revision: CadRevisionView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const denied = requireMerch(session);
  if (denied) return { ok: false, error: denied };

  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(cad_asset_revisions)
      .where(eq(cad_asset_revisions.id, input.revisionId))
      .limit(1);
    if (!row) return { ok: false, error: "CAD revision not found." };

    const snapshot = rowToSnapshot(row);
    const gate = canApproveVisuals(snapshot);
    if (!gate.ok) return { ok: false, error: gate.reason ?? "Cannot approve visuals." };

    // Phase 0 P0.4: read the live (non-archived) row FIRST so a partial revision
    // (DAE-only, no renders) never blanks existing glb / usdz / poster / gallery.
    const listingRows =
      snapshot.assetKind === "addon"
        ? []
        : await db
            .select({
              id: ecommerce_listings.id,
              global_sku: ecommerce_listings.global_sku,
              steel_msrp: ecommerce_listings.steel_msrp,
              aluminum_msrp: ecommerce_listings.aluminum_msrp,
              sale_price: ecommerce_listings.sale_price,
              model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
              model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
              model_3d_poster_url: ecommerce_listings.model_3d_poster_url,
              gallery_image_urls: ecommerce_listings.gallery_image_urls,
              cad_asset_lineage_id: ecommerce_listings.cad_asset_lineage_id,
            })
            .from(ecommerce_listings)
            .where(
              and(
                eq(ecommerce_listings.global_sku, snapshot.canonicalSku),
                isNull(ecommerce_listings.archived_at),
              ),
            )
            .limit(1);
    const listing = listingRows[0];

    const addonRows =
      snapshot.assetKind === "addon"
        ? await db
            .select()
            .from(ecommerce_storefront_addons)
            .where(eq(ecommerce_storefront_addons.addon_sku, snapshot.canonicalSku))
            .limit(1)
        : [];
    const addon = addonRows[0];

    const promo = buildVisualPromotionPatch(
      snapshot,
      listing
        ? {
            model_3d_glb_url: listing.model_3d_glb_url,
            model_3d_usdz_url: listing.model_3d_usdz_url,
            model_3d_poster_url: listing.model_3d_poster_url,
            gallery_image_urls: listing.gallery_image_urls as string[] | null,
          }
        : addon
          ? {
              model_3d_glb_url: addon.model_3d_glb_url,
              model_3d_usdz_url: addon.model_3d_usdz_url,
            }
          : null,
      { replaceCuratedMedia: input.replaceCuratedMedia === true },
    );
    const priceGuard = assertPromotionPreservesHubPricing(
      (promo.listingPatch ?? promo.addonPatch ?? {}) as Record<string, unknown>,
    );
    if (!priceGuard.ok) {
      return {
        ok: false,
        error: `Refusing visual promotion — patch would touch Hub pricing keys: ${priceGuard.violated.join(", ")}`,
      };
    }

    let beforeListing: Record<string, unknown> | null = null;
    let beforeAddon: Record<string, unknown> | null = null;

    if (promo.listingPatch && listing) {
      beforeListing = {
        id: listing.id,
        global_sku: listing.global_sku,
        model_3d_glb_url: listing.model_3d_glb_url,
        model_3d_usdz_url: listing.model_3d_usdz_url,
        model_3d_poster_url: listing.model_3d_poster_url,
        gallery_image_urls: listing.gallery_image_urls,
        cad_asset_lineage_id: listing.cad_asset_lineage_id,
        // Snapshot prices for audit proof — never written back by undo of visuals.
        steel_msrp_ssot: listing.steel_msrp,
        aluminum_msrp_ssot: listing.aluminum_msrp,
        sale_price_ssot: listing.sale_price,
      };
      await db
        .update(ecommerce_listings)
        .set({
          model_3d_glb_url: promo.listingPatch.model_3d_glb_url,
          model_3d_usdz_url: promo.listingPatch.model_3d_usdz_url,
          model_3d_poster_url: promo.listingPatch.model_3d_poster_url,
          gallery_image_urls: promo.listingPatch.gallery_image_urls,
          cad_asset_lineage_id: promo.listingPatch.cad_asset_lineage_id,
          model_3d_uploaded_by: session.email,
          model_3d_updated_at: new Date(),
          updated_at: new Date(),
        })
        .where(eq(ecommerce_listings.id, listing.id));
    }

    if (promo.addonPatch && addon) {
      beforeAddon = {
        addon_sku: addon.addon_sku,
        model_3d_glb_url: addon.model_3d_glb_url,
        model_3d_usdz_url: addon.model_3d_usdz_url,
        cad_asset_lineage_id: addon.cad_asset_lineage_id,
        price_delta_ssot: addon.price_delta,
      };
      await db
        .update(ecommerce_storefront_addons)
        .set({
          model_3d_glb_url: promo.addonPatch.model_3d_glb_url,
          model_3d_usdz_url: promo.addonPatch.model_3d_usdz_url,
          cad_asset_lineage_id: promo.addonPatch.cad_asset_lineage_id,
          updated_at: new Date(),
        })
        .where(eq(ecommerce_storefront_addons.addon_sku, addon.addon_sku));
    }

    const actorLabel = `${session.name ?? session.email}`;
    const [updated] = await db
      .update(cad_asset_revisions)
      .set({
        visual_status: "approved",
        approved_visuals_by: actorLabel,
        updated_at: new Date(),
      })
      .where(eq(cad_asset_revisions.id, row.id))
      .returning();

    const next = rowToSnapshot(updated!);
    const undoPlan = planVisualApprovalUndo({
      assetKind: snapshot.assetKind,
      beforeListing: beforeListing as never,
      beforeAddon: beforeAddon as never,
    });

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const label = resolvePortalActorLabel(session.email, session.name);
    const envelope = buildCadAuditEnvelope({
      action: "cad_visuals_approved",
      revision: next,
      actorName: session.name ?? label,
      actorEmail: session.email,
      before: {
        cad_asset_revision: {
          id: snapshot.id,
          visual_status: snapshot.visualStatus,
        },
        listings: beforeListing ? [beforeListing] : [],
        storefront_addons: beforeAddon ? [beforeAddon] : [],
        visual_undo: undoPlan,
      },
      afterExtra: {
        promotion: promo.listingPatch ?? promo.addonPatch,
        hub_pricing_untouched: true,
      },
    });

    await writePortalAuditEntry({
      actor: { email: session.email, label },
      actionType: envelope.action,
      entityType: snapshot.assetKind === "addon" ? "addon" : "product",
      entityId: next.id,
      entitySku: envelope.entitySku,
      summary: envelope.summary,
      beforeState: envelope.beforeState,
      afterState: envelope.afterState,
      undoable: true,
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      revision: {
        ...next,
        dimMismatchSummary: updated!.dim_mismatch_summary,
        createdAt: updated!.created_at.toISOString(),
        updatedAt: updated!.updated_at.toISOString(),
        sourceSha256: updated!.file_sha256,
      },
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}

/**
 * Approve Cut List / BOM for Katana MRP. Independent of visuals.
 * Digest-bound: requires the reviewed bom_digest; rejects conflicts.
 * Never mutates Hub prices. Approved revisions remain immutable.
 */
export async function approveCadBomAction(input: {
  revisionId: string;
  /** Required — operator-reviewed bom_digest for conflict detection. */
  bomDigest: string;
  embedToken?: string | null;
}): Promise<{ ok: true; revision: CadRevisionView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const denied = requireMerch(session);
  if (denied) return { ok: false, error: denied };

  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(cad_asset_revisions)
      .where(eq(cad_asset_revisions.id, input.revisionId))
      .limit(1);
    if (!row) return { ok: false, error: "CAD revision not found." };

    const [newer] = await db
      .select({ id: cad_asset_revisions.id })
      .from(cad_asset_revisions)
      .where(
        and(
          eq(cad_asset_revisions.canonical_sku, row.canonical_sku),
          gt(cad_asset_revisions.revision, row.revision),
        ),
      )
      .orderBy(desc(cad_asset_revisions.revision))
      .limit(1);

    const snapshot = rowToSnapshot(row);
    const gate = canApproveBom({
      ...snapshot,
      reviewedBomDigest: input.bomDigest,
      supersededByNewerRevision: Boolean(newer),
    });
    if (!gate.ok) {
      return {
        ok: false,
        error: gate.reason ?? "Cannot approve BOM.",
      };
    }

    const actorLabel = `${session.name ?? session.email}`;
    const approvedDigest = (row.bom_digest ?? input.bomDigest).trim().toLowerCase();
    const [updated] = await db
      .update(cad_asset_revisions)
      .set({
        bom_status: "approved",
        approved_bom_by: actorLabel,
        approved_bom_digest: approvedDigest,
        bom_stale: false,
        bom_stale_reason: null,
        updated_at: new Date(),
      })
      .where(eq(cad_asset_revisions.id, row.id))
      .returning();

    const next = rowToSnapshot(updated!);
    const undoPlan = planBomApprovalUndo(snapshot.bomStatus);

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const label = resolvePortalActorLabel(session.email, session.name);
    const envelope = buildCadAuditEnvelope({
      action: "cad_bom_approved",
      revision: next,
      actorName: session.name ?? label,
      actorEmail: session.email,
      before: {
        cad_asset_revision: {
          id: snapshot.id,
          bom_status: snapshot.bomStatus,
          bom_digest: snapshot.bomDigest ?? null,
          approved_bom_digest: snapshot.approvedBomDigest ?? null,
          extracted_bom_json: snapshot.extractedBomJson,
        },
        bom_undo: undoPlan,
      },
      afterExtra: {
        hub_pricing_untouched: true,
        approved_bom_digest: approvedDigest,
      },
    });

    await writePortalAuditEntry({
      actor: { email: session.email, label },
      actionType: envelope.action,
      entityType: snapshot.assetKind === "addon" ? "addon" : "product",
      entityId: next.id,
      entitySku: envelope.entitySku,
      summary: envelope.summary,
      beforeState: envelope.beforeState,
      afterState: envelope.afterState,
      undoable: true,
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      revision: {
        ...next,
        dimMismatchSummary: updated!.dim_mismatch_summary,
        createdAt: updated!.created_at.toISOString(),
        updatedAt: updated!.updated_at.toISOString(),
        sourceSha256: updated!.file_sha256,
      },
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}

/**
 * Record Katana push + read-your-write digests after MRP recipe promotion.
 * Logs before/after in portal_audit_log. Never mutates Hub prices.
 */
export async function recordCadKatanaDigestsAction(input: {
  revisionId: string;
  pushedDigest: string;
  readbackDigest: string;
  embedToken?: string | null;
}): Promise<{ ok: true; revision: CadRevisionView } | { ok: false; error: string }> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const denied = requireMerch(session);
  if (denied) return { ok: false, error: denied };

  const pushed = input.pushedDigest.trim().toLowerCase();
  const readback = input.readbackDigest.trim().toLowerCase();
  if (!pushed || !readback) {
    return { ok: false, error: "Katana pushed and readback digests are required." };
  }

  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(cad_asset_revisions)
      .where(eq(cad_asset_revisions.id, input.revisionId))
      .limit(1);
    if (!row) return { ok: false, error: "CAD revision not found." };

    const before = rowToSnapshot(row);
    const [updated] = await db
      .update(cad_asset_revisions)
      .set({
        katana_pushed_digest: pushed,
        katana_readback_digest: readback,
        updated_at: new Date(),
      })
      .where(eq(cad_asset_revisions.id, row.id))
      .returning();

    const next = rowToSnapshot(updated!);
    const transition = buildKatanaDigestTransition({
      revisionId: row.id,
      canonicalSku: row.canonical_sku,
      beforePushed: before.katanaPushedDigest ?? null,
      beforeReadback: before.katanaReadbackDigest ?? null,
      pushedDigest: pushed,
      readbackDigest: readback,
    });

    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const label = resolvePortalActorLabel(session.email, session.name);
    const envelope = buildCadAuditEnvelope({
      action: "cad_katana_digests_recorded",
      revision: next,
      actorName: session.name ?? label,
      actorEmail: session.email,
      before: transition.before,
      afterExtra: transition.after,
    });

    await writePortalAuditEntry({
      actor: { email: session.email, label },
      actionType: envelope.action,
      entityType: before.assetKind === "addon" ? "addon" : "product",
      entityId: next.id,
      entitySku: envelope.entitySku,
      summary: envelope.summary,
      beforeState: envelope.beforeState,
      afterState: envelope.afterState,
      undoable: false,
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      revision: {
        ...next,
        dimMismatchSummary: updated!.dim_mismatch_summary,
        createdAt: updated!.created_at.toISOString(),
        updatedAt: updated!.updated_at.toISOString(),
        sourceSha256: updated!.file_sha256,
      },
    };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}

/** Preview mint decision client-side before upload (no DB write). */
export async function previewCadFilenameMintAction(input: {
  filename: string;
  fileSha256?: string | null;
  boundingBox?: BoundingBoxInches | null;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      decision: ReturnType<typeof decideSketchUpCadMint>;
    }
  | { ok: false; error: string; examples?: string[] }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const existing = await loadExistingRefs();
    const roster = await loadHubRoster();
    const decision = decideSketchUpCadMint({
      filename: input.filename,
      fileSha256:
        input.fileSha256 && input.fileSha256.trim()
          ? input.fileSha256
          : "0".repeat(64),
      existing,
      roster,
      boundingBox: input.boundingBox,
    });
    if (decision.action === "reject_malformed") {
      return {
        ok: false,
        error: decision.parse.error,
        examples: decision.parse.examples,
      };
    }
    return { ok: true, decision };
  } catch (error: unknown) {
    return { ok: false, error: sanitizePortalActionError(error) };
  }
}
