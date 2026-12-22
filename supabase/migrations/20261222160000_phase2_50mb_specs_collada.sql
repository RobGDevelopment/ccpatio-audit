-- Packet F3 (phase 2): 50 MiB image/PDF caps, public product-specs bucket, Collada/OBJ on cad-models.
-- Idempotent and additive: bucket config upserts + one public-read policy. No table DDL, no data writes.
--
--   product-images     public read,  50 MiB, images + GLB/glTF/USDZ (NO video/*: MP4 retired for Phase 2)
--   product-documents  PRIVATE,      50 MiB, application/pdf only (customer / order documents; signed URLs only)
--   product-specs      public read,  50 MiB, application/pdf only (NEW: storefront spec / tear sheets)
--   cad-models         public read, 100 MiB, GLB/glTF/USDZ + Collada (.dae) + OBJ/MTL (.obj/.mtl)
--
-- Supersedes the caps in 20261120000000_asset_studio_buckets.sql (25 MiB images / documents).
-- Browsers NEVER write directly: every write is a server-signed upload URL (service role), so
-- NO anon/authenticated INSERT/UPDATE/DELETE/ALL policy is granted here, and product-documents
-- keeps no client policy at all.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  52428800,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
    'model/gltf-binary', 'model/gltf+json', 'model/vnd.usdz+zip',
    'application/octet-stream'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-documents',
  'product-documents',
  false,
  52428800,
  array['application/pdf']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-specs',
  'product-specs',
  true,
  52428800,
  array['application/pdf']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'cad-models',
  'cad-models',
  true,
  104857600,
  array[
    'image/jpeg', 'image/png', 'image/webp',
    'model/gltf-binary', 'model/gltf+json', 'model/vnd.usdz+zip',
    'application/octet-stream',
    'model/vnd.collada+xml', 'application/xml', 'text/xml',
    'model/obj', 'text/plain'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Public SELECT for product-specs, matching "Public read product-images" (CDN / <a href> tear sheets).
drop policy if exists "Public read product-specs" on storage.objects;
create policy "Public read product-specs"
on storage.objects
for select
to public
using (bucket_id = 'product-specs');
