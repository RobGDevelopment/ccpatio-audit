-- 0097_docs_center_collections_and_versions.sql
-- Phase 4: Docs Center slugs, versions, collection scope and storage bucket on the existing
-- customer document table, plus per-SKU collection exclusions.
-- ADDITIVE ONLY: ADD COLUMN IF NOT EXISTS / guarded CHECK / CREATE ... IF NOT EXISTS /
-- ENABLE ROW LEVEL SECURITY / REVOKE. No table or column is dropped, altered in type, or renamed,
-- and no backfill DML runs. `is_published` keeps its default of true (legacy insert paths unchanged).
-- The NOT NULL columns use constant defaults, which are metadata-only in Postgres.
--
-- Apply in ONE supervised transaction from the SQL editor:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   SET LOCAL statement_timeout = '30s';
--   <this file>
--   COMMIT;
-- then `npm run db:drift:live`.
--
-- The app connects as the table owner (postgres) through POSTGRES_URL, so RLS with no policies and
-- the revokes below do not affect it; they keep the Supabase Data API (anon / authenticated) closed.

ALTER TABLE "ecommerce_customer_documents" ADD COLUMN IF NOT EXISTS "slug" text;--> statement-breakpoint
ALTER TABLE "ecommerce_customer_documents" ADD COLUMN IF NOT EXISTS "version_number" integer NOT NULL DEFAULT 1;--> statement-breakpoint
ALTER TABLE "ecommerce_customer_documents" ADD COLUMN IF NOT EXISTS "supersedes_doc_id" uuid REFERENCES "ecommerce_customer_documents"("id");--> statement-breakpoint
ALTER TABLE "ecommerce_customer_documents" ADD COLUMN IF NOT EXISTS "collection_label" text;--> statement-breakpoint
ALTER TABLE "ecommerce_customer_documents" ADD COLUMN IF NOT EXISTS "storage_bucket" text NOT NULL DEFAULT 'product-documents';--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ecommerce_customer_documents"
    ADD CONSTRAINT "ecommerce_customer_documents_storage_bucket_chk"
    CHECK ("storage_bucket" IN ('product-documents', 'product-specs'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ecommerce_customer_documents_slug_uidx"
  ON "ecommerce_customer_documents" (lower("slug")) WHERE "slug" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "collection_document_exclusions" (
  "doc_id" uuid NOT NULL REFERENCES "ecommerce_customer_documents"("id") ON DELETE CASCADE,
  "global_sku" text NOT NULL REFERENCES "sku_mappings"("global_sku") ON UPDATE CASCADE ON DELETE CASCADE,
  "excluded_by_staff_id" uuid REFERENCES "hub_staff_members"("id"),
  "reason" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("doc_id", "global_sku")
);--> statement-breakpoint
ALTER TABLE "collection_document_exclusions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "collection_document_exclusions" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "collection_document_exclusions" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
