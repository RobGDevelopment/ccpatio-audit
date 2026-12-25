/**
 * Phase 7 (Workstream 1) — one public spelling per curated third-party brand.
 *
 * Pure (no DB, no network, no internal brand config). Re-exported by
 * `public-catalog-feeds.ts` so Google Merchant XML, JSON-LD, `llms.txt`, `llms-full.txt` and the
 * storefront displays all print the same brand name. Kept in its own module so the lead-time
 * resolver (imported by the Woo push path) can normalise vendor keys without importing the feed
 * loader and its database dependencies.
 */

/** The single public brand name for every "Tenjam Baja ..." vendor spelling. */
export const TENJAM_PUBLIC_BRAND = "Tenjam" as const;

/** The legacy vendor row value that `normalizeCatalogVendorNamesAction` rewrites. */
export const TENJAM_LEGACY_VENDOR_NAME = "Tenjam Baja Furniture" as const;

/**
 * `"Tenjam Baja Furniture"`, `"TENJAM  baja furniture"`, `"Tenjam Baja"`, `"Tenjam-Baja Furniture Co."`
 * → `"Tenjam"`. Any other value is trimmed and whitespace-collapsed; null/blank → `""`.
 */
export function normalizePublicVendorBrandName(raw: string | null | undefined): string {
  const text = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  // Stage 4 QC: any spacing, including none ("TenjamBaja Furniture", "Tenjam_Baja", "Tenjam.").
  const letters = text.toLowerCase().replace(/[^a-z]/g, "");
  if (letters === "tenjam" || letters.startsWith("tenjambaja")) return TENJAM_PUBLIC_BRAND;
  return text;
}

/** Terms that must never reach customer output (kept local: never imports the staff brand file). */
const BANNED_CUSTOMER_TERMS = ["Anvil", "GB Industries"] as const;

/** True when customer-facing text would leak an internal staff-platform brand term. */
export function containsBannedBrandTerm(text: string): boolean {
  return BANNED_CUSTOMER_TERMS.some((term) =>
    new RegExp(`\\b${term.replace(/\s+/g, "\\s+")}\\b`, "i").test(text ?? ""),
  );
}

/** Case-insensitive vendor key used for `vendor` lead-time rules (`"tenjam"`). */
export function vendorRuleKey(raw: string | null | undefined): string {
  return normalizePublicVendorBrandName(raw).toLowerCase();
}
