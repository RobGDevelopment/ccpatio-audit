-- Additive: optional 3D model URLs on storefront add-ons (image + .glb / .usdz).
-- Idempotent. Zero drops. Apply via reviewed SQL migrate only (never live schema push).

ALTER TABLE "ecommerce_storefront_addons"
  ADD COLUMN IF NOT EXISTS "model_3d_glb_url" text;

ALTER TABLE "ecommerce_storefront_addons"
  ADD COLUMN IF NOT EXISTS "model_3d_usdz_url" text;
