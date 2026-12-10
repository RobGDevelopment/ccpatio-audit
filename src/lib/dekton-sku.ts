/**
 * Unify Dekton slab SKU keys across hold writes and availability reads.
 * Catalog / BOM rows mix `DKT-*` with Katana stone prefixes `STN-DKT-*`.
 */
export function canonicalizeDektonSlabSku(rawSku: string): string {
  const upper = String(rawSku ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!upper) return "";
  if (upper.startsWith("STN-DKT-")) return upper;
  if (upper.startsWith("DKT-")) return `STN-${upper}`;
  if (upper.startsWith("STN-DKT"))
    return upper.includes("-") ? upper : `STN-DKT-${upper.slice(7)}`;
  return upper;
}

/** Match either the canonical STN-DKT-* form or the short DKT-* alias. */
export function dektonSkuAliases(rawSku: string): string[] {
  const canonical = canonicalizeDektonSlabSku(rawSku);
  if (!canonical) return [];
  const short = canonical.startsWith("STN-") ? canonical.slice(4) : canonical;
  return [...new Set([canonical, short].filter(Boolean))];
}

export function isDektonSlabSku(rawSku: string): boolean {
  const upper = String(rawSku ?? "")
    .trim()
    .toUpperCase();
  return upper.startsWith("STN-DKT-") || upper.startsWith("DKT-");
}
