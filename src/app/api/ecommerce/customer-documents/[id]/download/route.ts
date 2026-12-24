/**
 * GET /api/ecommerce/customer-documents/:id/download
 * Public redirect to a short-lived signed URL for a published customer PDF.
 * Unpublished / missing documents return 404 (never leak private storage paths).
 * Phase 4: signs against the row's 0097 `storage_bucket` (documents published from `/m` live in
 * `product-specs`); before 0097 every row is in `product-documents` and no 0097 column is named.
 */

import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_customer_documents } from "@/server/db/schema";
import { createAssetSignedDownload } from "@/lib/supabase-storage";
import { customerDocumentStorageBucket } from "@/server/docs/unified-docs-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id: rawId } = await context.params;
  const id = String(rawId ?? "")
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }

  try {
    const db = getDb();
    const [row] = await db
      .select({
        id: ecommerce_customer_documents.id,
        storagePath: ecommerce_customer_documents.storage_path,
        isPublished: ecommerce_customer_documents.is_published,
        originalFilename: ecommerce_customer_documents.original_filename,
      })
      .from(ecommerce_customer_documents)
      .where(eq(ecommerce_customer_documents.id, id))
      .limit(1);

    if (!row || !row.isPublished) {
      return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    }

    const bucket = await customerDocumentStorageBucket(row.id);
    const signedUrl = await createAssetSignedDownload(
      bucket,
      row.storagePath,
      300,
    );
    if (!signedUrl) {
      return NextResponse.json(
        { ok: false, error: "Document temporarily unavailable" },
        { status: 502 },
      );
    }

    return NextResponse.redirect(signedUrl, 302);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Document temporarily unavailable" },
      { status: 502 },
    );
  }
}
