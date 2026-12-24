import {
  ANGLE_SLOTS,
  minPixelsFor,
  PRODUCT_WARN_PIXELS,
  qualityGateMode,
  validateSwatchSpec,
  type AngleSlot,
  type CaptureTarget,
} from "@/lib/camera/quality-thresholds";
import { isVersionedImagePathFor } from "@/lib/image-upload";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";
import { getVaultStorage } from "@/lib/supabase-storage";
import {
  commitStagedPhoto,
  PHOTO_STAGED_MISSING_MESSAGE,
  type CommittedPhoto,
  type PhotoCommitFailure,
} from "@/server/assets/photo-pipeline";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { stageMobileSwatchIntake, type MaterialClass } from "@/server/ecommerce/finish-intake";
import { confirmAssetCore, KIND_POLICY } from "@/server/pim/asset-vault";
import { upsertShowroomPhoto } from "@/server/showroom/showroom-photos";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BODY_BYTES = 4096;
const SWATCH_KEY_RE = /^finishes\/mobile-intake\/\d{10,16}-[a-f0-9]{12}\.(jpg|png|webp)$/;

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

function isCaptureTarget(value: unknown): value is CaptureTarget {
  return value === "floor_stock" || value === "gallery_slot" || value === "swatch";
}

function isAngleSlot(value: unknown): value is AngleSlot {
  return typeof value === "string" && (ANGLE_SLOTS as readonly string[]).includes(value);
}

/** Exactly the `planAssetUpload` gallery key shape for this SKU (`asset-vault.ts` `keyPattern`). */
function isGalleryKeyForSku(sku: string, key: string): boolean {
  const esc = sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${esc}/gallery/\\d{1,6}-[a-f0-9]{16}\\.(jpg|png|webp)$`).test(key);
}

/**
 * Plain-English message for a pipeline failure. Pipeline 413/415/422 texts are already written
 * for people; 404 is the stable "upload not found" copy; 5xx storage detail is never echoed.
 */
function commitFailureMessage(target: CaptureTarget, failure: PhotoCommitFailure): string {
  if (failure.status === 413) {
    return target === "gallery_slot" ? M_COPY.captureGalleryTooLarge : M_COPY.captureSwatchError413;
  }
  if (failure.status === 415) return failure.error || M_COPY.captureSwatchError415;
  if (failure.status === 422) return failure.error || M_COPY.captureError422;
  if (failure.status === 404) return PHOTO_STAGED_MISSING_MESSAGE;
  return M_COPY.captureUploadFailed;
}

export async function POST(request: Request): Promise<Response> {
  const { text: rawText, oversized } = await readBoundedText(request);

  const auth = await requireMobileStaff("/api/m/photos/commit", { requiredFeature: "capture" });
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

  const finalKey = typeof body.finalKey === "string" ? body.finalKey.trim() : "";
  if (!finalKey || finalKey.includes("..") || finalKey.includes("\\")) {
    return jsonResponse(
      { ok: false, error: "invalid_key", message: M_COPY.captureError422 },
      422,
    );
  }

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

  let sku = "";
  let slot: AngleSlot | null = null;
  let swatchSpec: ReturnType<typeof validateSwatchSpec> | null = null;

  // Every target accepts ONLY the server-minted key shape of that target (and, for SKU targets,
  // that exact SKU), so a forged finalKey can neither cross targets nor touch another product.
  if (target === "swatch") {
    if (!SWATCH_KEY_RE.test(finalKey)) {
      return jsonResponse(
        { ok: false, error: "invalid_key", message: M_COPY.captureError422 },
        422,
      );
    }
    swatchSpec = validateSwatchSpec(
      body.swatch && typeof body.swatch === "object"
        ? (body.swatch as Record<string, unknown>)
        : null,
    );
    if (!swatchSpec.ok) {
      return jsonResponse(
        { ok: false, error: "invalid_swatch", message: swatchSpec.error },
        422,
      );
    }
  } else {
    sku = typeof body.globalSku === "string" ? body.globalSku.trim().toUpperCase() : "";
    if (!isMobileSkuParam(sku)) {
      return jsonResponse(
        { ok: false, error: "invalid_sku", message: M_COPY.captureInvalidSku },
        422,
      );
    }
    if (target === "floor_stock") {
      if (!isVersionedImagePathFor("showroom", sku, finalKey)) {
        return jsonResponse(
          { ok: false, error: "invalid_key", message: M_COPY.captureError422 },
          422,
        );
      }
    } else {
      if (!isAngleSlot(body.slot)) {
        return jsonResponse(
          { ok: false, error: "invalid_slot", message: M_COPY.captureInvalidSlot },
          422,
        );
      }
      slot = body.slot;
      if (!isGalleryKeyForSku(sku, finalKey)) {
        return jsonResponse(
          { ok: false, error: "invalid_key", message: M_COPY.captureError422 },
          422,
        );
      }
    }
  }

  if (process.env.QA_EGRESS_BLOCK === "1") {
    return jsonResponse(
      { ok: false, error: "storage_paused", message: M_COPY.captureStoragePaused },
      503,
    );
  }

  const mode = qualityGateMode();
  const minPixels = minPixelsFor(target, mode);
  let committed: CommittedPhoto | PhotoCommitFailure;
  try {
    committed = await commitStagedPhoto({
      masterPath: finalKey,
      minPixels,
      // Gallery masters must fit the asset vault's registrar cap BEFORE product-images is
      // written; otherwise confirmAssetCore would delete the master and orphan the web copy.
      maxMasterBytes: target === "gallery_slot" ? KIND_POLICY.gallery.maxBytes : undefined,
      naming: target === "gallery_slot" && slot ? { slug: sku, viewLabel: slot } : undefined,
    });
  } catch {
    // Unexpected processing failure (not a PhotoRejectedError): staging is swept within 24 h.
    return jsonResponse(
      { ok: false, error: "commit_failed", message: M_COPY.captureUploadFailed },
      502,
    );
  }

  if (!committed.ok) {
    return jsonResponse(
      {
        ok: false,
        error: "commit_rejected",
        message: commitFailureMessage(target, committed),
      },
      committed.status,
    );
  }

  const ext = finalKey.split(".").pop()?.toLowerCase() || "jpg";
  let recordId: string | null = null;

  try {
    if (target === "floor_stock") {
      const saved = await upsertShowroomPhoto({
        sku,
        imageUrl: committed.masterUrl,
        storagePath: finalKey,
        websitePhoto: Boolean(body.website),
        uploadedBy: auth.staff.email,
      });
      if (saved === "table-missing") {
        return jsonResponse(
          { ok: false, error: "pending_migration", message: M_COPY.migrationPending },
          503,
        );
      }
      recordId = sku;
    } else if (target === "gallery_slot" && slot) {
      const altText =
        typeof body.altText === "string" && body.altText.trim()
          ? body.altText.trim().slice(0, 300)
          : `${sku} ${slot.replace("_", " ")}`;
      const asset = await confirmAssetCore(
        {
          globalSku: sku,
          kind: "gallery",
          storagePath: finalKey,
          originalFilename: `mobile-${slot}.${ext}`,
          altText,
        },
        getVaultStorage(),
      );
      recordId = asset.id;
    } else if (target === "swatch" && swatchSpec?.ok) {
      const staged = await stageMobileSwatchIntake({
        rawReferenceUrl: committed.masterUrl,
        displayName: swatchSpec.value.displayName,
        materialClass: swatchSpec.value.materialClass as MaterialClass,
        vendorSku: swatchSpec.value.vendorSku,
        patternMode: swatchSpec.value.patternMode,
        repeatWIn: swatchSpec.value.repeatWIn,
        repeatHIn: swatchSpec.value.repeatHIn,
        sourceWidth: committed.width,
        sourceHeight: committed.height,
        originalFilename: `mobile-swatch.${ext}`,
        actor: auth.staff.email,
      });
      recordId = staged.id;
    }
  } catch {
    // Never echo raw database or storage text to the phone (Stage 4 R3).
    return jsonResponse(
      { ok: false, error: "register_failed", message: M_COPY.captureSaveFailed },
      502,
    );
  }

  const warning =
    target !== "swatch" && committed.width * committed.height < PRODUCT_WARN_PIXELS
      ? M_COPY.captureBelowRecommendedWarning
      : null;

  return jsonResponse(
    {
      ok: true,
      target,
      masterUrl: committed.masterUrl,
      width: committed.width,
      height: committed.height,
      warning,
      recordId,
    },
    200,
  );
}
