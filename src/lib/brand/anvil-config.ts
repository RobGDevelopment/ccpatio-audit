/**
 * Phase 2.5 internal platform brand configuration (ADR-2b.1).
 * Pure and import-free. INTERNAL STAFF SURFACES ONLY.
 *
 * Strict 7-importer allow-list:
 *   1. src/app/(phone)/m/layout.tsx
 *   2. src/app/(phone)/m/login/page.tsx
 *   3. src/app/(phone)/m/apps/page.tsx
 *   4. src/app/(phone)/m/page.tsx
 *   5. src/app/manifest.ts
 *   6. src/app/(phone)/m/icon/[size]/route.tsx
 *   7. scripts/qa/generate-phase-qc-pdf.ts
 *
 * Customer-facing outputs must say "CC Patio" only and never contain these terms.
 */

export const ANVIL_APP_NAME = "Anvil — CC Patio";
export const ANVIL_SHORT_NAME = "Anvil";
export const ANVIL_WORKSPACE_BADGE = "Workspace: CC Patio";
export const ANVIL_ATTRIBUTION = "Anvil · By GB Industries, LLC · Licensed Workspace: CC Patio";
export const ANVIL_ICON_MARK = "A";
export const ANVIL_APP_DESCRIPTION = "Anvil for CC Patio showroom, shop and catalog staff.";

/** Terms that must never appear in customer-facing documents, messages, feeds or pages. */
export const CUSTOMER_BANNED_BRAND_TERMS = ["Anvil", "GB Industries"] as const;

/** Case-insensitive, whole-word scan; returns the banned terms found (empty array = clean). */
export function findInternalBrandLeak(text: string): string[] {
  const body = text ?? "";
  return CUSTOMER_BANNED_BRAND_TERMS.filter((term) =>
    new RegExp(`\\b${term.replace(/\s+/g, "\\s+")}\\b`, "i").test(body),
  );
}
