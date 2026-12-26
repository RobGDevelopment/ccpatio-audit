import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  extractPreservedSectionalMetaEntries,
  stripSectionalMetaFromMaterialSlots,
} from "@/server/ecommerce/sectional-bundle-pure";
import { authenticateAssetStudioRequest } from "@/server/assets/asset-studio-auth";
import { validateCommitTarget, maxBytesForSlot } from "@/server/assets/presign-policy";
import { authorizeStudioStaffRequest } from "@/server/studio/studio-staff-auth";
import {
  ensureFinishAssetRow,
  resolveFinishSubject,
  resolveListing3dTarget,
  updateFinishAsset,
} from "@/server/assets/finish-assets";
import { getDb } from "@/server/db/client";
import { revalidateShowroomMedia } from "@/server/showroom/revalidate-showroom-media";
import {
  cad_asset_revisions,
  ecommerce_finish_assets,
  ecommerce_listings,
  finished_goods_catalog,
  sku_mappings,
} from "@/server/db/schema";
import {
  getPublicObjectUrl,
  getStorageObjectInfo,
  getSupabaseAdmin,
  getVaultStorage,
} from "@/lib/supabase-storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function bad(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

const FINISH_SLOT_COLUMN = {
  thumb: "swatch_thumb_url",
  texture_2k: "texture_2k_url",
  normal_map: "normal_map_url",
  roughness_map: "roughness_map_url",
} as const;

/** Phase 0 P0.4: geometry slots are CC Patio staff-only; partners keep swatch + poster. */
const STAFF_ONLY_3D_SLOTS = new Set(["glb", "usdz", "dae", "source"]);

function isUniqueViolation(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

type StageGeometryInput = {
  slot: "glb" | "usdz";
  listingId: string;
  globalSku: string;
  path: string;
  publicUrl: string;
  byteSize: number | null;
  sha256Hex: string | null;
  glbBytes: Uint8Array | null;
  liveGlbUrl: string | null;
  liveUsdzUrl: string | null;
  actorEmail: string | null;
  actorLabel: string;
  meshPreview: Record<string, unknown> | null;
};

/**
 * Phase 0 P0.4 — replacing a live .glb/.usdz stages a pending cad_asset_revisions
 * row (GLB + auto-USDZ) instead of overwriting the live listing. Approve Visuals
 * (cad-intake-actions) promotes it. Live listing columns are never written here.
 */
async function stageGeometryRevision(input: StageGeometryInput): Promise<NextResponse> {
  if (!input.sha256Hex) {
    return bad(502, "Could not hash the uploaded object; nothing was staged and live 3D is unchanged.");
  }
  const db = getDb();
  const [duplicate] = await db
    .select({ id: cad_asset_revisions.id, revision: cad_asset_revisions.revision })
    .from(cad_asset_revisions)
    .where(
      and(
        eq(cad_asset_revisions.canonical_sku, input.globalSku),
        eq(cad_asset_revisions.file_sha256, input.sha256Hex),
      ),
    )
    .limit(1);
  if (duplicate) {
    return NextResponse.json(
      {
        ok: false,
        error: "duplicate_revision",
        revisionId: duplicate.id,
        revision: duplicate.revision,
      },
      { status: 409 },
    );
  }
  const [latest] = await db
    .select({ revision: cad_asset_revisions.revision })
    .from(cad_asset_revisions)
    .where(eq(cad_asset_revisions.canonical_sku, input.globalSku))
    .orderBy(desc(cad_asset_revisions.revision))
    .limit(1);
  const nextRevision = (latest?.revision ?? 0) + 1;

  let usdzUrl: string | null = input.slot === "usdz" ? input.publicUrl : null;
  let autoUsdz: { ok: boolean; usdzUrl?: string; usdzSha256?: string; error?: string } | null = null;
  if (input.slot === "glb" && input.glbBytes) {
    try {
      const { convertGlbToUsdz } = await import("@/server/ecommerce/glb-usdz-convert");
      const { harvestedModelStoragePath, sha256HexOfBytes } = await import(
        "@/server/ecommerce/woo-3d-asset-pipeline"
      );
      const { CAD_MODELS_BUCKET, getSupabaseAdmin } = await import("@/lib/supabase-storage");
      const converted = await convertGlbToUsdz(input.glbBytes);
      if (converted.ok) {
        const usdzSha = sha256HexOfBytes(converted.usdz);
        const usdzPath = harvestedModelStoragePath(input.globalSku, "usdz", usdzSha);
        const { error: upErr } = await getSupabaseAdmin()
          .storage.from(CAD_MODELS_BUCKET)
          .upload(usdzPath, converted.usdz, {
            upsert: true,
            contentType: "model/vnd.usdz+zip",
            cacheControl: "31536000",
          });
        if (upErr) {
          autoUsdz = { ok: false, error: upErr.message };
        } else {
          usdzUrl = getPublicObjectUrl(CAD_MODELS_BUCKET, usdzPath);
          autoUsdz = { ok: true, usdzUrl, usdzSha256: usdzSha };
        }
      } else {
        autoUsdz = { ok: false, error: converted.error };
      }
    } catch (err) {
      autoUsdz = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  let inserted: { id: string; revision: number } | undefined;
  try {
    [inserted] = await db
      .insert(cad_asset_revisions)
      .values({
        canonical_sku: input.globalSku,
        asset_kind: "product",
        revision: nextRevision,
        file_sha256: input.sha256Hex,
        source_filename: input.path.split("/").pop() || input.path,
        glb_url: input.slot === "glb" ? input.publicUrl : null,
        usdz_url: usdzUrl,
        render_urls: [],
        visual_status: "pending",
        bom_status: "pending",
        uploaded_by_email: input.actorEmail,
        uploaded_by_name: input.actorLabel,
      })
      .returning({ id: cad_asset_revisions.id, revision: cad_asset_revisions.revision });
  } catch (error: unknown) {
    if (isUniqueViolation(error)) {
      return NextResponse.json({ ok: false, error: "revision_conflict" }, { status: 409 });
    }
    throw error;
  }
  if (!inserted) return bad(502, "Revision insert returned no row; live 3D is unchanged.");

  const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
    "@/server/ecommerce/portal-audit-log"
  );
  const written = await writePortalAuditEntry({
    actor: {
      email: input.actorEmail,
      label: resolvePortalActorLabel(input.actorEmail, input.actorLabel),
    },
    actionType: "cad_revision_staged",
    entityType: "listing",
    entityId: input.listingId,
    entitySku: input.globalSku,
    summary: `Staged ${input.slot === "glb" ? ".glb mesh" : ".usdz mesh"} revision ${inserted.revision} for ${input.globalSku} (live 3D unchanged; Approve Visuals promotes)`,
    beforeState: {
      listings: [
        {
          id: input.listingId,
          global_sku: input.globalSku,
          model_3d_glb_url: input.liveGlbUrl,
          model_3d_usdz_url: input.liveUsdzUrl,
        },
      ],
    },
    afterState: {
      cad_asset_revision: {
        id: inserted.id,
        revision: inserted.revision,
        glb_url: input.slot === "glb" ? input.publicUrl : null,
        usdz_url: usdzUrl,
        visual_status: "pending",
      },
      live_listing_untouched: true,
    },
    undoable: false,
  });

  return NextResponse.json(
    {
      ok: true,
      staged: true,
      liveUntouched: true,
      kind: "product_3d",
      slot: input.slot,
      publicUrl: input.publicUrl,
      byteSize: input.byteSize,
      sha256: input.sha256Hex,
      revisionId: inserted.id,
      revision: inserted.revision,
      listing: null,
      ...(autoUsdz ? { autoUsdz } : {}),
      ...(input.meshPreview ? { meshPreview: input.meshPreview } : {}),
      auditRow: written?.id ? { id: written.id } : "written",
    },
    { status: 202 },
  );
}

/**
 * POST /api/assets/commit-upload
 * Body: { kind, sku?, woo_sku?, slot, bucket, path, byteSize?, token? }
 * Verifies the object really landed in storage, then records its public URL on
 * `ecommerce_finish_assets` (swatches) or `ecommerce_listings` (3D slots).
 *
 * No `product_assets` audit row: its `product_asset_kind` enum has no swatch/3D value and this
 * phase deliberately does not alter that enum (3D lives on `ecommerce_listings`).
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return bad(400, "JSON object body required");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return bad(400, "Invalid JSON body");
  }

  const auth = await authenticateAssetStudioRequest(request, {
    bodyToken: typeof body.token === "string" ? body.token : null,
  });
  if (!auth.ok) return bad(auth.status, auth.reason);

  const target = validateCommitTarget({
    kind: body.kind,
    sku: body.sku,
    woo_sku: body.woo_sku,
    slot: body.slot,
    bucket: body.bucket,
    path: body.path,
  });
  if (!target.ok) return bad(target.status, target.reason);

  // Phase 0 P0.4: geometry slots need a CC Patio staff session (401 none / 403 partner).
  let staffActor: { email: string | null; label: string } | null = null;
  if (target.kind === "product_3d" && STAFF_ONLY_3D_SLOTS.has(target.slot)) {
    if (auth.actor === "primeview_partner") {
      return bad(403, "partner_forbidden: 3D geometry uploads are CC Patio staff-only");
    }
    const staff = await authorizeStudioStaffRequest(request, { requireNamedIdentity: false });
    if (!staff.ok) return bad(staff.status, staff.error);
    staffActor = {
      email: staff.actor.named ? staff.actor.email : null,
      label: staff.actor.label,
    };
  }
  const stageOnly = body.stageOnly === true;

  try {
    const info = await getStorageObjectInfo(target.bucket, target.path);
    if (!info) return bad(404, `Object ${target.bucket}/${target.path} was not found in storage; upload first.`);
    const max = maxBytesForSlot(target.slot);
    if (info.size !== null && info.size > max) {
      return bad(400, `Stored object is ${info.size} bytes, over the ${max} byte limit for ${target.slot}`);
    }
    let byteSize = info.size ?? (typeof body.byteSize === "number" ? Math.trunc(body.byteSize) : null);
    const publicUrl = getPublicObjectUrl(target.bucket, target.path);

    // Real crypto sha256 of the landed object — never placeholder hashes.
    let sha256Hex: string | null = null;
    let downloadedBytes: Uint8Array | null = null;
    try {
      const downloaded = await getVaultStorage().download(target.bucket, target.path);
      downloadedBytes = downloaded.bytes;
      sha256Hex = createHash("sha256").update(downloaded.bytes).digest("hex");
    } catch {
      sha256Hex = null;
      downloadedBytes = null;
    }

    // Phase 5.1: `cad-models` is a PUBLIC bucket — photographer image masters
    // (JPEG / PNG / WebP) must never keep camera EXIF / XMP / IPTC / GPS. Strip
    // server-side (auto-orient, full pixel size, no downscale) and overwrite the
    // object before anything references it. Non-images (.glb / .usdz) are untouched.
    // Stage 4 (R3): fail closed — an image master we could not download (so could not
    // inspect or strip) is removed instead of being registered with its GPS intact.
    if (
      target.kind === "product_3d" &&
      target.bucket === "cad-models" &&
      !downloadedBytes &&
      /\.(jpe?g|png|webp)$/i.test(target.path)
    ) {
      await getVaultStorage()
        .remove(target.bucket, target.path)
        .catch(() => undefined);
      return bad(
        502,
        "Could not check this photo for camera location data, so it was not saved. Please try again.",
      );
    }
    if (target.kind === "product_3d" && target.bucket === "cad-models" && downloadedBytes) {
      const { stripImageMasterMetadata } = await import("@/server/assets/image-master-strip");
      let stripped: Awaited<ReturnType<typeof stripImageMasterMetadata>>;
      try {
        stripped = await stripImageMasterMetadata(downloadedBytes);
      } catch {
        await getVaultStorage()
          .remove(target.bucket, target.path)
          .catch(() => undefined);
        return bad(
          422,
          "Could not read this photo to remove its camera location data, so it was not saved. Export a fresh JPEG, PNG or WebP and try again.",
        );
      }
      if (stripped.kind === "stripped") {
        const { error: rewriteError } = await getSupabaseAdmin()
          .storage.from(target.bucket)
          .upload(target.path, stripped.bytes, {
            upsert: true,
            contentType: stripped.contentType,
          });
        if (rewriteError) {
          await getVaultStorage()
            .remove(target.bucket, target.path)
            .catch(() => undefined);
          return bad(
            502,
            "Could not save the photo after removing its camera location data, so it was not saved. Please try again.",
          );
        }
        downloadedBytes = new Uint8Array(stripped.bytes);
        sha256Hex = createHash("sha256").update(stripped.bytes).digest("hex");
        byteSize = stripped.bytes.byteLength;
      }
    }

    if (target.kind === "finish_swatch") {
      const { stripPublicImageOnCommit } = await import("@/server/assets/public-image-commit");
      const stripOutcome = await stripPublicImageOnCommit({
        bucket: target.bucket,
        path: target.path,
        bytes: downloadedBytes,
      });
      if (!stripOutcome.ok) {
        return bad(stripOutcome.status, stripOutcome.reason);
      }
      downloadedBytes = stripOutcome.bytes;
      sha256Hex = stripOutcome.sha256Hex;
      byteSize = stripOutcome.byteSize;

      const subject = await resolveFinishSubject(String(body.sku));
      if (!subject) return bad(404, `Unknown finish SKU ${String(body.sku)}`);
      if (!subject.registered) await ensureFinishAssetRow(subject);

      const column = FINISH_SLOT_COLUMN[target.slot as keyof typeof FINISH_SLOT_COLUMN];
      const verified = target.slot === "thumb" || target.slot === "texture_2k";

      const db = getDb();
      const [prevAsset] = await db
        .select({
          sku: ecommerce_finish_assets.sku,
          display_name: ecommerce_finish_assets.display_name,
          texture_2k_url: ecommerce_finish_assets.texture_2k_url,
          swatch_thumb_url: ecommerce_finish_assets.swatch_thumb_url,
          texture_sha256: ecommerce_finish_assets.texture_sha256,
          quality_status: ecommerce_finish_assets.quality_status,
        })
        .from(ecommerce_finish_assets)
        .where(eq(ecommerce_finish_assets.sku, subject.sku))
        .limit(1);

      const row = await updateFinishAsset(subject.sku, {
        [column]: publicUrl,
        uploaded_by: auth.actor,
        ...(verified ? { quality_status: "photoshoot_verified" as const } : {}),
        ...(sha256Hex && verified ? { texture_sha256: sha256Hex } : {}),
      });
      if (!row) return bad(404, `Finish asset ${subject.sku} disappeared during commit`);
      if (verified) revalidateShowroomMedia();

      let auditRow: string | { id: string } = "skipped: non-verified finish slot";
      if (verified) {
        const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
          "@/server/ecommerce/portal-audit-log"
        );
        // First-upload before-state must still encode "no prior URL" so undo clears fields
        // instead of no-opping on an empty finish_assets array.
        const beforeThumb = prevAsset?.swatch_thumb_url ?? null;
        const beforeTexture = prevAsset?.texture_2k_url ?? null;
        const beforeAsset = prevAsset
          ? {
              ...prevAsset,
              // Audit synonym for undo — maps back to texture_2k_url / thumb in restoreFinishAssets.
              swatch_url: beforeTexture ?? beforeThumb,
            }
          : {
              sku: subject.sku,
              display_name: null,
              texture_2k_url: null,
              swatch_thumb_url: null,
              swatch_url: null,
              texture_sha256: null,
              quality_status: null,
            };
        const afterTexture =
          column === "texture_2k_url"
            ? publicUrl
            : (row.texture_2k_url ?? beforeTexture ?? null);
        const afterThumb =
          column === "swatch_thumb_url"
            ? publicUrl
            : (row.swatch_thumb_url ?? beforeThumb ?? null);
        const afterAsset = {
          sku: subject.sku,
          display_name: row.display_name ?? beforeAsset.display_name ?? null,
          texture_2k_url: afterTexture,
          swatch_thumb_url: afterThumb,
          swatch_url: afterTexture ?? afterThumb,
          texture_sha256: sha256Hex ?? beforeAsset.texture_sha256 ?? null,
          quality_status: verified
            ? ("photoshoot_verified" as const)
            : (row.quality_status ?? beforeAsset.quality_status ?? null),
        };
        const written = await writePortalAuditEntry({
          actor: {
            email: null,
            label: resolvePortalActorLabel(null, String(auth.actor)),
          },
          actionType: "media_uploaded",
          entityType: "finish",
          entityId: subject.sku,
          entitySku: subject.sku,
          summary: `Replaced finish ${target.slot} for ${subject.sku} (Hub + studio; Woo cache-bust ready)`,
          beforeState: {
            finish_assets: [beforeAsset],
            propagation: {
              hub_ssot: true,
              showroom_revalidated: verified,
              woo_cache_bust_ready: true,
              ledger_mode_flips: false,
            },
          },
          afterState: {
            finish_assets: [afterAsset],
            propagation: {
              hub_ssot: true,
              showroom_revalidated: verified,
              woo_cache_bust_ready: true,
              ledger_mode_flips: false,
            },
          },
          undoable: true,
        });
        auditRow = written?.id ? { id: written.id } : "written";
      }

      return NextResponse.json({
        ok: true,
        kind: target.kind,
        slot: target.slot,
        publicUrl,
        byteSize,
        sha256: sha256Hex,
        asset: row,
        auditRow,
      });
    }

    // CAD cut-list .dae and raw .obj/.mtl /source/ archival: vault bytes only — no ecommerce_listings column write.
    if (target.slot === "dae" || target.slot === "source") {
      return NextResponse.json({
        ok: true,
        kind: target.kind,
        slot: target.slot,
        publicUrl,
        byteSize,
        sha256: sha256Hex,
        listing: null,
        auditRow: `skipped: ${target.slot} vault upload does not mutate listings`,
      });
    }

    const listing = await resolveListing3dTarget({
      woo_sku: typeof body.woo_sku === "string" ? body.woo_sku : null,
      sku: typeof body.sku === "string" ? body.sku : null,
    });
    if (!listing.ok) return bad(listing.status, listing.reason);

    const db = getDb();
    const forceConfirm = body.forceConfirm === true || body.force_confirm === true;

    /** Mesh preview for .glb commits — freight dims never written from mesh bounds. */
    let meshPreview: {
      severity: string;
      reason: string | null;
      boundsMeters: [number, number, number] | null;
      freightSafe: true;
    } | null = null;

    if (target.slot === "glb" && !downloadedBytes) {
      return bad(502, "Could not read the uploaded .glb back from storage to verify it. Nothing was written.");
    }

    if (target.slot === "glb" && downloadedBytes) {
      const { inspectGlbBytes, validateMeshScaleAgainstDisplayDims } = await import(
        "@/lib/intake/glb-mesh-inspect"
      );
      const inspect = inspectGlbBytes(downloadedBytes);
      if (!inspect.valid) {
        return bad(
          422,
          `Invalid .glb (${inspect.reason ?? "unreadable"}). Nothing was written; live 3D is unchanged.`,
        );
      }
      const displayDims =
        body.displayDimsInches &&
        typeof body.displayDimsInches === "object" &&
        !Array.isArray(body.displayDimsInches)
          ? (body.displayDimsInches as {
              widthIn?: number | null;
              depthIn?: number | null;
              heightIn?: number | null;
            })
          : null;
      const scale = validateMeshScaleAgainstDisplayDims({
        boundsMeters: inspect.boundsMeters ?? null,
        unitsLookOdd: inspect.unitsLookOdd,
        displayDimsInches: displayDims,
      });
      meshPreview = {
        severity: scale.severity,
        reason: scale.reason,
        boundsMeters: scale.boundsMeters,
        freightSafe: true,
      };

      if (scale.severity === "reject" && !forceConfirm) {
        const [prior] = await db
          .select({
            glb: ecommerce_listings.model_3d_glb_url,
            usdz: ecommerce_listings.model_3d_usdz_url,
          })
          .from(ecommerce_listings)
          .where(eq(ecommerce_listings.id, listing.id))
          .limit(1);
        if (prior?.glb) {
          return bad(
            409,
            `Mesh scale rejected (${scale.reason ?? "scale_reject"}). Prior .glb/.usdz URLs kept. Re-export in meters or pass forceConfirm after operator review.`,
          );
        }
      }
    }

    const [prevListing] = await db
      .select({
        id: ecommerce_listings.id,
        woo_sku: ecommerce_listings.woo_sku,
        global_sku: ecommerce_listings.global_sku,
        model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
        model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
        model_3d_poster_url: ecommerce_listings.model_3d_poster_url,
      })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.id, listing.id))
      .limit(1);

    // Phase 0 P0.4 — stageOnly: CadIntakeStudio stages the revision itself via
    // stageCadAssetRevisionAction, so commit only verifies the landed bytes.
    if (stageOnly && (target.slot === "glb" || target.slot === "usdz")) {
      return NextResponse.json({
        ok: true,
        kind: target.kind,
        slot: target.slot,
        publicUrl,
        byteSize,
        sha256: sha256Hex,
        listing: null,
        staged: false,
        stageOnly: true,
        ...(meshPreview ? { meshPreview } : {}),
        auditRow: "skipped: stageOnly verifies bytes; the caller stages the CAD revision",
      });
    }

    // Phase 0 P0.4 — replacing a live .glb/.usdz never overwrites live: stage a
    // pending revision instead. An empty slot (first attach) still writes below.
    const liveGlbUrl = prevListing?.model_3d_glb_url ?? null;
    const liveUsdzUrl = prevListing?.model_3d_usdz_url ?? null;
    if (
      (target.slot === "glb" && liveGlbUrl) ||
      (target.slot === "usdz" && liveUsdzUrl)
    ) {
      return stageGeometryRevision({
        slot: target.slot === "glb" ? "glb" : "usdz",
        listingId: listing.id,
        globalSku: listing.global_sku,
        path: target.path,
        publicUrl,
        byteSize,
        sha256Hex,
        glbBytes: target.slot === "glb" ? downloadedBytes : null,
        liveGlbUrl,
        liveUsdzUrl,
        actorEmail: staffActor?.email ?? null,
        actorLabel: staffActor?.label ?? String(auth.actor),
        meshPreview,
      });
    }

    const now = new Date();
    const set: Partial<typeof ecommerce_listings.$inferInsert> = {
      model_3d_uploaded_by: auth.actor,
      model_3d_updated_at: now,
    };
    if (target.slot === "glb") {
      set.model_3d_glb_url = publicUrl;
      set.model_3d_file_size = byteSize;
    } else if (target.slot === "usdz") {
      set.model_3d_usdz_url = publicUrl;
    } else {
      set.model_3d_poster_url = publicUrl;
    }
    const [row] = await db
      .update(ecommerce_listings)
      .set(set)
      .where(eq(ecommerce_listings.id, listing.id))
      .returning({
        id: ecommerce_listings.id,
        woo_sku: ecommerce_listings.woo_sku,
        global_sku: ecommerce_listings.global_sku,
        model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
        model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
        model_3d_poster_url: ecommerce_listings.model_3d_poster_url,
        model_3d_file_size: ecommerce_listings.model_3d_file_size,
        model_3d_uploaded_by: ecommerce_listings.model_3d_uploaded_by,
        model_3d_updated_at: ecommerce_listings.model_3d_updated_at,
      });
    if (!row) return bad(404, "Listing disappeared during commit");

    // Poster commits also write Hub SSOT catalog.image_url so Hub vs Woo Primary Image
    // and catalog thumbs stay aligned with the staged replace (no schema change).
    let catalogImageBefore: string | null = null;
    if (target.slot === "poster" && row.global_sku) {
      const [prevCatalog] = await db
        .select({ image_url: finished_goods_catalog.image_url })
        .from(finished_goods_catalog)
        .where(eq(finished_goods_catalog.global_sku, row.global_sku))
        .limit(1);
      catalogImageBefore = prevCatalog?.image_url ?? null;
      await db
        .insert(finished_goods_catalog)
        .values({
          global_sku: row.global_sku,
          image_url: publicUrl,
          updated_at: now,
          updated_by: String(auth.actor),
        })
        .onConflictDoUpdate({
          target: finished_goods_catalog.global_sku,
          set: {
            image_url: publicUrl,
            updated_at: now,
            updated_by: String(auth.actor),
          },
        });
      revalidateShowroomMedia();
    }

    let listingAuditRow: string | { id: string } = "pending";
    if (target.slot === "poster" || target.slot === "glb" || target.slot === "usdz") {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      const slotLabel =
        target.slot === "poster"
          ? "product poster"
          : target.slot === "glb"
            ? ".glb mesh"
            : ".usdz mesh";
      const beforeListing = {
        id: prevListing?.id ?? row.id,
        woo_sku: prevListing?.woo_sku ?? row.woo_sku,
        global_sku: prevListing?.global_sku ?? row.global_sku,
        model_3d_poster_url: prevListing?.model_3d_poster_url ?? null,
        model_3d_glb_url: prevListing?.model_3d_glb_url ?? null,
        model_3d_usdz_url: prevListing?.model_3d_usdz_url ?? null,
        ...(target.slot === "poster"
          ? { catalog_image_url: catalogImageBefore }
          : {}),
      };
      const afterListing = {
        id: row.id,
        woo_sku: row.woo_sku,
        global_sku: row.global_sku,
        model_3d_poster_url:
          target.slot === "poster" ? publicUrl : row.model_3d_poster_url,
        model_3d_glb_url: target.slot === "glb" ? publicUrl : row.model_3d_glb_url,
        model_3d_usdz_url: target.slot === "usdz" ? publicUrl : row.model_3d_usdz_url,
        ...(target.slot === "poster" ? { catalog_image_url: publicUrl } : {}),
      };
      const written = await writePortalAuditEntry({
        actor: {
          email: null,
          label: resolvePortalActorLabel(null, String(auth.actor)),
        },
        actionType: "media_uploaded",
        entityType: "listing",
        entityId: row.id,
        entitySku: row.global_sku ?? row.woo_sku,
        summary: `Replaced ${slotLabel} for ${row.woo_sku ?? row.global_sku}`,
        beforeState: { listings: [beforeListing] },
        afterState: { listings: [afterListing] },
        undoable: true,
      });
      listingAuditRow = { id: written.id };
    }

    if (sha256Hex && (target.slot === "glb" || target.slot === "usdz")) {
      const [mapping] = await db
        .select({ attributes: sku_mappings.attributes, version: sku_mappings.version })
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, listing.global_sku))
        .limit(1);
      if (mapping) {
        const prev = (mapping.attributes as Record<string, unknown> | null) ?? {};
        const digestKey =
          target.slot === "glb" ? "model_3d_glb_sha256" : "model_3d_usdz_sha256";
        await db
          .update(sku_mappings)
          .set({
            attributes: { ...prev, [digestKey]: sha256Hex },
            updated_at: now,
            version: (mapping.version ?? 0) + 1,
          })
          .where(eq(sku_mappings.global_sku, listing.global_sku));
      }
    }

    // Auto-convert .GLB → paired .USDZ whenever a new GLB lands in 3D & Gallery Studio.
    let autoUsdz: {
      ok: boolean;
      usdzUrl?: string;
      usdzSha256?: string;
      error?: string;
    } | null = null;
    if (target.slot === "glb" && sha256Hex) {
      try {
        const { convertGlbToUsdz } = await import("@/server/ecommerce/glb-usdz-convert");
        const {
          harvestedModelStoragePath,
          sha256HexOfBytes,
          mapMeshNamesToMaterialSlots,
          mergeMaterialSlots,
          buildUsdzPairingMeta,
        } = await import("@/server/ecommerce/woo-3d-asset-pipeline");
        const { CAD_MODELS_BUCKET, getSupabaseAdmin } = await import(
          "@/lib/supabase-storage"
        );
        const downloaded = await getVaultStorage().download(target.bucket, target.path);
        const converted = await convertGlbToUsdz(downloaded.bytes);
        if (converted.ok) {
          const usdzSha = sha256HexOfBytes(converted.usdz);
          const usdzPath = harvestedModelStoragePath(
            listing.global_sku,
            "usdz",
            usdzSha,
          );
          const { error: upErr } = await getSupabaseAdmin()
            .storage.from(CAD_MODELS_BUCKET)
            .upload(usdzPath, converted.usdz, {
              upsert: true,
              contentType: "model/vnd.usdz+zip",
              cacheControl: "31536000",
            });
          if (upErr) {
            autoUsdz = { ok: false, error: upErr.message };
          } else {
            const usdzUrl = getPublicObjectUrl(CAD_MODELS_BUCKET, usdzPath);
            // Prefer existing Hub slot bindings; fill gaps from GLB mesh/material names.
            const [fresh] = await db
              .select({ slots: ecommerce_listings.model_3d_material_slots })
              .from(ecommerce_listings)
              .where(eq(ecommerce_listings.id, listing.id))
              .limit(1);
            const preservedSectional = extractPreservedSectionalMetaEntries(
              fresh?.slots,
            );
            const priorSlots = stripSectionalMetaFromMaterialSlots<{
              slot: string;
              mesh_name?: string | null;
            }>(fresh?.slots);
            const harvested = mapMeshNamesToMaterialSlots(
              converted.inspect.allNames ?? [],
            );
            const merged = mergeMaterialSlots(priorSlots, harvested);
            const [updatedListing] = await db
              .update(ecommerce_listings)
              .set({
                model_3d_usdz_url: usdzUrl,
                model_3d_material_slots: [
                  ...merged.map(({ slot, mesh_name }) => ({
                    slot,
                    mesh_name,
                  })),
                  ...preservedSectional,
                ],
                model_3d_updated_at: new Date(),
              })
              .where(eq(ecommerce_listings.id, listing.id))
              .returning({
                id: ecommerce_listings.id,
                woo_sku: ecommerce_listings.woo_sku,
                global_sku: ecommerce_listings.global_sku,
                model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
                model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
                model_3d_poster_url: ecommerce_listings.model_3d_poster_url,
                model_3d_file_size: ecommerce_listings.model_3d_file_size,
                model_3d_uploaded_by: ecommerce_listings.model_3d_uploaded_by,
                model_3d_updated_at: ecommerce_listings.model_3d_updated_at,
              });
            const pairing = buildUsdzPairingMeta({
              glbSha256: sha256Hex,
              glbByteSize: byteSize ?? downloaded.bytes.byteLength,
              usdzBytes: converted.usdz,
              usdzUrl,
              boundsMeters: converted.inspect.boundsMeters ?? null,
              unitsLookOdd: converted.inspect.unitsLookOdd,
            });
            const [mapping2] = await db
              .select({
                attributes: sku_mappings.attributes,
                version: sku_mappings.version,
              })
              .from(sku_mappings)
              .where(eq(sku_mappings.global_sku, listing.global_sku))
              .limit(1);
            if (mapping2) {
              const prev = (mapping2.attributes as Record<string, unknown> | null) ?? {};
              await db
                .update(sku_mappings)
                .set({
                  attributes: {
                    ...prev,
                    model_3d_glb_sha256: sha256Hex,
                    model_3d_usdz_sha256: usdzSha,
                    model_3d_usdz_pairing: pairing,
                  },
                  updated_at: new Date(),
                  version: (mapping2.version ?? 0) + 1,
                })
                .where(eq(sku_mappings.global_sku, listing.global_sku));
            }
            autoUsdz = { ok: true, usdzUrl, usdzSha256: usdzSha };
            if (updatedListing) {
              Object.assign(row, updatedListing);
            }
          }
        } else {
          autoUsdz = { ok: false, error: converted.error };
        }
      } catch (err) {
        autoUsdz = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return NextResponse.json({
      ok: true,
      kind: target.kind,
      slot: target.slot,
      publicUrl,
      byteSize,
      sha256: sha256Hex,
      listing: row,
      ...(autoUsdz ? { autoUsdz } : {}),
      ...(meshPreview ? { meshPreview } : {}),
      auditRow: listingAuditRow,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Commit failed";
    return bad(502, message);
  }
}
