-- Additive: shared customer-facing product documents (PDFs) + per-product assignments.
-- Idempotent (IF NOT EXISTS). Zero drops. RLS enabled (Hub uses server-side Drizzle).

CREATE TABLE IF NOT EXISTS "ecommerce_customer_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "title" text NOT NULL,
  "document_type" text NOT NULL,
  "storage_path" text NOT NULL,
  "original_filename" text NOT NULL,
  "content_type" text NOT NULL DEFAULT 'application/pdf',
  "byte_size" integer NOT NULL DEFAULT 0,
  "sort_order" integer NOT NULL DEFAULT 0,
  "is_published" boolean NOT NULL DEFAULT true,
  "applicable_tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "applicable_categories" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_by" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ecommerce_customer_documents_type_idx"
  ON "ecommerce_customer_documents" ("document_type");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ecommerce_customer_documents_published_idx"
  ON "ecommerce_customer_documents" ("is_published");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ecommerce_customer_documents_sort_idx"
  ON "ecommerce_customer_documents" ("sort_order");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ecommerce_customer_document_products" (
  "document_id" uuid NOT NULL
    REFERENCES "ecommerce_customer_documents"("id") ON DELETE CASCADE,
  "global_sku" text NOT NULL
    REFERENCES "sku_mappings"("global_sku") ON UPDATE CASCADE ON DELETE CASCADE,
  PRIMARY KEY ("document_id", "global_sku")
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ecommerce_customer_document_products_sku_idx"
  ON "ecommerce_customer_document_products" ("global_sku");--> statement-breakpoint

ALTER TABLE IF EXISTS "ecommerce_customer_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "ecommerce_customer_document_products" ENABLE ROW LEVEL SECURITY;
