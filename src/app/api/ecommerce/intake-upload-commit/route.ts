import { NextResponse } from "next/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { authenticateAssetStudioRequest } from "@/server/assets/asset-studio-auth";
import { getPublicObjectUrl, getStorageObjectInfo } from "@/lib/supabase-storage";
import {
  mergeIntakeListingPatch,
  resolveIntakeCommitTarget,
  type IntakeListingField,
} from "@/server/ecommerce/intake-upload-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function bad(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

type ListingPersistResult =
  | { persisted: true; field: IntakeListingField; listingId: string; auditId: string | null }
  | { persisted: false; reason: string };

/**
 * Persists a committed public intake URL onto the ecommerce_listings SSOT row for `subject`
 * (gallery append or fill-only spec PDF) and writes a Portal audit entry. 3D meshes are NOT
 * persisted here: they promote through /api/assets/commit-upload (scale guard + staged revision).
 */
async function persistIntakeOnListing(input: {
  subject: string;
  field: IntakeListingField;
  url: string;
  actor: string;
}): Promise<ListingPersistResult> {
  const { getDb } = await import("@/server/db/client");
  const { ecommerce_listings } = await import("@/server/db/schema");
  const db = getDb();
  const cols = {
    id: ecommerce_listings.id,
    woo_sku: ecommerce_listings.woo_sku,
    global_sku: ecommerce_listings.global_sku,
    gallery_image_urls: ecommerce_listings.gallery_image_urls,
    storefront_install_pdf_url: ecommerce_listings.storefront_install_pdf_url,
    operator_locked_fields: ecommerce_listings.operator_locked_fields,
  };
  let rows = await db
    .select(cols)
    .from(ecommerce_listings)
    .where(
      and(sql`upper(${ecommerce_listings.woo_sku}) = ${input.subject}`, isNull(ecommerce_listings.archived_at)),
    )
    .limit(2);
  if (rows.length === 0) {
    rows = await db
      .select(cols)
      .from(ecommerce_listings)
      .where(
        and(sql`upper(${ecommerce_listings.global_sku}) = ${input.subject}`, isNull(ecommerce_listings.archived_at)),
      )
      .limit(2);
  }
  if (rows.length === 0) return { persisted: false, reason: `no active listing for ${input.subject}` };
  if (rows.length > 1) return { persisted: false, reason: `ambiguous: several listings match ${input.subject}` };
  const listing = rows[0]!;

  const patch = mergeIntakeListingPatch({
    field: input.field,
    url: input.url,
    currentGallery: listing.gallery_image_urls,
    currentInstallPdfUrl: listing.storefront_install_pdf_url,
    operatorLockedFields: listing.operator_locked_fields,
  });
  if (!patch.changed) return { persisted: false, reason: patch.reason };

  const now = new Date();
  const set =
    patch.field === "gallery_image_urls"
      ? { gallery_image_urls: patch.value as string[], updated_at: now }
      : { storefront_install_pdf_url: patch.value as string, updated_at: now };
  await db.update(ecommerce_listings).set(set).where(eq(ecommerce_listings.id, listing.id));

  let auditId: string | null = null;
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const identity = {
      id: listing.id,
      woo_sku: listing.woo_sku,
      global_sku: listing.global_sku,
    };
    const written = await writePortalAuditEntry({
      actor: { email: null, label: resolvePortalActorLabel(null, input.actor) },
      actionType: "media_uploaded",
      entityType: "listing",
      entityId: listing.id,
      entitySku: listing.global_sku ?? listing.woo_sku,
      summary:
        patch.field === "gallery_image_urls"
          ? `Intake render added to gallery for ${listing.woo_sku ?? listing.global_sku}`
          : `Intake spec PDF set for ${listing.woo_sku ?? listing.global_sku}`,
      beforeState: {
        listings: [{ ...identity, [patch.field]: listing[patch.field] ?? null }],
      },
      afterState: { listings: [{ ...identity, [patch.field]: patch.value }] },
      // The audit undo restores gallery_image_urls; the fill-only spec PDF has no undo key.
      undoable: patch.field === "gallery_image_urls",
    });
    auditId = written.id;
  } catch (error: unknown) {
    console.error("[intake-upload-commit] audit write failed (listing already updated):", error);
  }
  return { persisted: true, field: patch.field, listingId: listing.id, auditId };
}

/**
 * POST /api/ecommerce/intake-upload-commit
 * Verifies the object landed in Storage. Mints a public CDN URL ONLY for public buckets
 * (product-images, product-specs, cad-models; never product-documents). With
 * `attachToListing: true` it persists renders / spec PDFs onto the ecommerce_listings SSOT row.
 * Client supplies sha256 (Web Crypto) for provenance.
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
    return bad(400, "Invalid JSON");
  }

  const auth = await authenticateAssetStudioRequest(request, {
    bodyToken: typeof body.token === "string" ? body.token : null,
  });
  if (!auth.ok) return bad(auth.status, auth.reason);

  const target = resolveIntakeCommitTarget({ bucket: body.bucket, path: body.path });
  if (!target.ok) return bad(target.status, target.reason);
  const bucket = target.bucket;
  const objectPath = String(body.path);
  const sha256 =
    typeof body.sha256 === "string" && /^[a-f0-9]{64}$/i.test(body.sha256) ? body.sha256.toLowerCase() : null;

  try {
    const info = await getStorageObjectInfo(bucket, objectPath);
    if (!info) return bad(404, "Uploaded object not found in storage");
    const cleanUrl = target.publicRead ? getPublicObjectUrl(bucket, objectPath) : null;
    let effectiveSha256 = sha256;
    let effectiveByteSize = info.size ?? null;
    let effectiveContentType = info.contentType ?? null;

    if (target.prefix === "intake/finish/" || target.prefix === "intake/renders/") {
      const { stripPublicImageOnCommit } = await import("@/server/assets/public-image-commit");
      const stripOutcome = await stripPublicImageOnCommit({ bucket, path: objectPath });
      if (!stripOutcome.ok) {
        return bad(stripOutcome.status, stripOutcome.reason);
      }
      if (stripOutcome.kind === "stripped") {
        effectiveSha256 = stripOutcome.sha256Hex;
        effectiveByteSize = stripOutcome.byteSize;
        effectiveContentType = stripOutcome.contentType;
      } else if (stripOutcome.kind === "clean") {
        effectiveSha256 = sha256 ?? stripOutcome.sha256Hex;
        effectiveByteSize = stripOutcome.byteSize;
        effectiveContentType = stripOutcome.contentType ?? effectiveContentType;
      }
    }

    const publicUrl =
      cleanUrl && effectiveSha256
        ? `${cleanUrl}${cleanUrl.includes("?") ? "&" : "?"}v=${effectiveSha256.slice(0, 8)}`
        : cleanUrl;

    let listing: ListingPersistResult | null = null;
    if (body.attachToListing === true) {
      listing =
        cleanUrl && target.listingField
          ? await persistIntakeOnListing({
              subject: target.subject,
              field: target.listingField,
              url: cleanUrl,
              actor: String(auth.actor),
            })
          : { persisted: false, reason: "this intake file type is not persisted onto the listing" };
    }

    return NextResponse.json({
      ok: true,
      bucket,
      path: objectPath,
      publicUrl,
      byteSize: effectiveByteSize,
      contentType: effectiveContentType,
      sha256: effectiveSha256,
      actor: auth.actor,
      listing,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Commit failed";
    return bad(502, message);
  }
}
