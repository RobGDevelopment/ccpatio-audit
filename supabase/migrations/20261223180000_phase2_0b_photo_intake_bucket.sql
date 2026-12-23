-- Phase 0b (R1): private `photo-intake` staging bucket for GPS-safe photo commits.
-- Idempotent and additive: one bucket upsert. No table DDL, no data writes, no client policies.
--
--   photo-intake   PRIVATE, 50 MiB, JPEG/PNG/WebP/HEIC/HEIF/AVIF
--
-- Browsers PUT raw camera bytes here through a server-signed upload URL (service role). The
-- commit step downloads the staged object server-side, strips EXIF/XMP/IPTC (GPS) with `sharp`,
-- writes the clean master + <= 2048 px web derivative to public `product-images`, then deletes
-- the staged object. Abandoned staged objects are removed after 24 h by the sweeper helper.
--
-- Deliberately NO `storage.objects` policy for this bucket: anon/authenticated can neither read
-- nor write it, and objects are never addressable by a public URL.
--
-- Apply in an approved window (single transaction, short timeouts):
--   BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s';
--   \i supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql
--   COMMIT;
-- or: npx tsx scripts/ops/ensure-asset-studio-buckets.ts (applies + asserts).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'photo-intake',
  'photo-intake',
  false,
  52428800,
  array[
    'image/jpeg', 'image/png', 'image/webp',
    'image/heic', 'image/heif', 'image/avif'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
