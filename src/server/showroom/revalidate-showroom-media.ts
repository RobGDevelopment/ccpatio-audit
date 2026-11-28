import { revalidatePath } from "next/cache";

/** Showroom / BOM surfaces that render stock card images + certified badges. */
export const SHOWROOM_MEDIA_REVALIDATE_PATHS = [
  "/embed/showroom",
  "/showroom",
  "/embed/factory-bom",
] as const;

/**
 * Bust the Next.js route cache for every surface that shows inventory media.
 * Call after a media certify / promote / crop / catalog-image save so the
 * showroom picks up new swatches and photos without waiting for a redeploy.
 *
 * Only the "called outside a Next.js request" invariant (scripts, unit tests) is
 * tolerated; any other failure is rethrown so a cache bust can never silently fail.
 */
export function revalidateShowroomMedia(): void {
  for (const path of SHOWROOM_MEDIA_REVALIDATE_PATHS) {
    try {
      revalidatePath(path);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (/static generation store|outside (?:of )?(?:a )?(?:request|next)/i.test(message)) {
        return;
      }
      throw error;
    }
  }
}
