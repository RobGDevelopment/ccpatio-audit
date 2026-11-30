import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";

function baseOrder(meta: unknown[]) {
  return {
    id: 30360,
    status: "processing",
    currency: "USD",
    total: "100.00",
    date_created_gmt: "2026-11-30T00:00:00",
    date_modified_gmt: "2026-11-30T00:00:00",
    billing: { email: "buyer@example.com" },
    shipping: {},
    line_items: [
      {
        id: 1,
        name: "Bravada Club Chair",
        product_id: 9449,
        quantity: 1,
        sku: "FIN-BRV-CLB-CHA-34X34",
        meta_data: meta,
      },
    ],
  };
}

describe("Woo ingress display_value coercion (WAPF)", () => {
  it("accepts object display_value on _wapf_meta (live quarantine shape for 30360/30258)", () => {
    const parsed = parseWooOrderWebhook(
      baseOrder([
        {
          id: 1,
          key: "_wapf_meta",
          value: { fields: {} },
          display_key: "WAPF",
          display_value: {
            fields: {
              "2051cee": {
                id: "2051cee",
                type: "image-swatch",
                label: "Powder-Coated Frames",
                value: "Gray",
              },
            },
          },
        },
        { id: 2, key: "powder_coat", value: "PWD-GRY", display_value: "Gray" },
      ]),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const dv = parsed.data.line_items[0]?.meta_data?.find((m) => m.key === "_wapf_meta")
      ?.display_value;
    expect(typeof dv).toBe("string");
    expect(String(dv)).toContain("Powder-Coated Frames");
  });

  it("still accepts plain string display_value", () => {
    const parsed = parseWooOrderWebhook(
      baseOrder([{ id: 1, key: "fabric", value: "FAB-ACT-ASH", display_value: "Ash" }]),
    );
    expect(parsed.ok).toBe(true);
  });

  it("documents the preprocess in ingress.schema.ts", () => {
    const src = readFileSync(
      join(process.cwd(), "src/server/woocommerce/ingress.schema.ts"),
      "utf8",
    );
    expect(src).toContain("wooDisplayValueSchema");
    expect(src).toContain("JSON.stringify");
  });
});
