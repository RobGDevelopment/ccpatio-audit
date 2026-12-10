/**
 * PR #13.1 P0 Step-1 price-floor hold (PURE: no I/O, no env, no clock).
 *
 * A Woo line whose PRE-COUPON unit price (`subtotal / quantity`, so a legitimate coupon never
 * trips it) is below $25, or below 45% of the lower of the catalog regular MSRP and the approved
 * sale price, is a pricing anomaly (plugin edit, bad import, tampered cart). The order is held
 * BEFORE Katana: `PRICE_FLOOR_ANOMALY_HOLD` is written to `dlq_events` and the run stops.
 *
 * Exempt: `ADD-*` accessories (legitimately cheap) and the whitelisted canary SKUs.
 * `loadPriceFloorReferences` is the only I/O and imports the database lazily, so the pure
 * evaluator stays importable without a connection.
 */

export const PRICE_FLOOR_ANOMALY_HOLD = "PRICE_FLOOR_ANOMALY_HOLD" as const;
export const PRICE_FLOOR_ABSOLUTE_MIN_CENTS = 2500;
export const PRICE_FLOOR_MIN_PERCENT_OF_REFERENCE = 45;
export const PRICE_FLOOR_EXEMPT_PREFIXES = ["ADD-"] as const;
/** `FIN-TST-CANARY-01` is `CANARY_WRITE_THROUGH_SKU` (test-order-markers.ts, which imports the DB). */
export const PRICE_FLOOR_WHITELIST_SKUS: ReadonlySet<string> = new Set([
  "CANARY-TEST-DO-NOT-BUILD",
  "FIN-TST-CANARY-01",
]);

export type PriceFloorReference = {
  /** Catalog regular MSRP in cents (lowest frame option), or null when unknown. */
  regularMsrpCents: number | null;
  /** Approved, unexpired sale price in cents, or null. */
  approvedSalePriceCents: number | null;
};

export type PriceFloorLine = {
  sku?: string | null;
  quantity?: number | null;
  /** Woo pre-coupon line subtotal (ex tax), e.g. "1299.00". */
  subtotal?: string | number | null;
  total?: string | number | null;
};

export type PriceFloorViolation = {
  lineIndex: number;
  sku: string;
  preCouponUnitCents: number;
  floorCents: number;
  rule: "absolute_min" | "percent_of_reference" | "unpriced";
  referenceCents: number | null;
};

export type PriceFloorDecision =
  | { hold: false; checkedLines: number }
  | { hold: true; code: typeof PRICE_FLOOR_ANOMALY_HOLD; violations: PriceFloorViolation[]; message: string };

export function isPriceFloorExemptSku(sku: string | null | undefined): boolean {
  const clean = String(sku ?? "").trim().toUpperCase();
  if (!clean) return false;
  if (PRICE_FLOOR_WHITELIST_SKUS.has(clean)) return true;
  return PRICE_FLOOR_EXEMPT_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

/** Money string / number -> integer cents (string math, never a float running total). */
export function moneyToCents(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const text = String(raw).replace(/[$,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2})\d*)?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

/** Lowest of the known references, or null when the catalog has none. */
export function priceFloorReferenceCents(ref: PriceFloorReference | null | undefined): number | null {
  const values = [ref?.regularMsrpCents, ref?.approvedSalePriceCents].filter(
    (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0,
  );
  return values.length > 0 ? Math.min(...values) : null;
}

export function evaluatePriceFloor(input: {
  lines: readonly PriceFloorLine[];
  /** Keyed by upper-cased storefront SKU. */
  references: ReadonlyMap<string, PriceFloorReference>;
}): PriceFloorDecision {
  const violations: PriceFloorViolation[] = [];
  let checked = 0;
  input.lines.forEach((line, lineIndex) => {
    const sku = String(line.sku ?? "").trim();
    if (isPriceFloorExemptSku(sku)) return;
    checked += 1;
    const quantity = typeof line.quantity === "number" && line.quantity > 0 ? line.quantity : 1;
    const subtotalCents = moneyToCents(line.subtotal) ?? moneyToCents(line.total);
    const referenceCents = priceFloorReferenceCents(input.references.get(sku.toUpperCase()));
    if (subtotalCents === null) {
      violations.push({
        lineIndex,
        sku,
        preCouponUnitCents: 0,
        floorCents: PRICE_FLOOR_ABSOLUTE_MIN_CENTS,
        rule: "unpriced",
        referenceCents,
      });
      return;
    }
    const unitCents = Math.round(subtotalCents / quantity);
    if (unitCents < PRICE_FLOOR_ABSOLUTE_MIN_CENTS) {
      violations.push({
        lineIndex,
        sku,
        preCouponUnitCents: unitCents,
        floorCents: PRICE_FLOOR_ABSOLUTE_MIN_CENTS,
        rule: "absolute_min",
        referenceCents,
      });
      return;
    }
    if (referenceCents !== null && unitCents * 100 < referenceCents * PRICE_FLOOR_MIN_PERCENT_OF_REFERENCE) {
      violations.push({
        lineIndex,
        sku,
        preCouponUnitCents: unitCents,
        floorCents: Math.ceil((referenceCents * PRICE_FLOOR_MIN_PERCENT_OF_REFERENCE) / 100),
        rule: "percent_of_reference",
        referenceCents,
      });
    }
  });
  if (violations.length === 0) return { hold: false, checkedLines: checked };
  const summary = violations
    .map((v) => `${v.sku || `line#${v.lineIndex + 1}`} unit ${v.preCouponUnitCents}c < floor ${v.floorCents}c (${v.rule})`)
    .join("; ");
  return {
    hold: true,
    code: PRICE_FLOOR_ANOMALY_HOLD,
    violations,
    message: `${PRICE_FLOOR_ANOMALY_HOLD}: ${summary}`.slice(0, 900),
  };
}

/**
 * Catalog references from `ecommerce_listings` (by storefront `woo_sku`, then `global_sku`):
 * regular MSRP = lower of steel / aluminum grid price; approved sale = `sale_price` while
 * `sale_ends_at` is unset or in the future. Keys are upper-cased SKUs.
 */
export async function loadPriceFloorReferences(
  skus: readonly string[],
  nowMs: number = Date.now(),
): Promise<Map<string, PriceFloorReference>> {
  const wanted = [...new Set(skus.map((s) => s.trim()).filter((s) => s && !isPriceFloorExemptSku(s)))];
  const out = new Map<string, PriceFloorReference>();
  if (wanted.length === 0) return out;
  const [{ getDb }, { ecommerce_listings }, { and, inArray, isNull, or }] = await Promise.all([
    import("@/server/db/client"),
    import("@/server/db/schema"),
    import("drizzle-orm"),
  ]);
  const rows = await getDb()
    .select({
      woo_sku: ecommerce_listings.woo_sku,
      global_sku: ecommerce_listings.global_sku,
      steel_msrp: ecommerce_listings.steel_msrp,
      aluminum_msrp: ecommerce_listings.aluminum_msrp,
      sale_price: ecommerce_listings.sale_price,
      sale_ends_at: ecommerce_listings.sale_ends_at,
    })
    .from(ecommerce_listings)
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        or(inArray(ecommerce_listings.woo_sku, wanted), inArray(ecommerce_listings.global_sku, wanted)),
      ),
    );
  const positive = (raw: string | null): number | null => {
    const cents = moneyToCents(raw);
    return cents !== null && cents > 0 ? cents : null;
  };
  for (const row of rows) {
    const msrps = [positive(row.steel_msrp), positive(row.aluminum_msrp)].filter((v): v is number => v !== null);
    const saleActive = !row.sale_ends_at || row.sale_ends_at.getTime() > nowMs;
    const ref: PriceFloorReference = {
      regularMsrpCents: msrps.length > 0 ? Math.min(...msrps) : null,
      approvedSalePriceCents: saleActive ? positive(row.sale_price) : null,
    };
    for (const key of [row.woo_sku, row.global_sku]) {
      const upper = key?.trim().toUpperCase();
      if (upper && !out.has(upper)) out.set(upper, ref);
    }
  }
  return out;
}
