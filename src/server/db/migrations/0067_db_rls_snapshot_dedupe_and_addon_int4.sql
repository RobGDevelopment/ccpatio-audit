-- Additive & idempotent DB hardening (Strike E / 0067):
--   1. Align ecommerce_storefront_addons.katana_variant_id from int8 (bigint) -> int4 (integer)
--   2. Deduplicate katana_showroom_snapshot and enforce unique index on (variant_id, COALESCE(location_id, -1))
--   3. Seed 2 missing legacy showroom finish aliases (FAB-MID-STO, FAB-SOL-SEA)
--   4. Enable Row-Level Security (RLS) on 16 sensitive public tables (Hub uses server-side Drizzle POSTGRES_URL)
-- Zero DROP / TRUNCATE statements.

ALTER TABLE "ecommerce_storefront_addons"
  ALTER COLUMN "katana_variant_id" TYPE integer USING "katana_variant_id"::integer;

DELETE FROM "katana_showroom_snapshot"
WHERE ctid IN (
  SELECT ctid
  FROM (
    SELECT
      ctid,
      ROW_NUMBER() OVER (
        PARTITION BY "variant_id", COALESCE("location_id", -1)
        ORDER BY "updated_at" DESC NULLS LAST, ctid DESC
      ) AS rn
    FROM "katana_showroom_snapshot"
  ) dup
  WHERE dup.rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS "katana_showroom_snapshot_variant_loc_uidx"
  ON "katana_showroom_snapshot" ("variant_id", COALESCE("location_id", -1));

CREATE UNIQUE INDEX IF NOT EXISTS "katana_showroom_snapshot_variant_loc_coalesce_uidx"
  ON "katana_showroom_snapshot" ("variant_id", COALESCE("location_id", -1));

INSERT INTO "sku_mappings" (
  "global_sku",
  "category",
  "item_type",
  "original_name",
  "source_file",
  "is_active",
  "sync_to_woo",
  "katana_variant_id"
)
VALUES
  ('FAB-MIDORI-STONE', 'fabric', 'raw_material', 'Midori Stone', 'showroom_legacy_finish_alias_0067', true, false, 41894188),
  ('FAB-SOLANA-SEAGULL', 'fabric', 'raw_material', 'Solana Seagull', 'showroom_legacy_finish_alias_0067', true, false, 41894286)
ON CONFLICT ("global_sku") DO NOTHING;

INSERT INTO "sku_aliases" ("alias_sku", "canonical_sku", "reason")
VALUES
  ('FAB-MID-STO', 'FAB-MIDORI-STONE', 'showroom_legacy_finish_alias_0067'),
  ('FAB-SOL-SEA', 'FAB-SOLANA-SEAGULL', 'showroom_legacy_finish_alias_0067')
ON CONFLICT DO NOTHING;

ALTER TABLE IF EXISTS "qbo_auth_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "vendor_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "quote_line_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "quote_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "quote_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "quarantined_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "order_intake" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "pos_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "ledger_triage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "incoming_webhooks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "dlq_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "portal_audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "mia_resolution_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "finish_intake" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "ecommerce_storefront_addons" ENABLE ROW LEVEL SECURITY;
