/**
 * PR #28 — pushParentToWoo must never coerce `_w3d_enabled: "yes"` → `"1"`
 * and must never leak staging `ccpatiodev2.primeview.com` into `_w3d_model_url`
 * when surgical-pushing to www.ccpatio.com.
 */
import { describe, expect, it } from "vitest";
import {
  buildSurgicalWooPayload,
  resolveW3dEnabledMetaValue,
  resolveW3dModelUrlMetaValue,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";

const units = { weightUnit: "lb" as const, dimensionUnit: "in" as const };

function parent(overrides: Partial<HubParentInput> = {}): HubParentInput {
  return {
    sku: "FIN-BRV-LOV-SOF-60X34-PARENT",
    name: "Bravada Loveseat",
    status: "publish",
    productType: "variable",
    variations: [
      {
        sku: "FIN-BRV-LOV-SOF-60X34",
        regularPrice: "3890",
        weightLb: 70,
        lengthIn: 60,
        widthIn: 34,
        heightIn: 30,
      },
    ],
    ...overrides,
  };
}

describe("PR #28 — _w3d_enabled yes + www.ccpatio.com .obj origin", () => {
  it("resolveW3dEnabledMetaValue maps truthy tokens to yes (never 1)", () => {
    for (const v of [true, 1, "1", "yes", "YES", "true", "on"]) {
      expect(resolveW3dEnabledMetaValue({ hubValue: v })).toBe("yes");
    }
    for (const v of [false, 0, "0", "no", "false", "off"]) {
      expect(resolveW3dEnabledMetaValue({ hubValue: v })).toBe("no");
    }
  });

  it("preserves existing Woo yes without coercing to 1", () => {
    expect(
      resolveW3dEnabledMetaValue({
        hubValue: null,
        existingMeta: [{ key: "_w3d_enabled", value: "yes" }],
      }),
    ).toBe("yes");
    expect(
      resolveW3dEnabledMetaValue({
        hubValue: undefined,
        existingMeta: [{ key: "_w3d_enabled", value: "1" }],
      }),
    ).toBe("yes");
  });

  it("resolveW3dModelUrlMetaValue rewrites bare + staging hosts to www", () => {
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue:
          "https://ccpatio.com/wp-content/uploads/2023/09/3-BRAVADA-loveseat-60.obj",
      }),
    ).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2023/09/3-BRAVADA-loveseat-60.obj",
    );
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue:
          "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/19-OCEAN-sofa-72-1.obj",
      }),
    ).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/19-OCEAN-sofa-72-1.obj",
    );
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue: null,
        existingMeta: [
          {
            key: "_w3d_model_url",
            value:
              "https://ccpatio.com/wp-content/uploads/2026/05/14-BROOKLYN-sofa-72-1.obj",
          },
        ],
      }),
    ).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/14-BROOKLYN-sofa-72-1.obj",
    );
  });

  it("refuses unrelated primeview hosts (null omit) instead of leaking staging", () => {
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue: "https://other.primeview.com/wp-content/uploads/x.obj",
      }),
    ).toBeNull();
  });

  it("buildSurgicalWooPayload emits _w3d_enabled=yes and www model url", () => {
    const { product } = buildSurgicalWooPayload(
      parent({
        w3dEnabled: "1",
        w3dModelUrl:
          "https://ccpatio.com/wp-content/uploads/2023/09/3-BRAVADA-loveseat-60.obj",
      }),
      units,
    );
    const meta = product.meta_data as Array<{ key: string; value: unknown }>;
    expect(meta.find((m) => m.key === "_w3d_enabled")?.value).toBe("yes");
    expect(meta.find((m) => m.key === "_w3d_model_url")?.value).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2023/09/3-BRAVADA-loveseat-60.obj",
    );
  });

  it("buildSurgicalWooPayload re-emits existing yes + normalizes existing model url", () => {
    const { product } = buildSurgicalWooPayload(
      parent({
        existingMeta: [
          { key: "_w3d_enabled", value: "yes" },
          {
            key: "_w3d_model_url",
            value:
              "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/19-OCEAN-sofa-72-1.obj",
          },
        ],
      }),
      units,
    );
    const meta = product.meta_data as Array<{ key: string; value: unknown }>;
    expect(meta.find((m) => m.key === "_w3d_enabled")?.value).toBe("yes");
    expect(meta.find((m) => m.key === "_w3d_model_url")?.value).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/19-OCEAN-sofa-72-1.obj",
    );
    // Regression: never emit the legacy "1" token
    expect(meta.find((m) => m.key === "_w3d_enabled")?.value).not.toBe("1");
  });
});
