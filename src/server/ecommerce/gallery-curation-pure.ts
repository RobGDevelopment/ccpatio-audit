/**
 * Phase 5.1 — pure helpers for operator-curated product galleries.
 *
 * When an operator deletes or re-orders gallery photos in Hub, the listing's
 * `operator_locked_fields` gains {@link GALLERY_CURATED_LOCK_KEY}. That marker:
 *  - keeps the fill-empty Woo harvest from re-filling a gallery the operator
 *    emptied on purpose (`canHarvestListingField` already honours operator locks), and
 *  - tells the Hub → Woo push to send Hub's exact curated image list, so a photo
 *    deleted in Hub is genuinely removed from WooCommerce on the next push.
 * No DDL: the marker lives in the existing `operator_locked_fields` JSONB.
 */

export const GALLERY_CURATED_LOCK_KEY = "gallery_image_urls" as const;

export function isGalleryCuratedByOperator(
  operatorLockedFields: readonly unknown[] | null | undefined,
): boolean {
  return (operatorLockedFields ?? []).some(
    (k) => typeof k === "string" && k.trim() === GALLERY_CURATED_LOCK_KEY,
  );
}

/** Add the curated-gallery marker without duplicating or dropping other locks. */
export function withGalleryCuratedLock(
  operatorLockedFields: readonly unknown[] | null | undefined,
): string[] {
  const out = (operatorLockedFields ?? []).filter(
    (k): k is string => typeof k === "string" && k.trim().length > 0,
  );
  return out.includes(GALLERY_CURATED_LOCK_KEY) ? out : [...out, GALLERY_CURATED_LOCK_KEY];
}

const urlKey = (u: string) => u.trim().toLowerCase();

export type GalleryPermutationCheck =
  | { ok: true; urls: string[] }
  | { ok: false; error: string };

/**
 * Strict set-permutation check for a gallery re-order: `next` must contain every
 * stored URL exactly once and nothing else (no additions, no omissions, no
 * duplicates). Comparison is trimmed + case-insensitive; the stored spelling of
 * each URL is what gets written back.
 */
export function validateGalleryPermutation(
  stored: readonly unknown[] | null | undefined,
  next: readonly unknown[] | null | undefined,
): GalleryPermutationCheck {
  const storedUrls = (stored ?? []).filter(
    (u): u is string => typeof u === "string" && u.trim().length > 0,
  );
  if (!Array.isArray(next)) {
    return { ok: false, error: "Gallery order must be a list of image URLs." };
  }
  const nextUrls = next.map((u) => (typeof u === "string" ? u.trim() : ""));
  if (nextUrls.some((u) => !u)) {
    return { ok: false, error: "Gallery order contains an empty image URL." };
  }
  const storedByKey = new Map<string, string>();
  for (const u of storedUrls) {
    if (!storedByKey.has(urlKey(u))) storedByKey.set(urlKey(u), u.trim());
  }
  const seen = new Set<string>();
  for (const u of nextUrls) {
    const k = urlKey(u);
    if (seen.has(k)) {
      return { ok: false, error: "Gallery order lists the same photo twice." };
    }
    seen.add(k);
    if (!storedByKey.has(k)) {
      return { ok: false, error: "Gallery order includes a photo that is not on this product." };
    }
  }
  if (seen.size !== storedByKey.size || nextUrls.length !== storedByKey.size) {
    return { ok: false, error: "Gallery order is missing a photo from this product." };
  }
  return { ok: true, urls: nextUrls.map((u) => storedByKey.get(urlKey(u))!) };
}

/** Move one gallery URL one step left or right (pure, case-insensitive match). */
export function moveGalleryUrl(
  urls: readonly string[],
  url: string,
  direction: "left" | "right",
): string[] {
  const list = [...urls];
  const idx = list.findIndex((u) => urlKey(u) === urlKey(url));
  if (idx < 0) return list;
  const swap = direction === "left" ? idx - 1 : idx + 1;
  if (swap < 0 || swap >= list.length) return list;
  const tmp = list[idx]!;
  list[idx] = list[swap]!;
  list[swap] = tmp;
  return list;
}
