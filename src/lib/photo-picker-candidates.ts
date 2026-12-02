/**
 * Pure helpers for multi-source product photo candidate discovery and
 * line-item photo picker actions (Phase L).
 * No DB / network — callers supply already-loaded URLs from Woo, Hub, Katana/CAD, Drizzle.
 */

export type PhotoCandidateSource =
  | "woo"
  | "hub"
  | "katana"
  | "drizzle"
  | "cad";

export type PhotoCandidateRole =
  | "primary"
  | "gallery"
  | "poster"
  | "variation"
  | "render"
  | "swatch";

export type PhotoCandidate = {
  id: string;
  url: string;
  source: PhotoCandidateSource;
  role: PhotoCandidateRole;
  label: string;
};

export type PhotoCandidateInput = {
  /** finished_goods_catalog.image_url */
  hubImageUrl?: string | null;
  /** ecommerce_listings.model_3d_poster_url */
  posterUrl?: string | null;
  /** ecommerce_listings.gallery_image_urls */
  galleryUrls?: string[] | null;
  /** Woo featured / first image */
  wooPrimaryUrl?: string | null;
  /** Woo gallery (remaining images) */
  wooGalleryUrls?: string[] | null;
  /** Variation image URLs from Woo */
  wooVariationUrls?: string[] | null;
  /** CAD revision render_urls / thumbnails */
  cadRenderUrls?: string[] | null;
  /** Katana / ERP reference image if present */
  katanaImageUrl?: string | null;
  /** Any extra Drizzle/catalog URLs (addons, lineage mirrors) */
  drizzleUrls?: string[] | null;
};

const SOURCE_LABEL: Record<PhotoCandidateSource, string> = {
  woo: "WooCommerce",
  hub: "Hub Storage",
  katana: "Katana / ERP",
  drizzle: "Drizzle / Catalog",
  cad: "CAD / Lineage",
};

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  if (/\.(glb|gltf|usdz)(\?|$)/i.test(s)) return null;
  return s;
}

function pushUnique(
  out: PhotoCandidate[],
  seen: Set<string>,
  url: string | null | undefined,
  source: PhotoCandidateSource,
  role: PhotoCandidateRole,
  labelSuffix?: string,
): void {
  const cleaned = cleanUrl(url);
  if (!cleaned) return;
  const key = cleaned.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  const base = SOURCE_LABEL[source];
  out.push({
    id: `${source}:${role}:${out.length}`,
    url: cleaned,
    source,
    role,
    label: labelSuffix ? `${base} · ${labelSuffix}` : base,
  });
}

/** Deduped candidate list ordered Woo → Hub → poster/gallery → CAD → Katana → Drizzle. */
export function collectPhotoCandidates(
  input: PhotoCandidateInput,
): PhotoCandidate[] {
  const out: PhotoCandidate[] = [];
  const seen = new Set<string>();

  pushUnique(out, seen, input.wooPrimaryUrl, "woo", "primary", "Featured");
  for (const [i, u] of (input.wooGalleryUrls ?? []).entries()) {
    pushUnique(out, seen, u, "woo", "gallery", `Gallery ${i + 1}`);
  }
  for (const [i, u] of (input.wooVariationUrls ?? []).entries()) {
    pushUnique(out, seen, u, "woo", "variation", `Variation ${i + 1}`);
  }

  pushUnique(out, seen, input.hubImageUrl, "hub", "primary", "Primary");
  pushUnique(out, seen, input.posterUrl, "hub", "poster", "3D Poster");
  for (const [i, u] of (input.galleryUrls ?? []).entries()) {
    pushUnique(out, seen, u, "hub", "gallery", `Gallery ${i + 1}`);
  }

  for (const [i, u] of (input.cadRenderUrls ?? []).entries()) {
    pushUnique(out, seen, u, "cad", "render", `Render ${i + 1}`);
  }

  pushUnique(out, seen, input.katanaImageUrl, "katana", "primary", "Reference");

  for (const [i, u] of (input.drizzleUrls ?? []).entries()) {
    pushUnique(out, seen, u, "drizzle", "primary", `Record ${i + 1}`);
  }

  return out;
}

export function isImageDiffField(field: string): boolean {
  return field === "image_url" || field === "gallery_images";
}

export function looksLikeImageUrl(v: string | number | null | undefined): boolean {
  if (v == null || typeof v !== "string") return false;
  const s = v.trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s) && !/\.(glb|gltf|usdz)(\?|$)/i.test(s)) return true;
  return /\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(s);
}

/** Split a newline- or pipe-joined gallery summary into individual image URLs. */
export function splitGallerySummary(
  v: string | number | null | undefined,
): string[] {
  if (v == null || typeof v !== "string") return [];
  return v
    .split(/\n+|\s*\|\s*/)
    .map((s) => s.trim())
    .filter((s) => looksLikeImageUrl(s));
}

export function joinGallerySummary(urls: string[] | null | undefined): string | null {
  const cleaned = (urls ?? [])
    .map((u) => cleanUrl(u))
    .filter((u): u is string => Boolean(u));
  if (cleaned.length === 0) return null;
  return cleaned.join("\n");
}

export type LineItemPhotoAction =
  | "select_existing"
  | "upload_new"
  | "tune_crop"
  | "set_main"
  | "remove_clear";

export const LINE_ITEM_PHOTO_ACTIONS: ReadonlyArray<{
  id: LineItemPhotoAction;
  label: string;
}> = [
  { id: "select_existing", label: "Select Existing" },
  { id: "upload_new", label: "Upload New File" },
  { id: "tune_crop", label: "Tune / Crop / Re-Crop" },
  { id: "set_main", label: "Set as Main Image" },
  { id: "remove_clear", label: "Remove / Clear Image" },
];
