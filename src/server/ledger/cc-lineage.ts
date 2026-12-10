/**
 * PR #13.1 CC-LINEAGE stamp on QBO `PrivateNote` (PURE).
 *
 *   [CC-LINEAGE|wooOrderId=31000|paymentId=pi_3Qx|source=woocommerce|coupons=SPRING10,VIP|attr=utm:google]
 *
 * Accounting can trace any JournalEntry back to the Woo order / Clover payment, the coupons
 * that discounted it, and the storefront attribution, without opening the Hub. Values are
 * stripped of the `|`, `[`, `]` and `=` delimiters so the stamp always parses.
 */

export const CC_LINEAGE_TAG = "CC-LINEAGE" as const;
/** QBO `PrivateNote` max length is 4000; keep headroom for the base note. */
export const QBO_PRIVATE_NOTE_MAX = 3900;
const VALUE_MAX = 120;

export type CcLineage = {
  wooOrderId?: string | number | null;
  paymentId?: string | null;
  source: string;
  coupons?: ReadonlyArray<string | null | undefined> | null;
  attr?: string | null;
};

function clean(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[|[\]=\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, VALUE_MAX);
}

export function formatCcLineage(lineage: CcLineage): string {
  const coupons = (lineage.coupons ?? [])
    .map(clean)
    .filter(Boolean)
    .map((code) => code.replace(/,/g, " "))
    .join(",");
  const fields: Array<[string, string]> = [
    ["wooOrderId", clean(lineage.wooOrderId)],
    ["paymentId", clean(lineage.paymentId)],
    ["source", clean(lineage.source) || "unknown"],
    ["coupons", coupons],
    ["attr", clean(lineage.attr)],
  ];
  return `[${CC_LINEAGE_TAG}|${fields.map(([k, v]) => `${k}=${v}`).join("|")}]`;
}

/**
 * Appends the lineage stamp to a PrivateNote (` | ` separated), replacing any previous stamp
 * so a replay never stacks two. The base note is trimmed first so the stamp always survives
 * the 3900-char cap.
 */
export function appendCcLineagePrivateNote(note: string | null | undefined, lineage: CcLineage): string {
  const stamp = formatCcLineage(lineage);
  const base = String(note ?? "")
    .replace(/\s*\|?\s*\[CC-LINEAGE\|[^\]]*\]/g, "")
    .trim();
  const room = QBO_PRIVATE_NOTE_MAX - stamp.length - 3;
  const trimmed = base.length > room ? base.slice(0, Math.max(0, room)).trim() : base;
  return trimmed ? `${trimmed} | ${stamp}` : stamp;
}

/** Coupon codes from Woo `coupon_lines[].code`. */
export function wooCouponCodes(couponLines: unknown): string[] {
  if (!Array.isArray(couponLines)) return [];
  return couponLines
    .map((row) => (row && typeof row === "object" ? (row as { code?: unknown }).code : null))
    .filter((code): code is string => typeof code === "string" && code.trim().length > 0)
    .map((code) => code.trim());
}

/** Storefront attribution from Woo order-attribution meta (`source_type:utm_source`), or null. */
export function wooAttributionFromMeta(meta: unknown): string | null {
  if (!Array.isArray(meta)) return null;
  const read = (key: string): string => {
    const row = meta.find((m) => m && typeof m === "object" && (m as { key?: unknown }).key === key) as
      | { value?: unknown }
      | undefined;
    return typeof row?.value === "string" ? row.value.trim() : "";
  };
  const sourceType = read("_wc_order_attribution_source_type");
  const utmSource = read("_wc_order_attribution_utm_source");
  const parts = [sourceType, utmSource].filter(Boolean);
  return parts.length > 0 ? parts.join(":") : null;
}
