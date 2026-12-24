/**
 * Pure helpers & shared types for customer-downloadable product documents.
 * Safe for Server Actions, pull-feed serialization, and Client Components (no DB/fs).
 */

export const CUSTOMER_DOCUMENT_TYPES = [
  "mounting_specs",
  "faqs_installation",
  "care_guide",
  "other",
] as const;

export type CustomerDocumentType = (typeof CUSTOMER_DOCUMENT_TYPES)[number];

export const CUSTOMER_DOCUMENT_TYPE_LABELS: Record<CustomerDocumentType, string> = {
  mounting_specs: "Mounting Specifications",
  faqs_installation: "FAQs / Installation",
  care_guide: "Care Guide",
  other: "Other",
};

export type CustomerDocumentRecord = {
  id: string;
  title: string;
  documentType: CustomerDocumentType;
  storagePath: string;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  sortOrder: number;
  isPublished: boolean;
  applicableTags: string[];
  applicableCategories: string[];
  /** SKUs explicitly assigned via junction table. */
  assignedSkus: string[];
  createdAt?: string;
  updatedAt?: string;
};

export type CustomerDocumentProductContext = {
  globalSku: string;
  tags?: readonly string[] | null;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  productArchetype?: string | null;
};

export type ResolvedCustomerDocument = {
  id: string;
  title: string;
  documentType: CustomerDocumentType;
  label: string;
  sortOrder: number;
  originalFilename: string;
  contentType: string;
  byteSize: number;
  /** Stable Hub download URL (redirects to a short-lived signed object URL). */
  downloadUrl: string;
};

export function isCustomerDocumentType(v: unknown): v is CustomerDocumentType {
  return typeof v === "string" && (CUSTOMER_DOCUMENT_TYPES as readonly string[]).includes(v);
}

export function normalizeCustomerDocumentType(
  raw: unknown,
  fallback: CustomerDocumentType = "other",
): CustomerDocumentType {
  if (isCustomerDocumentType(raw)) return raw;
  return fallback;
}

function normalizeTokenList(values: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return [
    ...new Set(
      values
        .map((v) => String(v ?? "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function productCategoryTokens(ctx: CustomerDocumentProductContext): string[] {
  return normalizeTokenList([
    ctx.collectionLabel ?? "",
    ctx.drawingSection ?? "",
    ctx.productArchetype ?? "",
  ]);
}

function productTagTokens(ctx: CustomerDocumentProductContext): string[] {
  return normalizeTokenList(ctx.tags ?? []);
}

/**
 * A published document applies to a product when:
 * 1) the product SKU is in assignedSkus, OR
 * 2) any applicableTags intersect product tags, OR
 * 3) any applicableCategories intersect collection / drawing section / archetype.
 *
 * Documents with no SKU assignment and no tag/category scopes never leak onto products.
 */
export function documentAppliesToProduct(
  doc: Pick<
    CustomerDocumentRecord,
    | "isPublished"
    | "assignedSkus"
    | "applicableTags"
    | "applicableCategories"
  >,
  ctx: CustomerDocumentProductContext,
): boolean {
  if (!doc.isPublished) return false;
  const sku = ctx.globalSku.trim().toUpperCase();
  if (!sku) return false;

  const assigned = new Set(
    (doc.assignedSkus ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  if (assigned.has(sku)) return true;

  const docTags = normalizeTokenList(doc.applicableTags);
  const docCats = normalizeTokenList(doc.applicableCategories);
  if (docTags.length === 0 && docCats.length === 0) return false;

  const pTags = new Set(productTagTokens(ctx));
  if (docTags.some((t) => pTags.has(t))) return true;

  const pCats = new Set(productCategoryTokens(ctx));
  if (docCats.some((c) => pCats.has(c))) return true;

  return false;
}

/** Filter + sort documents applicable to one product (published only). */
export function filterDocumentsForProduct(
  docs: readonly CustomerDocumentRecord[],
  ctx: CustomerDocumentProductContext,
): CustomerDocumentRecord[] {
  return docs
    .filter((d) => documentAppliesToProduct(d, ctx))
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
}

/** Relative download path used in feed payloads and the public route. */
export function customerDocumentDownloadPath(documentId: string): string {
  return `/api/ecommerce/customer-documents/${encodeURIComponent(documentId)}/download`;
}

export function resolveHubPublicOrigin(
  env: NodeJS.Dict<string> = process.env,
): string {
  const candidates = [
    (env.CCPATIO_HUB_PUBLIC_URL || "").trim(),
    (env.NEXT_PUBLIC_APP_URL || "").trim(),
  ];
  for (const origin of candidates) {
    if (!origin) continue;
    const lower = origin.toLowerCase();
    if (lower.includes("localhost") || lower.includes("127.0.0.1")) continue;
    if (lower.includes(".vercel.app")) continue;
    const base = origin.startsWith("http") ? origin : `https://${origin}`;
    if (!base.toLowerCase().startsWith("https://")) continue;
    return base.replace(/\/$/, "");
  }
  return "";
}

export function customerDocumentDownloadUrl(
  documentId: string,
  hubOrigin?: string | null,
): string {
  const path = customerDocumentDownloadPath(documentId);
  const origin = (hubOrigin ?? "").replace(/\/$/, "");
  return origin ? `${origin}${path}` : path;
}

export function serializeDocumentsForWooFeed(
  docs: readonly CustomerDocumentRecord[],
  hubOrigin?: string | null,
): ResolvedCustomerDocument[] {
  return docs.map((d) => ({
    id: d.id,
    title: d.title,
    documentType: d.documentType,
    label: CUSTOMER_DOCUMENT_TYPE_LABELS[d.documentType] ?? d.documentType,
    sortOrder: d.sortOrder,
    originalFilename: d.originalFilename,
    contentType: d.contentType,
    byteSize: d.byteSize,
    downloadUrl: customerDocumentDownloadUrl(d.id, hubOrigin),
  }));
}

/** Storage object key under the private product-documents bucket. */
export function planCustomerDocumentStoragePath(input: {
  documentId: string;
  filename: string;
}): { ok: true; path: string; ext: string; contentType: string } | { ok: false; reason: string } {
  const name = input.filename.trim();
  if (!name) return { ok: false, reason: "filename is required" };
  if (name.includes("..") || name.includes("/") || name.includes("\\")) {
    return { ok: false, reason: "filename must not contain path separators" };
  }
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext !== "pdf") return { ok: false, reason: "Only PDF documents are supported" };
  const id = input.documentId.trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, reason: "Invalid document id" };
  const safeName = name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  return {
    ok: true,
    path: `customer-docs/${id}/${safeName}`,
    ext,
    contentType: "application/pdf",
  };
}

export const CUSTOMER_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

/* ─────────────────────── Phase 4 Docs Center (0097) — pure helpers ─────────────────────── */

/**
 * The 14 columns of 0071. Pre-0097 reads use exactly these (the legacy Drizzle model), so a
 * database without 0097 never sees a query naming a 0097 column (ADR-2c.3, §4.5 r3).
 */
export const CUSTOMER_DOCUMENT_CORE_COLUMN_NAMES = [
  "id",
  "title",
  "document_type",
  "storage_path",
  "original_filename",
  "content_type",
  "byte_size",
  "sort_order",
  "is_published",
  "applicable_tags",
  "applicable_categories",
  "created_by",
  "created_at",
  "updated_at",
] as const;

/** Columns added by `0097_docs_center_collections_and_versions.sql`. */
export const CUSTOMER_DOCUMENT_0097_COLUMN_NAMES = [
  "slug",
  "version_number",
  "supersedes_doc_id",
  "collection_label",
  "storage_bucket",
] as const;

/** Private home for drafts; public home for "live for sharing" copies (ADR-4.1). */
export const CUSTOMER_DOCUMENT_DRAFT_BUCKET = "product-documents" as const;
export const CUSTOMER_DOCUMENT_LIVE_BUCKET = "product-specs" as const;

/** Public share slugs: lowercase letters, digits and single hyphens, 3-120 chars. */
export const CUSTOMER_SPEC_SLUG_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,119}$/;

export function isValidCustomerSpecSlug(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && CUSTOMER_SPEC_SLUG_RE.test(raw);
}

/** `/docs/specs/<slug>`: the only public link ever shared for a customer PDF (ADR-4.2). */
export function customerSpecPublicPath(slug: string): string {
  return `/docs/specs/${encodeURIComponent(slug)}`;
}

/** Stable, unique-enough slug: `<title words>-<first 8 hex of the document id>`. */
export function buildCustomerSpecSlug(title: string, documentId: string): string {
  const base = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)
    .replace(/-+$/g, "");
  const suffix = String(documentId ?? "")
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .slice(0, 8);
  const slug = [base || "document", suffix || "00000000"].join("-");
  return slug.slice(0, 120).replace(/-+$/g, "");
}

/**
 * Public object key for a "live for sharing" copy: `customer-specs/{docId}/{random128}/{safeName}.pdf`.
 * The 128-bit random segment keeps the public bucket key unguessable even if the id is known.
 */
export function planCustomerSpecPublicKey(input: {
  documentId: string;
  filename: string;
  random128Hex: string;
}): { ok: true; path: string } | { ok: false; reason: string } {
  const id = input.documentId.trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, reason: "Invalid document id" };
  const rand = input.random128Hex.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(rand)) return { ok: false, reason: "Invalid random segment" };
  const stem = input.filename
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/\.\.+/g, "_")
    .slice(0, 100);
  return { ok: true, path: `customer-specs/${id}/${rand}/${stem || "document"}.pdf` };
}

/**
 * Insert values for a `/m` Docs Center draft (0097 model). `is_published: false` is EXPLICIT:
 * the column default stays `true` for the legacy desktop insert path (AC-4.3).
 */
export function buildMobileDraftDocumentValues(input: {
  documentId: string;
  title: string;
  documentType: CustomerDocumentType;
  storagePath: string;
  originalFilename: string;
  byteSize: number;
  collectionLabel: string | null;
  createdBy: string | null;
}) {
  return {
    id: input.documentId,
    title: input.title,
    document_type: input.documentType,
    storage_path: input.storagePath,
    original_filename: input.originalFilename,
    content_type: "application/pdf",
    byte_size: Math.max(0, Math.floor(input.byteSize)),
    sort_order: 0,
    is_published: false as const,
    applicable_tags: [] as string[],
    applicable_categories: [] as string[],
    created_by: input.createdBy,
    updated_at: new Date(),
    slug: buildCustomerSpecSlug(input.title, input.documentId),
    version_number: 1,
    collection_label: input.collectionLabel,
    storage_bucket: CUSTOMER_DOCUMENT_DRAFT_BUCKET,
  };
}
