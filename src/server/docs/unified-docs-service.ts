/**
 * Phase 4 Docs Center service (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.2 ADR-4.1 / ADR-4.2).
 *
 * The 3 existing document homes resolved into 2 shelves, with NO new docs table:
 *   1. `ecommerce_customer_documents` (+ 0097 slug / version / collection / storage bucket)
 *   2. `product_assets` PDF kinds (tear_sheet, care_guide, warranty, shop_drawing, assembly)
 *   3. the public `product-specs` bucket, reached only through `/docs/specs/<slug>` streaming
 *
 * Shelves: "Customer PDFs" = published customer documents + tear_sheet / care_guide / warranty
 * assets. "Shop & Order Docs" = shop_drawing / assembly assets + unpublished customer drafts.
 *
 * Pre-0097 safety (ADR-2c.3, §4.5): one cached `LIMIT 0` probe decides whether the 0097 columns
 * and the `collection_document_exclusions` table exist. It runs on the plain pool, never inside a
 * `db.transaction`. There is ONE Drizzle model of the table: while 0097 is pending, every read
 * names only the 0071 columns (explicit projections), and every Docs Center write answers
 * `pending_migration`. Legacy desktop inserts go through `insertCustomerDocumentCoreRow`, which never
 * names a 0097 column in either state. Every query is bounded with `LIMIT`.
 *
 * Customer output says "CC Patio" only (AC-4.8). This module never builds a raw storage URL into a
 * response: PDFs leave only as streamed bytes from `/docs/specs/<slug>` or the private `/api/m/docs`
 * viewer.
 */
import { randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { createAssetSignedDownload, createAssetSignedUpload, getSupabaseAdmin } from "@/lib/supabase-storage";
import { getDb } from "@/server/db/client";
import {
  collection_document_exclusions,
  CUSTOMER_DOC_CORE_COLUMNS,
  ecommerce_customer_documents,
  ecommerce_listings,
  nomenclature_collections,
  product_assets,
  sku_mappings,
  type CustomerDocumentStorageBucket,
  type ProductAssetKind,
} from "@/server/db/schema";
import {
  buildCustomerSpecSlug,
  buildMobileDraftDocumentValues,
  CUSTOMER_DOCUMENT_DRAFT_BUCKET,
  CUSTOMER_DOCUMENT_LIVE_BUCKET,
  CUSTOMER_DOCUMENT_TYPE_LABELS,
  customerSpecPublicPath,
  isValidCustomerSpecSlug,
  normalizeCustomerDocumentType,
  planCustomerSpecPublicKey,
  type CustomerDocumentType,
} from "@/server/ecommerce/customer-documents";
import { describeRosterLoadFailure } from "@/server/ecommerce/roster-load-error";
import { isUndefinedColumnError } from "@/server/staff/staff-access";

/* -------------------------------------------------------------------------- */
/* Flag                                                                       */
/* -------------------------------------------------------------------------- */

export type CollectionDocsPickerMode = "on" | "readonly";

/** `COLLECTION_DOCS_PICKER`: only the exact (trimmed, case-insensitive) value `on` enables writes. */
export function collectionDocsPickerMode(
  env: Record<string, string | undefined> = process.env,
): CollectionDocsPickerMode {
  return env.COLLECTION_DOCS_PICKER?.trim().toLowerCase() === "on" ? "on" : "readonly";
}

/* -------------------------------------------------------------------------- */
/* Schema probe (ADR-2c.3 pattern)                                            */
/* -------------------------------------------------------------------------- */

export type DocsCenterSchemaState = "ready" | "pending_migration";

type DocsDb = ReturnType<typeof getDb>;

const PENDING_MIGRATION_TTL_MS = 60_000;
let probeCache = new WeakMap<object, { state: DocsCenterSchemaState; expiresAt: number }>();

export function resetDocsCenterSchemaCacheForTests(): void {
  probeCache = new WeakMap();
}

/**
 * Postgres 42703 (undefined column) or 42P01 (undefined table), directly or as a Drizzle `cause`.
 * Reuses `isUndefinedColumnError` and the `SCHEMA_DRIFT_PG_CODES` classifier in
 * `roster-load-error.ts` (no new copy of either).
 */
export function isDocsSchemaDriftError(error: unknown): boolean {
  return isUndefinedColumnError(error) || describeRosterLoadFailure(error).code === "schema_drift";
}

/** One cached `LIMIT 0` probe of every 0097 column and the new table. Never call inside a transaction. */
export async function docsCenterSchemaState(
  db: DocsDb = getDb(),
  opts: { nowMs?: number } = {},
): Promise<DocsCenterSchemaState> {
  const nowMs = opts.nowMs ?? Date.now();
  const key = db as object;
  const cached = probeCache.get(key);
  if (cached && nowMs < cached.expiresAt) return cached.state;
  try {
    await db
      .select({
        slug: ecommerce_customer_documents.slug,
        version_number: ecommerce_customer_documents.version_number,
        supersedes_doc_id: ecommerce_customer_documents.supersedes_doc_id,
        collection_label: ecommerce_customer_documents.collection_label,
        storage_bucket: ecommerce_customer_documents.storage_bucket,
      })
      .from(ecommerce_customer_documents)
      .limit(0);
    await db
      .select({ doc_id: collection_document_exclusions.doc_id })
      .from(collection_document_exclusions)
      .limit(0);
    probeCache.set(key, { state: "ready", expiresAt: Number.POSITIVE_INFINITY });
    return "ready";
  } catch (error) {
    if (isDocsSchemaDriftError(error)) {
      probeCache.set(key, { state: "pending_migration", expiresAt: nowMs + PENDING_MIGRATION_TTL_MS });
      return "pending_migration";
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Shelves                                                                    */
/* -------------------------------------------------------------------------- */

export const SHELF_ROW_LIMIT = 100;
export const COLLECTION_ROW_LIMIT = 200;

const CUSTOMER_ASSET_KINDS = ["tear_sheet", "care_guide", "warranty"] as const satisfies readonly ProductAssetKind[];
const SHOP_ASSET_KINDS = ["shop_drawing", "assembly"] as const satisfies readonly ProductAssetKind[];
type PdfAssetKind = (typeof CUSTOMER_ASSET_KINDS)[number] | (typeof SHOP_ASSET_KINDS)[number];
const PDF_ASSET_KINDS: PdfAssetKind[] = [...CUSTOMER_ASSET_KINDS, ...SHOP_ASSET_KINDS];

const ASSET_KIND_LABELS: Record<PdfAssetKind, string> = {
  tear_sheet: "Tear sheet",
  care_guide: "Care guide",
  warranty: "Warranty",
  shop_drawing: "Shop drawing",
  assembly: "Assembly guide",
};

export type DocsShelfItem = {
  key: string;
  id: string;
  source: "customer_document" | "product_asset";
  title: string;
  kindLabel: string;
  globalSku: string | null;
  collectionLabel: string | null;
  isPublished: boolean;
  slug: string | null;
  /** `/docs/specs/<slug>`, only for published customer documents that have a slug. */
  sharePath: string | null;
  /** In-app private viewer path (staff only, streamed, `no-store`). */
  viewPath: string;
  versionNumber: number | null;
  /** "Applies to N items" for collection-scoped documents (collection size minus exclusions). */
  appliesTo: number | null;
};

export type CollectionPreview = { label: string; appliesTo: number };

export type DocsShelves = {
  status: "ok" | "pending_migration" | "unavailable";
  customer: DocsShelfItem[];
  shop: DocsShelfItem[];
  collections: CollectionPreview[];
};

/** Filename safe for a URL segment and a `Content-Disposition` header (ASCII, `.pdf`). */
export function safePdfFilename(raw: string | null | undefined): string {
  const last = String(raw ?? "").split(/[\\/]/).pop() ?? "";
  const stem = last
    .replace(/\.pdf$/i, "")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100);
  return `${stem || "document"}.pdf`;
}

export function privateDocViewPath(id: string, filename: string): string {
  return `/api/m/docs/private/${encodeURIComponent(id)}/${encodeURIComponent(safePdfFilename(filename))}`;
}

function collectionKey(label: string | null | undefined): string {
  return String(label ?? "").trim().toLowerCase();
}

/** Canonical collections: unarchived `ecommerce_listings.collection_label` counts + active `nomenclature_collections`. */
export async function listCanonicalCollections(db: DocsDb = getDb()): Promise<CollectionPreview[]> {
  const [listingRows, nomenclatureRows] = await Promise.all([
    db
      .select({ label: ecommerce_listings.collection_label, n: count() })
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at))
      .groupBy(ecommerce_listings.collection_label)
      .orderBy(desc(count()))
      .limit(COLLECTION_ROW_LIMIT),
    db
      .select({ label: nomenclature_collections.label })
      .from(nomenclature_collections)
      .where(eq(nomenclature_collections.is_active, true))
      .orderBy(asc(nomenclature_collections.label))
      .limit(COLLECTION_ROW_LIMIT),
  ]);
  const byKey = new Map<string, CollectionPreview>();
  for (const row of listingRows) {
    const label = String(row.label ?? "").trim();
    if (!label) continue;
    byKey.set(collectionKey(label), { label, appliesTo: Number(row.n) || 0 });
  }
  for (const row of nomenclatureRows) {
    const label = String(row.label ?? "").trim();
    if (!label || byKey.has(collectionKey(label))) continue;
    byKey.set(collectionKey(label), { label, appliesTo: 0 });
  }
  return [...byKey.values()].sort((a, b) => b.appliesTo - a.appliesTo || a.label.localeCompare(b.label));
}

/** "Applies to N items": collection size minus this document's exclusions (never below 0). */
export function appliesToCount(collectionSize: number, excluded: number): number {
  return Math.max(0, Math.floor(collectionSize) - Math.max(0, Math.floor(excluded)));
}

type CustomerDocRow = {
  id: string;
  title: string;
  document_type: string;
  original_filename: string;
  is_published: boolean;
  slug: string | null;
  version_number: number | null;
  collection_label: string | null;
};

async function loadCustomerDocRows(db: DocsDb, state: DocsCenterSchemaState): Promise<CustomerDocRow[]> {
  if (state === "ready") {
    const t = ecommerce_customer_documents;
    return db
      .select({
        id: t.id,
        title: t.title,
        document_type: t.document_type,
        original_filename: t.original_filename,
        is_published: t.is_published,
        slug: t.slug,
        version_number: t.version_number,
        collection_label: t.collection_label,
      })
      .from(t)
      .orderBy(asc(t.sort_order), asc(t.title))
      .limit(SHELF_ROW_LIMIT);
  }
  // Pre-0097: 0071 core columns only (the same single model, explicit projection).
  const t = ecommerce_customer_documents;
  const rows = await db
    .select({
      id: t.id,
      title: t.title,
      document_type: t.document_type,
      original_filename: t.original_filename,
      is_published: t.is_published,
    })
    .from(t)
    .orderBy(asc(t.sort_order), asc(t.title))
    .limit(SHELF_ROW_LIMIT);
  return rows.map((r) => ({ ...r, slug: null, version_number: null, collection_label: null }));
}

async function loadExclusionCounts(db: DocsDb): Promise<Map<string, number>> {
  const rows = await db
    .select({ docId: collection_document_exclusions.doc_id, n: count() })
    .from(collection_document_exclusions)
    .groupBy(collection_document_exclusions.doc_id)
    .limit(500);
  return new Map(rows.map((r) => [r.docId, Number(r.n) || 0]));
}

export type DocsServiceDeps = {
  db?: DocsDb;
  schemaState?: (db: DocsDb) => Promise<DocsCenterSchemaState>;
};

/** Both shelves plus collection previews. Never throws: DB failure → `unavailable`. */
export async function loadDocsShelves(deps: DocsServiceDeps = {}): Promise<DocsShelves> {
  const empty = (status: DocsShelves["status"]): DocsShelves => ({ status, customer: [], shop: [], collections: [] });
  let db: DocsDb;
  try {
    db = deps.db ?? getDb();
  } catch {
    return empty("unavailable");
  }
  let state: DocsCenterSchemaState;
  try {
    state = await (deps.schemaState ?? docsCenterSchemaState)(db);
  } catch {
    return empty("unavailable");
  }
  try {
    const [docRows, assetRows, collections, exclusions] = await Promise.all([
      loadCustomerDocRows(db, state).catch((error: unknown) => {
        // 0071 itself missing (42P01): show the asset homes only.
        if (isDocsSchemaDriftError(error)) return [] as CustomerDocRow[];
        throw error;
      }),
      db
        .select({
          id: product_assets.id,
          globalSku: product_assets.global_sku,
          kind: product_assets.kind,
          originalFilename: product_assets.original_filename,
          revision: product_assets.revision,
        })
        .from(product_assets)
        .where(and(eq(product_assets.is_current, true), inArray(product_assets.kind, PDF_ASSET_KINDS)))
        .orderBy(asc(product_assets.global_sku), asc(product_assets.kind))
        .limit(SHELF_ROW_LIMIT),
      listCanonicalCollections(db),
      state === "ready" ? loadExclusionCounts(db) : Promise.resolve(new Map<string, number>()),
    ]);
    const sizeByCollection = new Map(collections.map((c) => [collectionKey(c.label), c.appliesTo]));

    const customer: DocsShelfItem[] = [];
    const shop: DocsShelfItem[] = [];
    for (const d of docRows) {
      const type = normalizeCustomerDocumentType(d.document_type);
      const collectionSize = d.collection_label ? sizeByCollection.get(collectionKey(d.collection_label)) ?? 0 : null;
      const item: DocsShelfItem = {
        key: `doc:${d.id}`,
        id: d.id,
        source: "customer_document",
        title: d.title,
        kindLabel: CUSTOMER_DOCUMENT_TYPE_LABELS[type],
        globalSku: null,
        collectionLabel: d.collection_label,
        isPublished: d.is_published,
        slug: d.slug,
        sharePath: d.is_published && isValidCustomerSpecSlug(d.slug) ? customerSpecPublicPath(d.slug) : null,
        viewPath: privateDocViewPath(d.id, d.original_filename),
        versionNumber: d.version_number,
        appliesTo: collectionSize == null ? null : appliesToCount(collectionSize, exclusions.get(d.id) ?? 0),
      };
      (d.is_published ? customer : shop).push(item);
    }
    for (const a of assetRows) {
      const kind = a.kind as PdfAssetKind;
      const item: DocsShelfItem = {
        key: `asset:${a.id}`,
        id: a.id,
        source: "product_asset",
        title: `${ASSET_KIND_LABELS[kind] ?? "Document"} · ${a.globalSku}`,
        kindLabel: ASSET_KIND_LABELS[kind] ?? "Document",
        globalSku: a.globalSku,
        collectionLabel: null,
        isPublished: (CUSTOMER_ASSET_KINDS as readonly string[]).includes(kind),
        slug: null,
        sharePath: null,
        viewPath: privateDocViewPath(a.id, a.originalFilename),
        versionNumber: a.revision,
        appliesTo: null,
      };
      ((CUSTOMER_ASSET_KINDS as readonly string[]).includes(kind) ? customer : shop).push(item);
    }
    return { status: state === "ready" ? "ok" : "pending_migration", customer, shop, collections };
  } catch {
    return empty("unavailable");
  }
}

/* -------------------------------------------------------------------------- */
/* Resolution for streaming                                                   */
/* -------------------------------------------------------------------------- */

export type ResolvedDocObject = {
  id: string;
  bucket: CustomerDocumentStorageBucket;
  storagePath: string;
  filename: string;
};

/**
 * Published customer PDF by `lower(slug)`. Drafts, unknown slugs, invalid slugs and a pre-0097
 * database (42703) all resolve to `null` so the public route answers a clean 404.
 */
export async function resolvePublishedSpecBySlug(
  rawSlug: string,
  deps: DocsServiceDeps = {},
): Promise<ResolvedDocObject | null> {
  const slug = String(rawSlug ?? "").trim().toLowerCase();
  if (!isValidCustomerSpecSlug(slug)) return null;
  const db = deps.db ?? getDb();
  const t = ecommerce_customer_documents;
  try {
    const [row] = await db
      .select({
        id: t.id,
        storagePath: t.storage_path,
        storageBucket: t.storage_bucket,
        filename: t.original_filename,
      })
      .from(t)
      .where(and(sql`lower(${t.slug}) = ${slug}`, eq(t.is_published, true)))
      .limit(1);
    if (!row) return null;
    const bucket: CustomerDocumentStorageBucket =
      row.storageBucket === CUSTOMER_DOCUMENT_LIVE_BUCKET ? CUSTOMER_DOCUMENT_LIVE_BUCKET : CUSTOMER_DOCUMENT_DRAFT_BUCKET;
    return { id: row.id, bucket, storagePath: row.storagePath, filename: safePdfFilename(row.filename) };
  } catch (error) {
    if (isDocsSchemaDriftError(error)) return null;
    throw error;
  }
}

/** Any Docs Center PDF (draft or live, customer document or PDF asset) for the private staff viewer. */
export async function resolvePrivateDocument(
  rawId: string,
  deps: DocsServiceDeps = {},
): Promise<ResolvedDocObject | null> {
  const id = String(rawId ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
  const db = deps.db ?? getDb();
  const state = await (deps.schemaState ?? docsCenterSchemaState)(db);
  try {
    if (state === "ready") {
      const t = ecommerce_customer_documents;
      const [row] = await db
        .select({ storagePath: t.storage_path, storageBucket: t.storage_bucket, filename: t.original_filename })
        .from(t)
        .where(eq(t.id, id))
        .limit(1);
      if (row) {
        return {
          id,
          bucket: row.storageBucket === CUSTOMER_DOCUMENT_LIVE_BUCKET ? CUSTOMER_DOCUMENT_LIVE_BUCKET : CUSTOMER_DOCUMENT_DRAFT_BUCKET,
          storagePath: row.storagePath,
          filename: safePdfFilename(row.filename),
        };
      }
    } else {
      const t = ecommerce_customer_documents;
      const [row] = await db
        .select({ storagePath: t.storage_path, filename: t.original_filename })
        .from(t)
        .where(eq(t.id, id))
        .limit(1);
      if (row) {
        return { id, bucket: CUSTOMER_DOCUMENT_DRAFT_BUCKET, storagePath: row.storagePath, filename: safePdfFilename(row.filename) };
      }
    }
  } catch (error) {
    if (!isDocsSchemaDriftError(error)) throw error;
  }
  const [asset] = await db
    .select({ storagePath: product_assets.storage_path, filename: product_assets.original_filename })
    .from(product_assets)
    .where(and(eq(product_assets.id, id), inArray(product_assets.kind, PDF_ASSET_KINDS)))
    .limit(1);
  if (!asset) return null;
  // Every PDF asset kind lives in the private product-documents bucket (asset-vault KIND_POLICY).
  return { id, bucket: CUSTOMER_DOCUMENT_DRAFT_BUCKET, storagePath: asset.storagePath, filename: safePdfFilename(asset.filename) };
}

/**
 * Bucket of one customer document for the legacy Woo download route. A document published from
 * `/m` moves to `product-specs`; signing its path against `product-documents` would break the Woo
 * link once a desktop editor assigns it to products. Pre-0097 (or on any schema drift) every row
 * is still in `product-documents`, and no 0097 column is named before the probe says `ready`.
 */
export async function customerDocumentStorageBucket(
  rawId: string,
  deps: DocsServiceDeps = {},
): Promise<CustomerDocumentStorageBucket> {
  const db = deps.db ?? getDb();
  let state: DocsCenterSchemaState;
  try {
    state = await (deps.schemaState ?? docsCenterSchemaState)(db);
  } catch {
    return CUSTOMER_DOCUMENT_DRAFT_BUCKET;
  }
  if (state !== "ready") return CUSTOMER_DOCUMENT_DRAFT_BUCKET;
  try {
    const t = ecommerce_customer_documents;
    const [row] = await db
      .select({ storageBucket: t.storage_bucket })
      .from(t)
      .where(eq(t.id, String(rawId ?? "").trim().toLowerCase()))
      .limit(1);
    return row?.storageBucket === CUSTOMER_DOCUMENT_LIVE_BUCKET ? CUSTOMER_DOCUMENT_LIVE_BUCKET : CUSTOMER_DOCUMENT_DRAFT_BUCKET;
  } catch (error) {
    if (isDocsSchemaDriftError(error)) return CUSTOMER_DOCUMENT_DRAFT_BUCKET;
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Object fetch + streamed response (no redirect, no storage URL)             */
/* -------------------------------------------------------------------------- */

export type DocObjectRequest = {
  bucket: CustomerDocumentStorageBucket;
  path: string;
  method: "GET" | "HEAD";
  range: string | null;
  ifRange: string | null;
};
export type DocObjectFetcher = (req: DocObjectRequest) => Promise<Response>;

const SIGNED_FETCH_TTL_SEC = 60;

/** Default: a 60 s service-role signed URL fetched server-side; the URL never leaves this function. */
const defaultDocObjectFetcher: DocObjectFetcher = async (req) => {
  const signed = await createAssetSignedDownload(req.bucket, req.path, SIGNED_FETCH_TTL_SEC);
  if (!signed) throw new Error("doc_object_unavailable");
  const headers = new Headers();
  if (req.range) headers.set("range", req.range);
  if (req.ifRange) headers.set("if-range", req.ifRange);
  return fetch(signed, { method: req.method, headers, redirect: "error", cache: "no-store" });
};

let injectedFetcher: DocObjectFetcher | null = null;

/** Test seam (lives here because Next route files may export only handlers and config). */
export function setDocObjectFetcherForTests(fetcher: DocObjectFetcher | null): void {
  injectedFetcher = fetcher;
}

export function resolveDocObjectFetcher(): { fetcher: DocObjectFetcher; injected: boolean } {
  return injectedFetcher
    ? { fetcher: injectedFetcher, injected: true }
    : { fetcher: defaultDocObjectFetcher, injected: false };
}

/** True when the passive :3105 QA guard must refuse before any HTTPS socket opens. */
export function docsEgressBlocked(env: Record<string, string | undefined> = process.env): boolean {
  return env.QA_EGRESS_BLOCK === "1" && !resolveDocObjectFetcher().injected;
}

export const PUBLIC_SPEC_CACHE_CONTROL = "public, s-maxage=3600, stale-while-revalidate=86400";
export const PRIVATE_DOC_CACHE_CONTROL = "private, no-store";

const PASSTHROUGH_HEADERS = ["content-length", "content-range", "accept-ranges", "etag", "last-modified"] as const;

/** Range header values we forward: a single `bytes=` spec only, length-bounded. */
export function sanitizeRangeHeader(raw: string | null): string | null {
  const v = raw?.trim() ?? "";
  if (!v || v.length > 64) return null;
  return /^bytes=(\d*)-(\d*)$/.test(v) && v !== "bytes=-" ? v : null;
}

export function sanitizeIfRangeHeader(raw: string | null): string | null {
  const v = raw?.trim() ?? "";
  if (!v || v.length > 128 || /[\r\n]/.test(v)) return null;
  return v;
}

/**
 * Builds the streamed PDF response: 200 / 206 / 416 passthrough, allow-listed headers only,
 * `Content-Disposition: inline`, never a `Location` header. Returns `null` for any other
 * upstream status (the caller answers a plain 404/502).
 */
export function buildDocStreamResponse(
  upstream: Response,
  opts: { method: "GET" | "HEAD"; filename: string; cacheControl: string },
): Response | null {
  if (upstream.status !== 200 && upstream.status !== 206 && upstream.status !== 416) return null;
  const headers = new Headers();
  for (const name of PASSTHROUGH_HEADERS) {
    const value = upstream.headers.get(name);
    if (value && !/[\r\n]/.test(value)) headers.set(name, value);
  }
  if (!headers.has("accept-ranges")) headers.set("accept-ranges", "bytes");
  headers.set("content-type", "application/pdf");
  headers.set("content-disposition", `inline; filename="${safePdfFilename(opts.filename)}"`);
  headers.set("cache-control", opts.cacheControl);
  headers.set("x-content-type-options", "nosniff");
  const body = opts.method === "HEAD" || upstream.status === 416 ? null : upstream.body;
  return new Response(body, { status: upstream.status, headers });
}

/* -------------------------------------------------------------------------- */
/* Writes (all gated by the caller: picker `on`, schema `ready`, editor)      */
/* -------------------------------------------------------------------------- */

export type DocsWriteDeps = {
  db?: DocsDb;
  signUpload?: (bucket: string, path: string) => Promise<{ signedUrl: string }>;
  copyObject?: (input: { fromBucket: string; fromPath: string; toBucket: string; toPath: string }) => Promise<void>;
  removeObject?: (bucket: string, path: string) => Promise<void>;
  random128Hex?: () => string;
};

async function defaultCopyObject(input: { fromBucket: string; fromPath: string; toBucket: string; toPath: string }) {
  const { error } = await getSupabaseAdmin()
    .storage.from(input.fromBucket)
    .copy(input.fromPath, input.toPath, { destinationBucket: input.toBucket });
  if (error) throw new Error("doc_copy_failed");
}

async function defaultRemoveObject(bucket: string, path: string) {
  await getSupabaseAdmin().storage.from(bucket).remove([path]);
}

/** Signed PUT into the PRIVATE product-documents bucket for a new draft. */
export async function signDraftUpload(
  input: { documentId: string; storagePath: string },
  deps: DocsWriteDeps = {},
): Promise<{ signedUrl: string }> {
  const sign =
    deps.signUpload ??
    (async (bucket: string, path: string) => {
      const out = await createAssetSignedUpload({ bucket, path });
      return { signedUrl: out.signedUrl };
    });
  return sign(CUSTOMER_DOCUMENT_DRAFT_BUCKET, input.storagePath);
}

/** Insert a `/m` draft: `is_published:false` and `storage_bucket:'product-documents'` (ADR-4.1). */
export async function insertMobileDraftDocument(
  input: {
    documentId: string;
    title: string;
    documentType: CustomerDocumentType;
    storagePath: string;
    originalFilename: string;
    byteSize: number;
    collectionLabel: string | null;
    createdBy: string | null;
  },
  deps: DocsWriteDeps = {},
): Promise<{ id: string; slug: string | null; versionNumber: number }> {
  const db = deps.db ?? getDb();
  const t = ecommerce_customer_documents;
  const [row] = await db
    .insert(t)
    .values(buildMobileDraftDocumentValues(input))
    .returning({ id: t.id, slug: t.slug, versionNumber: t.version_number });
  if (!row) throw new Error("draft_insert_failed");
  return row;
}

/**
 * Legacy (desktop Master Catalog) insert that is safe before AND after 0097: the INSERT names only
 * the 0071 columns (Drizzle would list every modelled column, 0097 ones included), so the 0097
 * columns take their defaults (`version_number 1`, `storage_bucket 'product-documents'`, null slug)
 * and `is_published` keeps the caller's value (schema default true). The saved row is read back
 * through `CUSTOMER_DOC_CORE_COLUMNS` so the result has Drizzle's mapped types.
 */
export async function insertCustomerDocumentCoreRow(
  db: DocsDb,
  values: {
    id: string;
    title: string;
    documentType: string;
    storagePath: string;
    originalFilename: string;
    contentType: string;
    byteSize: number;
    sortOrder: number;
    isPublished: boolean;
    applicableTags: string[];
    applicableCategories: string[];
    createdBy: string | null;
  },
) {
  await db.execute(sql`
    insert into ecommerce_customer_documents
      (id, title, document_type, storage_path, original_filename, content_type, byte_size, sort_order,
       is_published, applicable_tags, applicable_categories, created_by, updated_at)
    values
      (${values.id}::uuid, ${values.title}, ${values.documentType}, ${values.storagePath},
       ${values.originalFilename}, ${values.contentType}, ${values.byteSize}, ${values.sortOrder},
       ${values.isPublished}, ${JSON.stringify(values.applicableTags)}::jsonb,
       ${JSON.stringify(values.applicableCategories)}::jsonb, ${values.createdBy}, now())
  `);
  const [saved] = await db
    .select(CUSTOMER_DOC_CORE_COLUMNS)
    .from(ecommerce_customer_documents)
    .where(eq(ecommerce_customer_documents.id, values.id))
    .limit(1);
  return saved ?? null;
}

export type PublishResult =
  | { status: "published"; id: string; slug: string | null; versionNumber: number }
  | { status: "not_found" }
  | { status: "conflict"; currentVersion: number | null };

/**
 * "Live for sharing": copy the private draft object to `product-specs` under an unguessable key,
 * then a compare-and-set update on `version_number` (409 on a concurrent publish). The copied
 * object is removed again when the CAS loses. A draft without a slug (a desktop-created document:
 * 0097 backfills nothing) gets its stable `<title>-<id8>` slug here, so every published document
 * has a `/docs/specs/<slug>` share link.
 */
export async function publishCustomerDocument(
  input: { documentId: string; expectedVersion: number },
  deps: DocsWriteDeps = {},
): Promise<PublishResult> {
  const db = deps.db ?? getDb();
  const t = ecommerce_customer_documents;
  const [row] = await db
    .select({
      id: t.id,
      title: t.title,
      slug: t.slug,
      storagePath: t.storage_path,
      storageBucket: t.storage_bucket,
      filename: t.original_filename,
      versionNumber: t.version_number,
      isPublished: t.is_published,
    })
    .from(t)
    .where(eq(t.id, input.documentId))
    .limit(1);
  if (!row) return { status: "not_found" };
  if (row.versionNumber !== input.expectedVersion || row.isPublished) {
    return { status: "conflict", currentVersion: row.versionNumber };
  }
  const random = (deps.random128Hex ?? (() => randomBytes(16).toString("hex")))();
  const planned = planCustomerSpecPublicKey({ documentId: row.id, filename: row.filename, random128Hex: random });
  if (!planned.ok) return { status: "not_found" };
  await (deps.copyObject ?? defaultCopyObject)({
    fromBucket: row.storageBucket,
    fromPath: row.storagePath,
    toBucket: CUSTOMER_DOCUMENT_LIVE_BUCKET,
    toPath: planned.path,
  });
  const [saved] = await db
    .update(t)
    .set({
      is_published: true,
      storage_bucket: CUSTOMER_DOCUMENT_LIVE_BUCKET,
      storage_path: planned.path,
      slug: sql`coalesce(${t.slug}, ${row.slug ?? buildCustomerSpecSlug(row.title, row.id)})`,
      version_number: sql`${t.version_number} + 1`,
      updated_at: new Date(),
    })
    .where(and(eq(t.id, row.id), eq(t.version_number, input.expectedVersion), eq(t.is_published, false)))
    .returning({ id: t.id, slug: t.slug, versionNumber: t.version_number });
  if (!saved) {
    await (deps.removeObject ?? defaultRemoveObject)(CUSTOMER_DOCUMENT_LIVE_BUCKET, planned.path).catch(() => undefined);
    return { status: "conflict", currentVersion: null };
  }
  return { status: "published", ...saved };
}

/** Exclude one SKU from a collection-scoped document (idempotent). */
export async function excludeSkuFromCollectionDocument(
  input: { documentId: string; globalSku: string; staffId: string | null; reason: string | null },
  deps: DocsWriteDeps = {},
): Promise<{ status: "excluded" | "not_found" }> {
  const db = deps.db ?? getDb();
  const t = ecommerce_customer_documents;
  const [doc] = await db.select({ id: t.id }).from(t).where(eq(t.id, input.documentId)).limit(1);
  if (!doc) return { status: "not_found" };
  const [sku] = await db
    .select({ sku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, input.globalSku))
    .limit(1);
  if (!sku) return { status: "not_found" };
  await db
    .insert(collection_document_exclusions)
    .values({
      doc_id: input.documentId,
      global_sku: input.globalSku,
      excluded_by_staff_id: input.staffId,
      reason: input.reason,
    })
    .onConflictDoNothing();
  return { status: "excluded" };
}
