/**
 * Order Desk catalog price-floor circuit breaker.
 * Blocks freeze/send when a configured/stock_hold line is below Hub MSRP
 * (and the Make-furniture absolute floor) unless Ops_Manager/SuperAdmin overrides.
 */

import {
  checkMakeFurniturePriceFloor,
  MAKE_FURNITURE_MIN_REGULAR_PRICE,
  parseMoney,
} from "@/server/woocommerce/make-furniture-price-floor";
import { commercialOverrideAllowed } from "@/server/quotes/override-role";
import { snapshotMsrp } from "@/server/quotes/msrp";
import type { QuoteLineKind } from "@/server/db/schema";

export type OrderDeskPriceFloorViolation = {
  sku: string;
  unitPrice: number;
  floor: number;
  reason: string;
};

export type OrderDeskPriceFloorOverride = {
  reason: string;
  email: string | null;
  role: string | null;
};

export type OrderDeskPriceFloorLine = {
  lineKind: QuoteLineKind;
  sku: string;
  unitPrice: string | null;
  /** Hub catalog MSRP snapshot when known. */
  catalogMsrp?: string | null;
  description?: string | null;
};

function reasonText(reason: string | null | undefined): string | null {
  const text = reason?.trim() ?? "";
  if (text.length < 1 || text.length > 500) return null;
  return text;
}

/** True when the actor may authorize a below-floor send. */
export function priceFloorOverrideAllowed(
  override: OrderDeskPriceFloorOverride | null | undefined,
): boolean {
  if (!override) return false;
  if (!reasonText(override.reason)) return false;
  return commercialOverrideAllowed({
    email: override.email,
    role: override.role,
  });
}

/**
 * Returns a violation when a catalog line is below its Hub MSRP floor
 * or the Make-furniture absolute minimum. Custom lines are out of scope.
 */
export function checkOrderDeskLinePriceFloor(
  line: OrderDeskPriceFloorLine,
): OrderDeskPriceFloorViolation | null {
  if (line.lineKind === "custom") return null;

  const sku = line.sku.trim().toUpperCase();
  const price = parseMoney(line.unitPrice);
  if (price == null) {
    // Unpriced lines are rejected earlier as `unpriced_line`.
    return null;
  }

  const msrpSnap = snapshotMsrp(line.catalogMsrp ?? null);
  if (msrpSnap.unitPrice != null) {
    const floor = Number(msrpSnap.unitPrice);
    if (Number.isFinite(floor) && price + 1e-9 < floor) {
      return {
        sku,
        unitPrice: price,
        floor,
        reason: `Catalog line ${sku} unit price $${price.toFixed(2)} is below Hub MSRP floor $${floor.toFixed(2)} — Ops_Manager/SuperAdmin override required to send.`,
      };
    }
  }

  const makeViolation = checkMakeFurniturePriceFloor({
    sku,
    regularPrice: price,
    productName: line.description,
  });
  if (makeViolation) {
    return {
      sku: makeViolation.sku,
      unitPrice: Number.isFinite(makeViolation.regularPrice)
        ? makeViolation.regularPrice
        : price,
      floor: MAKE_FURNITURE_MIN_REGULAR_PRICE,
      reason: `Catalog line ${sku} unit price $${price.toFixed(2)} is below the $${MAKE_FURNITURE_MIN_REGULAR_PRICE} Make-furniture floor — Ops_Manager/SuperAdmin override required to send.`,
    };
  }

  return null;
}

export function findOrderDeskPriceFloorViolations(
  lines: ReadonlyArray<OrderDeskPriceFloorLine>,
): OrderDeskPriceFloorViolation[] {
  const out: OrderDeskPriceFloorViolation[] = [];
  for (const line of lines) {
    const violation = checkOrderDeskLinePriceFloor(line);
    if (violation) out.push(violation);
  }
  return out;
}

/**
 * Fail-closed unless no violations or a valid commercial override is attached.
 */
export function assertOrderDeskPriceFloor(input: {
  lines: ReadonlyArray<OrderDeskPriceFloorLine>;
  override?: OrderDeskPriceFloorOverride | null;
}):
  | { ok: true; overridden: boolean; violations: OrderDeskPriceFloorViolation[] }
  | {
      ok: false;
      error: "price_floor_violation";
      violations: OrderDeskPriceFloorViolation[];
    } {
  const violations = findOrderDeskPriceFloorViolations(input.lines);
  if (violations.length === 0) {
    return { ok: true, overridden: false, violations: [] };
  }
  if (priceFloorOverrideAllowed(input.override)) {
    return { ok: true, overridden: true, violations };
  }
  return { ok: false, error: "price_floor_violation", violations };
}
