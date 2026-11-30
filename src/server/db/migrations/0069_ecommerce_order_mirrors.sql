-- 0069_ecommerce_order_mirrors.sql
-- Packet ghl-ecom-1-schema-domain. ADDITIVE ONLY.
-- Hub projection for Path B Woo → GHL E-Commerce Orders pipeline + /embed/orders.
-- ecommerce_stage / fulfillment_mode values enforced in TypeScript (not SQL CHECK),
-- matching Phase 15 factory_stage practice.
-- RLS enabled with NO policies (deny-all for Supabase Data API). App uses POSTGRES_URL owner.

CREATE TABLE IF NOT EXISTS "ecommerce_order_mirrors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"woo_order_id" text NOT NULL,
	"correlation_key" text NOT NULL,
	"ghl_contact_id" text,
	"ghl_opportunity_id" text,
	"ecommerce_stage" text NOT NULL DEFAULT 'order_paid',
	"promised_by" timestamp with time zone,
	"fulfillment_mode" text NOT NULL,
	"tracking_or_bol" text,
	"katana_so_id" integer,
	"katana_mo_ids" jsonb,
	"mo_progress" jsonb,
	"line_snapshot" jsonb,
	"crm_context" jsonb,
	"ghl_stage_pushed" text,
	"ghl_stage_pushed_at" timestamp with time zone,
	"needs_attention_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ecommerce_order_mirrors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ecommerce_order_mirrors_woo_order_uidx"
  ON "ecommerce_order_mirrors" USING btree ("woo_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ecommerce_order_mirrors_opportunity_uidx"
  ON "ecommerce_order_mirrors" USING btree ("ghl_opportunity_id")
  WHERE "ghl_opportunity_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ecommerce_order_mirrors_contact_idx"
  ON "ecommerce_order_mirrors" USING btree ("ghl_contact_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ecommerce_order_mirrors_stage_idx"
  ON "ecommerce_order_mirrors" USING btree ("ecommerce_stage");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ecommerce_order_mirrors_correlation_idx"
  ON "ecommerce_order_mirrors" USING btree ("correlation_key");--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "ecommerce_order_mirrors" FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;
