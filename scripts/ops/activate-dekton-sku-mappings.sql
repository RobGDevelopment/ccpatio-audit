-- Wave 5 — Mia/Rob APPROVAL REQUIRED before running.
-- Live canary P1: six canonical Dekton finishes are is_active=false in sku_mappings,
-- so paid orders selecting Aldem/Aura/Nilium/Lumina/Edora/Strato would quarantine.
--
-- READ-ONLY PRECHECK (run first):
--   SELECT global_sku, is_active, katana_matched_sku
--   FROM sku_mappings
--   WHERE upper(global_sku) IN ('DKT-ALDEM','DKT-AURA','DKT-NILIUM','DKT-LUMINA','DKT-EDORA','DKT-STRATO')
--   ORDER BY global_sku;
--
-- ACTIVATION (only after Mia confirms these are live storefront finishes):
BEGIN;
UPDATE sku_mappings
SET is_active = true
WHERE upper(global_sku) IN ('DKT-ALDEM','DKT-AURA','DKT-NILIUM','DKT-LUMINA','DKT-EDORA','DKT-STRATO')
  AND is_active IS DISTINCT FROM true;
-- Expect rowcount = number of inactive rows from the precheck.
COMMIT;
