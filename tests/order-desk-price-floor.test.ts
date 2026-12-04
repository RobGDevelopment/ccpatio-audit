import { describe, expect, it } from "vitest";
import { MAKE_FURNITURE_MIN_REGULAR_PRICE } from "@/server/woocommerce/make-furniture-price-floor";
import {
  assertOrderDeskPriceFloor,
  checkOrderDeskLinePriceFloor,
  priceFloorOverrideAllowed,
} from "@/server/quotes/order-desk-price-floor";

describe("Order Desk catalog price floor", () => {
  it("blocks catalog lines below Hub MSRP", () => {
    const violation = checkOrderDeskLinePriceFloor({
      lineKind: "configured",
      sku: "FIN-BRV-ARM-SOF-72X34",
      unitPrice: "199.00",
      catalogMsrp: "2499.00",
      description: "Bravada sofa",
    });
    expect(violation).not.toBeNull();
    expect(violation?.floor).toBe(2499);
    expect(violation?.reason).toMatch(/Hub MSRP floor/);
  });

  it("allows catalog lines at or above Hub MSRP", () => {
    expect(
      checkOrderDeskLinePriceFloor({
        lineKind: "stock_hold",
        sku: "FIN-BRV-ARM-SOF-72X34",
        unitPrice: "2499.00",
        catalogMsrp: "2499.00",
      }),
    ).toBeNull();
    expect(
      checkOrderDeskLinePriceFloor({
        lineKind: "configured",
        sku: "FIN-BRV-ARM-SOF-72X34",
        unitPrice: "2599.00",
        catalogMsrp: "2499.00",
      }),
    ).toBeNull();
  });

  it("skips custom lines even when cheap", () => {
    expect(
      checkOrderDeskLinePriceFloor({
        lineKind: "custom",
        sku: "CUSTOM-1",
        unitPrice: "1.00",
        catalogMsrp: "5000.00",
      }),
    ).toBeNull();
  });

  it("enforces Make-furniture absolute floor when MSRP is missing", () => {
    const violation = checkOrderDeskLinePriceFloor({
      lineKind: "configured",
      sku: "FIN-BRV-SGL-CHS",
      unitPrice: "25.00",
      catalogMsrp: null,
      description: "Chaise",
    });
    expect(violation).not.toBeNull();
    expect(violation?.floor).toBe(MAKE_FURNITURE_MIN_REGULAR_PRICE);
  });

  it("fails closed without override and passes with Ops_Manager override", () => {
    const lines = [
      {
        lineKind: "configured" as const,
        sku: "FIN-BRV-ARM-SOF-72X34",
        unitPrice: "100.00",
        catalogMsrp: "2499.00",
      },
    ];
    const blocked = assertOrderDeskPriceFloor({ lines });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error).toBe("price_floor_violation");

    const allowed = assertOrderDeskPriceFloor({
      lines,
      override: {
        reason: "Showroom demo discount approved by GM",
        email: "ops@ccpatio.com",
        role: "Ops_Manager",
      },
    });
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;
    expect(allowed.overridden).toBe(true);
  });

  it("rejects embed principal and Designer overrides", () => {
    expect(
      priceFloorOverrideAllowed({
        reason: "please",
        email: "ghl-embed@ccpatio.com",
        role: "SuperAdmin",
      }),
    ).toBe(false);
    expect(
      priceFloorOverrideAllowed({
        reason: "please",
        email: "rep@ccpatio.com",
        role: "Designer",
      }),
    ).toBe(false);
    expect(
      priceFloorOverrideAllowed({
        reason: "",
        email: "ops@ccpatio.com",
        role: "Ops_Manager",
      }),
    ).toBe(false);
  });
});
