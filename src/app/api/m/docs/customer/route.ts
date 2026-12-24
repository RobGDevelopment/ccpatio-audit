/**
 * `/m` Docs Center writes (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.2 ADR-4.1):
 *   - `sign-upload`  → signed PUT into the PRIVATE product-documents bucket
 *   - `create-draft` → row with `is_published:false`, `storage_bucket:'product-documents'`
 *   - `publish`      → copy to product-specs under an unguessable key + CAS on `version_number`
 *   - `exclude`      → one SKU out of a collection-scoped document
 *
 * Order: bounded read → staff auth (`docs`) → 413 → 0097 pending (503 `pending_migration`) →
 * `COLLECTION_DOCS_PICKER` readonly (423) → validation → catalog editor (403) → local QA egress
 * guard (503) → action. Errors are plain English from `M_COPY`; raw error text is never echoed.
 */
import { randomUUID } from "node:crypto";
import { M_COPY } from "@/lib/m/m-copy";
import {
  collectionDocsPickerMode,
  docsCenterSchemaState,
  excludeSkuFromCollectionDocument,
  insertMobileDraftDocument,
  listCanonicalCollections,
  publishCustomerDocument,
  signDraftUpload,
} from "@/server/docs/unified-docs-service";
import {
  CUSTOMER_DOCUMENT_MAX_BYTES,
  isCustomerDocumentType,
  planCustomerDocumentStoragePath,
} from "@/server/ecommerce/customer-documents";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { logStructured } from "@/lib/log/structured";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BODY_BYTES = 4096;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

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

const invalid = () => jsonResponse({ ok: false, error: "invalid_request", message: M_COPY.docsInvalidRequest }, 422);

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

export async function POST(request: Request): Promise<Response> {
  const { text: rawText, oversized } = await readBoundedText(request);

  const auth = await requireMobileStaff("/api/m/docs/customer", { requiredFeature: "docs" });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  if (oversized) {
    return jsonResponse({ ok: false, error: "payload_too_large", message: M_COPY.docsRequestTooLarge }, 413);
  }

  let schemaState;
  try {
    schemaState = await docsCenterSchemaState();
  } catch {
    return jsonResponse({ ok: false, error: "unavailable", message: M_COPY.docsUnavailable }, 503);
  }
  if (schemaState !== "ready") {
    return jsonResponse(
      { ok: false, status: "pending_migration", error: "pending_migration", message: M_COPY.migrationPending },
      503,
    );
  }

  if (collectionDocsPickerMode() !== "on") {
    return jsonResponse({ ok: false, error: "docs_readonly", message: M_COPY.docsPickerPaused }, 423);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid();
    body = parsed as Record<string, unknown>;
  } catch {
    return invalid();
  }
  const action = body.action;
  if (action !== "sign-upload" && action !== "create-draft" && action !== "publish" && action !== "exclude") {
    return invalid();
  }

  const canEdit = canEditCatalogMerchandising({
    email: auth.staff.email,
    role: null,
    embedSession: false,
    partnerSession: false,
  });
  if (!canEdit) {
    return jsonResponse({ ok: false, error: "forbidden", message: M_COPY.docsErrorEditorRequired }, 403);
  }

  if (process.env.QA_EGRESS_BLOCK === "1" && (action === "sign-upload" || action === "publish")) {
    return jsonResponse({ ok: false, error: "storage_paused", message: M_COPY.docsStoragePaused }, 503);
  }

  try {
    if (action === "sign-upload") {
      const filename = str(body.filename, 200);
      const byteSize = typeof body.byteSize === "number" ? body.byteSize : Number.NaN;
      if (!Number.isFinite(byteSize) || byteSize <= 0) return invalid();
      if (byteSize > CUSTOMER_DOCUMENT_MAX_BYTES) {
        return jsonResponse({ ok: false, error: "file_too_large", message: M_COPY.docsErrorTooLarge }, 413);
      }
      const documentId = randomUUID();
      const planned = planCustomerDocumentStoragePath({ documentId, filename });
      if (!planned.ok) {
        return jsonResponse({ ok: false, error: "unsupported_media_type", message: M_COPY.docsErrorPdfOnly }, 415);
      }
      const signed = await signDraftUpload({ documentId, storagePath: planned.path });
      return jsonResponse(
        { ok: true, documentId, storagePath: planned.path, signedUrl: signed.signedUrl, contentType: planned.contentType },
        200,
      );
    }

    if (action === "create-draft") {
      const documentId = str(body.documentId, 64).toLowerCase();
      const filename = str(body.filename, 200);
      const title = str(body.title, 160);
      const byteSize = typeof body.byteSize === "number" ? body.byteSize : Number.NaN;
      const documentType = body.documentType;
      if (!UUID_RE.test(documentId) || !title || !isCustomerDocumentType(documentType)) return invalid();
      if (!Number.isFinite(byteSize) || byteSize <= 0 || byteSize > CUSTOMER_DOCUMENT_MAX_BYTES) return invalid();
      const planned = planCustomerDocumentStoragePath({ documentId, filename });
      if (!planned.ok || planned.path !== str(body.storagePath, 300)) return invalid();
      const rawCollection = str(body.collectionLabel, 120);
      let collectionLabel: string | null = null;
      if (rawCollection) {
        const collections = await listCanonicalCollections();
        const match = collections.find((c) => c.label.toLowerCase() === rawCollection.toLowerCase());
        if (!match) return invalid();
        collectionLabel = match.label;
      }
      const row = await insertMobileDraftDocument({
        documentId,
        title,
        documentType,
        storagePath: planned.path,
        originalFilename: filename,
        byteSize,
        collectionLabel,
        createdBy: auth.staff.email,
      });
      return jsonResponse({ ok: true, documentId: row.id, versionNumber: row.versionNumber, isPublished: false }, 200);
    }

    if (action === "publish") {
      const documentId = str(body.documentId, 64).toLowerCase();
      const expectedVersion = typeof body.expectedVersion === "number" ? body.expectedVersion : Number.NaN;
      if (!UUID_RE.test(documentId) || !Number.isInteger(expectedVersion) || expectedVersion < 1) return invalid();
      const out = await publishCustomerDocument({ documentId, expectedVersion });
      if (out.status === "not_found") {
        return jsonResponse({ ok: false, error: "not_found", message: M_COPY.docsErrorNotFound }, 404);
      }
      if (out.status === "conflict") {
        return jsonResponse({ ok: false, error: "version_conflict", message: M_COPY.docsPublishConflict }, 409);
      }
      return jsonResponse(
        {
          ok: true,
          documentId: out.id,
          versionNumber: out.versionNumber,
          sharePath: out.slug ? `/docs/specs/${encodeURIComponent(out.slug)}` : null,
        },
        200,
      );
    }

    const documentId = str(body.documentId, 64).toLowerCase();
    const globalSku = str(body.globalSku, 64).toUpperCase();
    if (!UUID_RE.test(documentId) || !/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(globalSku)) return invalid();
    const out = await excludeSkuFromCollectionDocument({
      documentId,
      globalSku,
      staffId: auth.staff.staffId,
      reason: str(body.reason, 300) || null,
    });
    if (out.status === "not_found") {
      return jsonResponse({ ok: false, error: "not_found", message: M_COPY.docsErrorNotFound }, 404);
    }
    return jsonResponse({ ok: true, message: M_COPY.docsExcluded }, 200);
  } catch (error) {
    logStructured("error", "m_docs_customer_failed", {
      action,
      errorName: error instanceof Error ? error.name : "unknown",
    });
    return jsonResponse({ ok: false, error: "docs_failed", message: M_COPY.docsErrorGeneric }, 500);
  }
}
