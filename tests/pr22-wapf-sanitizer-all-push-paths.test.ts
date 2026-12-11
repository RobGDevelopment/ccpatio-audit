/**
 * PR #22 — unify `_wapf_fieldgroup` sanitizer across push paths + HEADREST filter.
 * Covers buildSurgicalWooPayload (shared by pushParentToWoo / pushSkuToWoo) and
 * live-meta id overwrite + PUT persistence assert helpers.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertWapfFieldgroupPutPersisted,
  buildSurgicalWooPayload,
  filterHeadrestFabricFromAddonsJson,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  sanitizeWapfFieldGroup,
  type WapfFieldGroup,
} from "@/server/ecommerce/wapf-fieldgroup-sanitize-pure";
import { serializeAddonsForWooFeed } from "@/server/ecommerce/storefront-addons";
import { HUB_SHIPPING_PLUGIN_VERSION } from "@/server/shipping/woo-shipping-plugin-zip";

const FIXTURE_DIR = "tests/fixtures";

function loadWapfFixture(id: "9455" | "27703"): WapfFieldGroup {
  const path = join(FIXTURE_DIR, `wapf-${id}.json`);
  expect(existsSync(path)).toBe(true);
  return JSON.parse(readFileSync(path, "utf8")) as WapfFieldGroup;
}

describe("PR #22 — pushSkuToWoo / pushParentToWoo shared surgical path", () => {
  it("keeps WP plugin frozen at v1.8.10", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.10");
  });

  it("filterHeadrestFabricFromAddonsJson strips ADDON-HEADREST-FABRIC", () => {
    const raw = JSON.stringify([
      { addonSku: "FIN-ESY-MIS-ARMS", label: "Arms", priceDelta: 200 },
      { addonSku: "ADDON-HEADREST-FABRIC", label: "Headrest Fabric", priceDelta: 0 },
      { addonSku: "FIN-ESY-CHS", label: "Casters", priceDelta: 200 },
    ]);
    const out = filterHeadrestFabricFromAddonsJson(raw);
    const parsed = JSON.parse(out) as Array<{ addonSku: string }>;
    expect(parsed.map((a) => a.addonSku)).toEqual([
      "FIN-ESY-MIS-ARMS",
      "FIN-ESY-CHS",
    ]);
    expect(out).not.toMatch(/ADDON-HEADREST-FABRIC/i);
  });

  it("serializeAddonsForWooFeed also strips HEADREST (pushSkuToWoo feed path)", () => {
    const serialized = serializeAddonsForWooFeed([
      {
        addonSku: "ADDON-HEADREST-FABRIC",
        label: "Headrest Fabric",
        description: "Choose a fabric",
        priceDelta: 0,
        unitPrice: 0,
        qty: 1,
        pricingMode: "flat",
        weightLb: 0,
        katanaVariantId: null,
        katanaSku: "ADDON-HEADREST-FABRIC",
        requiresDektonFinish: false,
      },
      {
        addonSku: "FIN-ESY-MIS-ARMS",
        label: "Arms",
        description: "Add metal arms",
        priceDelta: 200,
        unitPrice: 200,
        qty: 1,
        pricingMode: "flat",
        weightLb: 5,
        katanaVariantId: null,
        katanaSku: "FIN-ESY-MIS-ARMS",
        requiresDektonFinish: false,
      },
    ]);
    expect(serialized.some((a) => a.addonSku === "ADDON-HEADREST-FABRIC")).toBe(
      false,
    );
    expect(serialized.find((a) => a.addonSku === "FIN-ESY-MIS-ARMS")?.allowQuantity).toBe(
      false,
    );
  });

  it("buildSurgicalWooPayload (#9455 path): includes meta id + pruned WAPF + no HEADREST in addons json", () => {
    const g9455 = loadWapfFixture("9455");
    const metaId = 991234;
    const parent: HubParentInput = {
      sku: "FIN-BRV-LOV-SOF-60X34",
      name: "Bravada Loveseat",
      wooProductId: "9455",
      status: "publish",
      storefrontAddonsJson: JSON.stringify([
        { addonSku: "FIN-OCN-TAB-34X12", label: "Fly Table", priceDelta: 500 },
        { addonSku: "ADDON-HEADREST-FABRIC", label: "Headrest Fabric", priceDelta: 0 },
        { addonSku: "FIN-ESY-MIS-ARMS", label: "Arms", priceDelta: 200 },
      ]),
      existingMeta: [{ id: metaId, key: "_wapf_fieldgroup", value: g9455 }],
      variations: [
        {
          sku: "FIN-BRV-LOV-SOF-60X34",
          regularPrice: "3200",
          weightLb: 90,
          lengthIn: 60,
          widthIn: 34,
          heightIn: 32,
        },
      ],
    };
    const payload = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const meta = (payload.product.meta_data ?? []) as Array<{
      id?: number;
      key: string;
      value: unknown;
    }>;

    const addons = meta.find((m) => m.key === "_ccpatio_addons_json");
    expect(addons).toBeTruthy();
    expect(String(addons!.value)).not.toMatch(/ADDON-HEADREST-FABRIC/i);
    expect(String(addons!.value)).toMatch(/FIN-OCN-TAB-34X12/);

    const wapf = meta.find((m) => m.key === "_wapf_fieldgroup");
    expect(wapf).toBeTruthy();
    expect(wapf!.id).toBe(metaId);
    expect(typeof wapf!.value).toBe("object");
    expect(Array.isArray(wapf!.value)).toBe(false);

    const fields = (wapf!.value as WapfFieldGroup).fields ?? [];
    const coastalHits = fields.filter((f) =>
      /15\s*miles\s+of\s+the\s+Coast|Aluminum\s+frame\s+recommended/i.test(
        String(f.description ?? ""),
      ),
    );
    expect(coastalHits).toHaveLength(0);

    const legacyAddon = fields.filter((f) =>
      /^(add-?ons?|fly\s+table|ironwood|arms|casters|dekton\s+sidearm)/i.test(
        String(f.label ?? "").trim(),
      ),
    );
    expect(legacyAddon).toHaveLength(0);

    // Finish swatches preserved
    expect(
      fields.some((f) => /powder[- ]?coated\s+frames?/i.test(String(f.label ?? ""))),
    ).toBe(true);
  });

  it("buildSurgicalWooPayload (#27703 chaise): injects Headrest Fabric + strips HEADREST checkbox", () => {
    const g27703 = loadWapfFixture("27703");
    const metaId = 882211;
    const parent: HubParentInput = {
      sku: "FIN-BRV-SGL-CHS-30X79",
      name: "Bravada Single Chaise Lounge",
      wooProductId: "27703",
      status: "publish",
      storefrontAddonsJson: JSON.stringify([
        { addonSku: "ADDON-HEADREST-FABRIC", label: "Headrest Fabric", priceDelta: 0 },
        { addonSku: "FIN-ESY-MIS-ARMS", label: "Arms", priceDelta: 200 },
        { addonSku: "ADDON-IRONWOOD-UPGRADE", label: "Ironwood", priceDelta: 200 },
        { addonSku: "FIN-ESY-CHS", label: "Casters", priceDelta: 200 },
      ]),
      existingMeta: [{ id: metaId, key: "_wapf_fieldgroup", value: g27703 }],
      variations: [
        {
          sku: "FIN-BRV-SGL-CHS-30X79",
          regularPrice: "2500",
          weightLb: 80,
          lengthIn: 79,
          widthIn: 30,
          heightIn: 36,
        },
      ],
    };
    const payload = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const meta = (payload.product.meta_data ?? []) as Array<{
      id?: number;
      key: string;
      value: unknown;
    }>;
    const addons = meta.find((m) => m.key === "_ccpatio_addons_json");
    expect(String(addons!.value)).not.toMatch(/ADDON-HEADREST-FABRIC/i);

    const wapf = meta.find((m) => m.key === "_wapf_fieldgroup");
    expect(wapf!.id).toBe(metaId);
    const fields = (wapf!.value as WapfFieldGroup).fields ?? [];
    const headrest = fields.filter((f) =>
      /^headrest\s+fabric$/i.test(String(f.label ?? "").trim()),
    );
    expect(headrest.length).toBeGreaterThanOrEqual(1);
    const sun = fields.find((f) => f.id === "hrf_sun");
    const ultra = fields.find((f) => f.id === "hrf_ultra");
    expect(sun?.type).toBe("image-swatch");
    expect(ultra?.type).toBe("image-swatch");
    expect(Number(ultra?.pricing?.amount ?? 0)).toBe(0);
    for (const c of ultra?.options?.choices ?? []) {
      expect(Number(c.pricing_amount ?? 0)).toBe(0);
    }
  });

  it("assertWapfFieldgroupPutPersisted accepts matching PUT response", () => {
    const g27703 = loadWapfFixture("27703");
    const sanitized = sanitizeWapfFieldGroup(g27703, {
      hubManagesAddonsJson: true,
      injectHeadrestFabric: true,
    });
    expect(() =>
      assertWapfFieldgroupPutPersisted({
        productId: 27703,
        outboundMeta: [
          { id: 1, key: "_wapf_fieldgroup", value: sanitized.group },
        ],
        responseMeta: [
          { id: 1, key: "_wapf_fieldgroup", value: sanitized.group },
        ],
      }),
    ).not.toThrow();
  });

  it("assertWapfFieldgroupPutPersisted rejects legacy addon fields on response", () => {
    const dirty = {
      id: "g1",
      fields: [{ id: "2efb4af", label: "Fly Table", type: "checkboxes" }],
    };
    expect(() =>
      assertWapfFieldgroupPutPersisted({
        productId: 9455,
        outboundMeta: [{ key: "_wapf_fieldgroup", value: { id: "g1", fields: [] } }],
        responseMeta: [{ key: "_wapf_fieldgroup", value: dirty }],
      }),
    ).toThrow(/legacy WAPF addon/i);
  });
});
