import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { ANGLE_SLOTS, type AngleSlot, type CaptureTarget } from "@/lib/camera/quality-thresholds";
import { buildVersionedImagePath, HEIC_UNSUPPORTED_MESSAGE } from "@/lib/image-upload";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";
import { createSignedUploadUrlUpsert } from "@/lib/supabase-storage";
import {
  PHOTO_INTAKE_BUCKET,
  PHOTO_MAX_BYTES,
  stagingKeyFor,
} from "@/server/assets/photo-pipeline";
import { getDb } from "@/server/db/client";
import { sku_mappings } from "@/server/db/schema";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isValidClientUuid,
  isValidWooOrderId,
  mobileDeliveryPilotEnabled,
  proofStoragePathFor,
} from "@/server/orders/mobile-order-ops-service";
import { KIND_POLICY, planAssetUpload } from "@/server/pim/asset-vault";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BODY_BYTES = 4096;
const SIGNED_UPLOAD_EXPIRES_IN_SEC = 7200;

const ALLOWED_MIME_EXT: Record<string, "jpg" | "png" | "webp"> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

/**
 * Reads the small JSON body as text without buffering an oversized upload: a declared
 * `content-length` above the cap is never read (explicit null/blank guard, §9.1 item 6).
 */
async function readBoundedText(request: Request): Promise<{ text: string; oversized: boolean }> {
  const declared = request.headers.get("content-length");
  const declaredLen = declared !== null && declared.trim() !== "" ? Number(declared) : Number.NaN;
  if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_BODY_BYTES) {
    return { text: "", oversized: true };
  }
  try {
    const text = await request.text();
    return { text, oversized: Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES };
  } catch {
    return { text: "", oversized: false };
  }
}

type ExtendedCaptureTarget = CaptureTarget | "proof";

function isCaptureTarget(value: unknown): value is ExtendedCaptureTarget {
  return (
    value === "floor_stock" ||
    value === "gallery_slot" ||
    value === "swatch" ||
    value === "proof"
  );
}

function peekIsProofTarget(rawText: string, oversized: boolean): boolean {
  if (oversized || !rawText) return false;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    return Boolean(
      parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).target === "proof",
    );
  } catch {
    return false;
  }
}

function isAngleSlot(value: unknown): value is AngleSlot {
  return typeof value === "string" && (ANGLE_SLOTS as readonly string[]).includes(value);
}

export async function POST(request: Request): Promise<Response> {
  // Read the bounded JSON text first, then run auth BEFORE validation
  // so unauthenticated callers always get 401 and external partners always get 403.
  const { text: rawText, oversized } = await readBoundedText(request);

  const requiredFeature = peekIsProofTarget(rawText, oversized) ? "orders_delivery" : "capture";
  const auth = await requireMobileStaff("/api/m/photos/sign", { requiredFeature });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  if (oversized) {
    return jsonResponse(
      { ok: false, error: "payload_too_large", message: M_COPY.captureRequestTooLarge },
      413,
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse(
        { ok: false, error: "invalid_request", message: M_COPY.captureInvalidRequest },
        400,
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(
      { ok: false, error: "invalid_json", message: M_COPY.captureInvalidRequest },
      400,
    );
  }

  const target = body.target;
  if (!isCaptureTarget(target)) {
    return jsonResponse(
      { ok: false, error: "invalid_target", message: M_COPY.captureError422 },
      422,
    );
  }

  if (target === "proof" && !mobileDeliveryPilotEnabled()) {
    return jsonResponse(
      { ok: false, error: "delivery_pilot_disabled", message: M_COPY.ordersPilotDisabled },
      503,
    );
  }

  // Gallery angles and swatches are catalog edits: refuse non-editors BEFORE any key or
  // signed URL is minted, so they cannot park bytes in photo-intake staging (Stage 4 R1).
  if (target === "gallery_slot" || target === "swatch") {
    const canEdit = canEditCatalogMerchandising({
      email: auth.staff.email,
      role: null,
      embedSession: false,
      partnerSession: false,
    });
    if (!canEdit) {
      return jsonResponse(
        { ok: false, error: "forbidden", message: M_COPY.captureGalleryEditRequired },
        403,
      );
    }
  }

  const mime = typeof body.mime === "string" ? body.mime.trim().toLowerCase() : "";
  if (mime === "image/heic" || mime === "image/heif" || mime === "image/heic-sequence") {
    return jsonResponse(
      { ok: false, error: "unsupported_media_type", message: HEIC_UNSUPPORTED_MESSAGE },
      415,
    );
  }
  const ext = ALLOWED_MIME_EXT[mime];
  if (!ext) {
    return jsonResponse(
      { ok: false, error: "unsupported_media_type", message: M_COPY.captureSwatchError415 },
      415,
    );
  }

  const rawByteSize = body.byteSize;
  const byteSize = typeof rawByteSize === "number" ? rawByteSize : Number.NaN;
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return jsonResponse(
      { ok: false, error: "invalid_byte_size", message: M_COPY.captureError422 },
      422,
    );
  }
  if (byteSize > PHOTO_MAX_BYTES) {
    return jsonResponse(
      { ok: false, error: "file_too_large", message: M_COPY.captureSwatchError413 },
      413,
    );
  }
  // The asset vault registers gallery masters only up to KIND_POLICY.gallery.maxBytes (50 MiB since Phase 5.1).
  // Re-encoding never shrinks a phone JPEG below that cap reliably, so refuse here instead of
  // letting a 16–50 MB upload travel over cellular only to fail at commit (Stage 4 R2).
  if (target === "gallery_slot" && byteSize > KIND_POLICY.gallery.maxBytes) {
    return jsonResponse(
      { ok: false, error: "file_too_large", message: M_COPY.captureGalleryTooLarge },
      413,
    );
  }

  let finalKey: string;
  try {
    if (target === "proof") {
      if (!isValidWooOrderId(body.wooOrderId) || !isValidClientUuid(body.clientCaptureUuid)) {
        return jsonResponse(
          { ok: false, error: "invalid_request", message: M_COPY.ordersInvalidRequest },
          422,
        );
      }
      finalKey = proofStoragePathFor(body.wooOrderId, body.clientCaptureUuid);
    } else if (target === "swatch") {
      finalKey = `finishes/mobile-intake/${Date.now()}-${randomBytes(6).toString("hex")}.${ext}`;
    } else {
      const sku = typeof body.globalSku === "string" ? body.globalSku.trim().toUpperCase() : "";
      if (!isMobileSkuParam(sku)) {
        return jsonResponse(
          { ok: false, error: "invalid_sku", message: M_COPY.captureInvalidSku },
          422,
        );
      }
      if (target === "floor_stock") {
        const [mapping] = await getDb()
          .select({ sku: sku_mappings.global_sku })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, sku))
          .limit(1);
        if (!mapping) {
          return jsonResponse(
            { ok: false, error: "sku_not_found", message: M_COPY.scannerNotFound },
            404,
          );
        }
        const built = buildVersionedImagePath({ scope: "showroom", sku, ext });
        if (!built) {
          return jsonResponse(
            { ok: false, error: "invalid_key", message: M_COPY.captureError422 },
            422,
          );
        }
        finalKey = built;
      } else {
        const slot = body.slot;
        if (!isAngleSlot(slot)) {
          return jsonResponse(
            { ok: false, error: "invalid_slot", message: M_COPY.captureInvalidSlot },
            422,
          );
        }
        // The 50 MiB ceiling and the 15 MB gallery cap are both enforced above.
        const planned = await planAssetUpload({
          globalSku: sku,
          kind: "gallery",
          filename: `mobile-${slot}.${ext}`,
        });
        finalKey = planned.path;
      }
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "";
    if (/unknown product sku/i.test(msg)) {
      return jsonResponse(
        { ok: false, error: "sku_not_found", message: M_COPY.scannerNotFound },
        404,
      );
    }
    return jsonResponse(
      { ok: false, error: "sign_failed", message: M_COPY.captureUploadFailed },
      422,
    );
  }

  // Passive local QA guard: refuse cleanly before making an outbound HTTPS call to storage.
  if (process.env.QA_EGRESS_BLOCK === "1") {
    return jsonResponse(
      { ok: false, error: "storage_paused", message: M_COPY.captureStoragePaused },
      503,
    );
  }

  try {
    const signed = await createSignedUploadUrlUpsert(
      PHOTO_INTAKE_BUCKET,
      stagingKeyFor(finalKey),
    );
    return jsonResponse(
      {
        ok: true,
        finalKey,
        signedUrl: signed.signedUrl,
        expiresInSec: SIGNED_UPLOAD_EXPIRES_IN_SEC,
      },
      200,
    );
  } catch {
    return jsonResponse(
      { ok: false, error: "storage_unavailable", message: M_COPY.captureUploadFailed },
      502,
    );
  }
}
