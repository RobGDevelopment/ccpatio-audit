import { describe, expect, it } from "vitest";
import {
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  FLY_TABLE_ADDON_SKU,
  FLY_TABLE_PRICE_USD,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS,
  SMALL_LUMBAR_ADDON_SKU,
  SMALL_LUMBAR_PRICE_USD,
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_17_PRICE_USD,
  SQUARE_PILLOW_23_ADDON_SKU,
  SQUARE_PILLOW_23_PRICE_USD,
  WEATHER_PROOF_COVER_ADDON_SKU,
  type AssignedAddonEntry,
} from "../src/server/ecommerce/storefront-addons";
import { planStickyAddonRepair } from "../src/server/ecommerce/sticky-addon-repair-pure";

const FAMILY = "bravada armless sofa";

/** Matrix Fly Table SKU for #27660 / bravada armless sofa. */
const MATRIX_FLY = ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS[FAMILY]![0]!;

describe("planStickyAddonRepair", () => {
  it("#27660 shape: missing pillows, ADD-PRO-COV stays byte-equal (enabled false + Gray|Tan)", () => {
    expect(MATRIX_FLY.addonSku).toBe(FLY_TABLE_ADDON_SKU);
    expect(MATRIX_FLY.priceOverride).toBe(FLY_TABLE_PRICE_USD);

    const cover: AssignedAddonEntry = {
      addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
      enabled: false,
      priceOverride: 250,
      options: ["Gray", "Tan"],
      requiredChoiceLabel: "Cover Color",
    };
    const stored: AssignedAddonEntry[] = [
      { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: FLY_TABLE_PRICE_USD },
      cover,
    ];

    const plan = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-SOFA-27660",
      familyKey: FAMILY,
      assignedAddons: stored,
    });

    expect(plan.status).toBe("repair");
    expect(plan.missing).toEqual([
      {
        addonSku: SQUARE_PILLOW_23_ADDON_SKU,
        enabled: true,
        priceOverride: SQUARE_PILLOW_23_PRICE_USD,
      },
      {
        addonSku: SQUARE_PILLOW_17_ADDON_SKU,
        enabled: true,
        priceOverride: SQUARE_PILLOW_17_PRICE_USD,
      },
      {
        addonSku: SMALL_LUMBAR_ADDON_SKU,
        enabled: true,
        priceOverride: SMALL_LUMBAR_PRICE_USD,
      },
    ]);

    const afterCover = plan.after!.find((e) => e.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
    expect(afterCover).toEqual({
      addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
      enabled: false,
      priceOverride: 250,
      options: ["Gray", "Tan"],
      requiredChoiceLabel: "Cover Color",
    });
    // NEVER_SEED skips ADD-PRO-COV in the missing/operatorDisabled scan — cover is not flipped or re-seeded.
    expect(plan.missing.some((m) => m.addonSku === WEATHER_PROOF_COVER_ADDON_SKU)).toBe(false);
  });

  it("retired SKU ADD-QDR-COR → retiredDropped, absent from after", () => {
    const plan = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-A",
      familyKey: FAMILY,
      assignedAddons: [
        { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: FLY_TABLE_PRICE_USD },
        { addonSku: "ADD-QDR-COR", enabled: true, priceOverride: 40 },
        {
          addonSku: SQUARE_PILLOW_23_ADDON_SKU,
          enabled: true,
          priceOverride: SQUARE_PILLOW_23_PRICE_USD,
        },
        {
          addonSku: SQUARE_PILLOW_17_ADDON_SKU,
          enabled: true,
          priceOverride: SQUARE_PILLOW_17_PRICE_USD,
        },
        {
          addonSku: SMALL_LUMBAR_ADDON_SKU,
          enabled: true,
          priceOverride: SMALL_LUMBAR_PRICE_USD,
        },
      ],
    });

    expect(plan.status).toBe("repair");
    expect(plan.retiredDropped).toEqual(["ADD-QDR-COR"]);
    expect(plan.after!.some((e) => e.addonSku === "ADD-QDR-COR")).toBe(false);
  });

  it("operator-disabled canonical pillow stays disabled (not flipped)", () => {
    const plan = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-B",
      familyKey: FAMILY,
      assignedAddons: [
        { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: FLY_TABLE_PRICE_USD },
        {
          addonSku: SQUARE_PILLOW_23_ADDON_SKU,
          enabled: false,
          priceOverride: SQUARE_PILLOW_23_PRICE_USD,
        },
        {
          addonSku: SQUARE_PILLOW_17_ADDON_SKU,
          enabled: true,
          priceOverride: SQUARE_PILLOW_17_PRICE_USD,
        },
        {
          addonSku: SMALL_LUMBAR_ADDON_SKU,
          enabled: true,
          priceOverride: SMALL_LUMBAR_PRICE_USD,
        },
      ],
    });

    expect(plan.status).toBe("ok");
    expect(plan.operatorDisabled).toContain(SQUARE_PILLOW_23_ADDON_SKU);
    expect(plan.after).toBeNull();
    expect(plan.before!.find((e) => e.addonSku === SQUARE_PILLOW_23_ADDON_SKU)?.enabled).toBe(
      false,
    );
  });

  it("edges: [] → explicit_empty; null → matrix_fallback; FIN-TJM-TAB → molded_skip; unknown family → no_matrix", () => {
    expect(
      planStickyAddonRepair({
        globalSku: "FIN-BRV-X",
        familyKey: FAMILY,
        assignedAddons: [],
      }).status,
    ).toBe("explicit_empty");

    expect(
      planStickyAddonRepair({
        globalSku: "FIN-BRV-X",
        familyKey: FAMILY,
        assignedAddons: null,
      }).status,
    ).toBe("matrix_fallback");

    expect(
      planStickyAddonRepair({
        globalSku: "FIN-TJM-TAB",
        familyKey: FAMILY,
        assignedAddons: [{ addonSku: FLY_TABLE_ADDON_SKU, enabled: true }],
      }).status,
    ).toBe("molded_skip");

    expect(
      planStickyAddonRepair({
        globalSku: "FIN-BRV-X",
        familyKey: "completely unknown family xyz",
        assignedAddons: [{ addonSku: FLY_TABLE_ADDON_SKU, enabled: true }],
      }).status,
    ).toBe("no_matrix");
  });

  it("idempotent: re-planning after → ok", () => {
    const first = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-C",
      familyKey: FAMILY,
      assignedAddons: [
        { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: FLY_TABLE_PRICE_USD },
        {
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          enabled: false,
          priceOverride: 250,
          options: ["Gray", "Tan"],
        },
      ],
    });
    expect(first.status).toBe("repair");
    expect(first.after).toBeTruthy();

    const second = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-C",
      familyKey: FAMILY,
      assignedAddons: first.after,
    });
    expect(second.status).toBe("ok");
    expect(second.after).toBeNull();
  });

  it("ordering: existing keep order; missing appended", () => {
    const plan = planStickyAddonRepair({
      globalSku: "FIN-BRV-ARMLESS-D",
      familyKey: FAMILY,
      assignedAddons: [
        { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: FLY_TABLE_PRICE_USD },
        {
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          enabled: false,
          priceOverride: 250,
          options: ["Gray", "Tan"],
        },
      ],
    });

    expect(plan.after!.map((e) => e.addonSku)).toEqual([
      FLY_TABLE_ADDON_SKU,
      WEATHER_PROOF_COVER_ADDON_SKU,
      SQUARE_PILLOW_23_ADDON_SKU,
      SQUARE_PILLOW_17_ADDON_SKU,
      SMALL_LUMBAR_ADDON_SKU,
    ]);
  });

  it("#9449 legacy Ironwood/Dekton aliases count as present (no duplicate seed)", () => {
    const plan = planStickyAddonRepair({
      globalSku: "FIN-BRV-CLB-CHR",
      familyKey: "bravada club chair",
      assignedAddons: [
        {
          addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
          enabled: true,
          priceOverride: 200,
        },
        {
          addonSku: DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
          enabled: true,
          priceOverride: 300,
        },
        {
          addonSku: SMALL_LUMBAR_ADDON_SKU,
          enabled: true,
          priceOverride: SMALL_LUMBAR_PRICE_USD,
        },
        {
          addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
          enabled: false,
          priceOverride: 250,
          options: ["Gray", "Tan"],
        },
      ],
    });

    expect(plan.status).toBe("ok");
    expect(plan.missing).toEqual([]);
    expect(
      plan.missing.some(
        (m) =>
          m.addonSku === IRONWOOD_ACCENTS_ADDON_SKU ||
          m.addonSku === DEKTON_SIDE_ARM_ADDON_SKU,
      ),
    ).toBe(false);
    expect(plan.after).toBeNull();
  });
});
