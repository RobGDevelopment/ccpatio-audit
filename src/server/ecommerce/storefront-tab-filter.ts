/**
 * PR #26 — Mia storefront tab eligibility (Phase 1 / Phase 2 Hold / All).
 * Routes raw vendor fabrics, canaries, and factory sub-components off the
 * customer-facing tabs into Off-Website / Factory Catalog.
 */

export type StorefrontTabId = "phase_1" | "phase_2" | "all" | "off_website";

const CANARY_RE = /^TEST-E2E-CANARY/i;
const VENDOR_FABRIC_RE = /^3P-/i;
/** Raw frame / tray / no-arms factory shells — not sellable storefront parents. */
const FACTORY_SUBPART_RE =
  /-(FRAME)($|-)|-NOARMS($|-)|-CHA-TRAY-/i;

export function isTestE2eCanarySku(sku: string | null | undefined): boolean {
  return CANARY_RE.test(String(sku ?? "").trim());
}

export function isRawVendorFabricSku(sku: string | null | undefined): boolean {
  return VENDOR_FABRIC_RE.test(String(sku ?? "").trim());
}

export function isFactorySubcomponentSku(sku: string | null | undefined): boolean {
  const s = String(sku ?? "").trim().toUpperCase();
  if (!s) return false;
  return FACTORY_SUBPART_RE.test(s);
}

/**
 * True when the SKU must never appear in Phase 1 / Phase 2 (Hold) / All
 * storefront product tabs (still visible under Off-Website / Factory Catalog).
 */
export function isExcludedFromMiaStorefrontTabs(
  sku: string | null | undefined,
): boolean {
  const s = String(sku ?? "").trim();
  if (!s) return true;
  return (
    isTestE2eCanarySku(s) ||
    isRawVendorFabricSku(s) ||
    isFactorySubcomponentSku(s)
  );
}

export function belongsOnStorefrontTab(
  input: {
    globalSku: string;
    launchPhase?: string | null;
  },
  tab: StorefrontTabId,
): boolean {
  const sku = input.globalSku;
  if (tab === "off_website") {
    return isExcludedFromMiaStorefrontTabs(sku);
  }
  if (isExcludedFromMiaStorefrontTabs(sku)) return false;
  const phase = String(input.launchPhase ?? "")
    .trim()
    .toLowerCase();
  if (tab === "phase_1") return phase === "phase_1";
  if (tab === "phase_2") return phase === "later" || phase === "phase_2";
  return true; // all
}
