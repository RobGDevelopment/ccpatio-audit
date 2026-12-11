import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ecommerce_storefront_addons } from "@/server/db/schema";
import {
  computeDefaultAssignedAddons,
  mergeAssignedAddonsForBulkApply,
  normalizeArchetypeForAddons,
  resolveListingStorefrontAddons,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  buildSurgicalWooPayload,
  redactWooSecrets,
  testWooConnection,
  WOO_WAF_403_GUIDANCE,
  WOO_WAF_USER_AGENT,
  wooV3Fetch,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingZipContainsPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { resolveWooOrder, type WooResolveDeps } from "@/server/woocommerce/sku-resolver";
import { mapWooOrderToKatanaSalesOrder } from "@/lib/katana";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

const SAMPLE_ADDONS: StorefrontAddonView[] = [
  {
    addonSku: "FIN-SQB-MIS-17X17",
    displayName: '17" × 17" Square Throw Pillow',
    description: "Outdoor square throw pillow",
    priceDelta: 85,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger"],
    katanaVariantId: 42013553,
    katanaMatchedSku: "FIN-CAB-MIS-17X17",
    katanaMatchedName: 'SQUARE PILLOW 17" X 17"',
    imageUrl: null,
    isActive: true,
    sortOrder: 10,
    updatedAt: "2026-11-29T00:00:00.000Z",
  },
  {
    addonSku: "ADD-PRO-COV",
    displayName: "All-Weather Protective Furniture Cover",
    description: "Custom fitted cover",
    priceDelta: 195,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining", "table"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 40,
    updatedAt: "2026-11-29T00:00:00.000Z",
  },
  {
    addonSku: "ADD-UMB-BAS",
    displayName: "Weighted Commercial Umbrella Base",
    description: "Commercial base",
    priceDelta: 245,
    pricingMode: "flat",
    applicableArchetypes: ["umbrella"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 60,
    updatedAt: "2026-11-29T00:00:00.000Z",
  },
];

describe("Strike E WS1 — 0067 SQL, int4 schema parity, RLS & showroom prune", () => {
  it("0067 SQL aligns katana_variant_id to integer, dedupes snapshot, seeds 2 aliases, and enables RLS on 16 tables", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "src/server/db/migrations/0067_db_rls_snapshot_dedupe_and_addon_int4.sql",
    );
    const sqlText = fs.readFileSync(sqlPath, "utf8");
    expect(sqlText).toContain('ALTER COLUMN "katana_variant_id" TYPE integer');
    expect(sqlText).toContain("katana_showroom_snapshot_variant_loc_uidx");
    expect(sqlText).toContain("COALESCE(\"location_id\", -1)");
    expect(sqlText).toContain("FAB-MID-STO");
    expect(sqlText).toContain("FAB-MIDORI-STONE");
    expect(sqlText).toContain("FAB-SOL-SEA");
    expect(sqlText).toContain("FAB-SOLANA-SEAGULL");
    const sqlNoComments = sqlText.replace(/--.*$/gm, "");
    expect(sqlNoComments).not.toMatch(/\bDROP\b|\bTRUNCATE\b/i);

    const rlsTables = [
      "qbo_auth_tokens",
      "vendor_credentials",
      "quotes",
      "quote_line_items",
      "quote_revisions",
      "quote_overrides",
      "quarantined_orders",
      "order_intake",
      "pos_receipts",
      "ledger_triage",
      "incoming_webhooks",
      "dlq_events",
      "portal_audit_log",
      "mia_resolution_items",
      "finish_intake",
      "ecommerce_storefront_addons",
    ];
    for (const tbl of rlsTables) {
      expect(sqlText).toContain(`ALTER TABLE IF EXISTS "${tbl}" ENABLE ROW LEVEL SECURITY;`);
    }
  });

  it("Drizzle schema uses integer (int4) for ecommerce_storefront_addons.katana_variant_id", () => {
    expect(ecommerce_storefront_addons.katana_variant_id.dataType).toBe("number");
    expect(ecommerce_storefront_addons.katana_variant_id.columnType).toBe("PgInteger");
  });

  it("showroom-snapshot prunes stale freight_rate_cache and incoming_webhooks, and storage uploads set immutable cacheControl", () => {
    const snapSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/stock/showroom-snapshot.ts"),
      "utf8",
    );
    expect(snapSrc).toContain("pruneStaleOperationalTables");
    expect(snapSrc).toContain("freight_rate_cache");
    expect(snapSrc).toContain("incoming_webhooks");

    const storageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/supabase-storage.ts"),
      "utf8",
    );
    expect(storageSrc).toContain('cacheControl: "31536000"');
  });
});

describe("Strike E WS2 — Mia Storefront Add-Ons helpers, overrides & bulk apply", () => {
  it("computes archetype defaults and excludes standalone pillows from inheriting pillow add-ons", () => {
    const sofaDefaults = computeDefaultAssignedAddons(
      { archetype: "sectional", globalSku: "FIN-BRV-COR-SOF-96X34-LS", productName: "Bravada Corner Sofa" },
      SAMPLE_ADDONS,
    );
    expect(sofaDefaults.map((a) => a.addonSku)).toEqual([
      "FIN-SQB-MIS-17X17",
      "ADD-PRO-COV",
    ]);
    expect(sofaDefaults.map((a) => a.addonSku)).not.toContain("ADD-QDR-COR");

    const umbrellaDefaults = computeDefaultAssignedAddons(
      { archetype: "umbrella", globalSku: "FIN-MLN-UMB", productName: "Milan Umbrella" },
      SAMPLE_ADDONS,
    );
    expect(umbrellaDefaults.map((a) => a.addonSku)).toEqual(["ADD-UMB-BAS"]);

    expect(
      normalizeArchetypeForAddons("seating", "FIN-CAB-MIS-17X17", 'Square Throw Pillow 17"'),
    ).toBeNull();
  });

  it("applies per-product priceOverride ?? priceDelta and preserves overrides during bulk archetype apply", () => {
    const existing = [
      { addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 245 },
      { addonSku: "FIN-SQB-MIS-17X17", enabled: false, priceOverride: null },
    ];
    const merged = mergeAssignedAddonsForBulkApply(existing, "ADD-PRO-COV");
    expect(merged.find((a) => a.addonSku === "ADD-PRO-COV")?.priceOverride).toBe(245);

    const mergedNew = mergeAssignedAddonsForBulkApply(merged, "ADD-UMB-BAS");
    const resolved = resolveListingStorefrontAddons(mergedNew, SAMPLE_ADDONS);
    expect(resolved.map((r) => [r.addonSku, r.priceDelta])).toEqual([
      ["ADD-PRO-COV", 245],
      ["ADD-UMB-BAS", 245],
    ]);
  });
});

describe("Strike E WS3 — Outbound _ccpatio_addons_json, WAF 403 retry & v1.4.0 plugin", () => {
  const prevEnv = {
    url: process.env.WOOCOMMERCE_URL,
    key: process.env.WOOCOMMERCE_CONSUMER_KEY,
    sec: process.env.WOOCOMMERCE_CONSUMER_SECRET,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    if (prevEnv.url === undefined) delete process.env.WOOCOMMERCE_URL;
    else process.env.WOOCOMMERCE_URL = prevEnv.url;
    if (prevEnv.key === undefined) delete process.env.WOOCOMMERCE_CONSUMER_KEY;
    else process.env.WOOCOMMERCE_CONSUMER_KEY = prevEnv.key;
    if (prevEnv.sec === undefined) delete process.env.WOOCOMMERCE_CONSUMER_SECRET;
    else process.env.WOOCOMMERCE_CONSUMER_SECRET = prevEnv.sec;
  });

  it("buildSurgicalWooPayload emits _ccpatio_addons_json and distinct split SKUs serialize cleanly", () => {
    const addonsJson = JSON.stringify([
      {
        addonSku: "FIN-SQB-MIS-17X17",
        label: '21" × 21" Square Throw Pillow',
        priceDelta: 85,
        weightLb: 4,
        katanaVariantId: 42013553,
      },
    ]);
    const freelo = buildSurgicalWooPayload(
      {
        sku: "FIN-TJM-CHA-FREELO",
        name: "Freelo Chair Splash",
        status: "publish",
        productType: "simple",
        storefrontAddonsJson: addonsJson,
        variations: [
          {
            sku: "FIN-TJM-CHA-FREELO",
            regularPrice: 499.99,
            weightLb: 28,
            lengthIn: 30,
            widthIn: 30,
            heightIn: 32,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    const moon = buildSurgicalWooPayload(
      {
        sku: "FIN-TJM-CHA-MOONCHAIR",
        name: "Moon Chair w/ Cup Holders",
        status: "publish",
        productType: "simple",
        variations: [
          {
            sku: "FIN-TJM-CHA-MOONCHAIR",
            regularPrice: 749.99,
            weightLb: 35,
            lengthIn: 34,
            widthIn: 34,
            heightIn: 32,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    expect(freelo.product.sku).toBe("FIN-TJM-CHA-FREELO");
    expect(moon.product.sku).toBe("FIN-TJM-CHA-MOONCHAIR");
    const meta = freelo.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.find((m) => m.key === "_ccpatio_addons_json")?.value).toBe(addonsJson);
  });

  it("wooV3Fetch sends WAF-friendly User-Agent, retries 403 via HTTPS query params, and redacts secrets", async () => {
    process.env.WOOCOMMERCE_URL = "https://ccpatiodev2.primeview.com";
    process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_test_secret_key_123";
    process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_test_secret_val_456";

    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, headers });
        if (calls.length === 1) {
          return new Response(JSON.stringify({ message: "Forbidden" }), {
            status: 403,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const res = await wooV3Fetch<Array<{ id: number }>>("/products?per_page=1");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers["User-Agent"]).toBe(WOO_WAF_USER_AGENT);
    expect(calls[0]!.headers.Authorization).toMatch(/^Basic /);
    expect(calls[1]!.url).toContain("consumer_key=ck_test_secret_key_123");
    expect(calls[1]!.url).toContain("consumer_secret=cs_test_secret_val_456");
    expect(calls[1]!.headers.Authorization).toBeUndefined();

    const redacted = redactWooSecrets(
      "Failed https://x.test/wc/v3?consumer_key=ck_test_secret_key_123&consumer_secret=cs_test_secret_val_456",
      "ck_test_secret_key_123",
      "cs_test_secret_val_456",
    );
    expect(redacted).not.toContain("ck_test_secret_key_123");
    expect(redacted).not.toContain("cs_test_secret_val_456");
  });

  it("testWooConnection returns actionable WAF 403 guidance when both attempts get 403", async () => {
    process.env.WOOCOMMERCE_URL = "https://ccpatiodev2.primeview.com";
    process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_live_abc";
    process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_live_xyz";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>403 Forbidden</html>", { status: 403 })),
    );

    const res = await testWooConnection();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.httpStatus).toBe(403);
      expect(res.reason).toBe(WOO_WAF_403_GUIDANCE);
      expect(res.reason).toContain("Pull & Sync");
    }
  });

  it("ccpatio-hub-shipping.zip v1.8.5 has balanced PHP braces, idempotent cart pricing, and UI labels", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);

    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "sec-123",
      pullToken: "pull-456",
    });
    expect(hubShippingZipContainsPhp(zip)).toBe(true);

    const php = buildCcpatioHubShippingPhp({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "sec-123",
      pullToken: "pull-456",
    });
    expect(php).toContain("_ccpatio_addons_json");
    expect(php).toContain("woocommerce_before_add_to_cart_button");
    expect(php).toContain("ccpatio_render_native_addons");
    expect(php).toContain("woocommerce_add_cart_item_data");
    expect(php).toContain("woocommerce_before_calculate_totals");
    expect(php).toContain("_ccpatio_base_price");
    expect(php).toContain("woocommerce_get_item_data");
    expect(php).toContain("_ccpatio_addons_selected_json");
    expect(php).toContain("ccpatio_hub_arm_count_for_addon");
    expect(php).toContain("'per_arm'");

    // Brace balance outside quotes/comments (string-aware; regex strip false-positives on long echo JS).
    let depth = 0;
    let i = 0;
    let inSq = false;
    let inDq = false;
    let inLineComment = false;
    let inBlockComment = false;
    while (i < php.length) {
      const ch = php[i]!;
      const next = php[i + 1];
      if (inLineComment) {
        if (ch === "\n") inLineComment = false;
        i += 1;
        continue;
      }
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }
      if (inSq) {
        if (ch === "\\" && (next === "\\" || next === "'")) {
          i += 2;
          continue;
        }
        if (ch === "'") inSq = false;
        i += 1;
        continue;
      }
      if (inDq) {
        if (ch === "\\" && next) {
          i += 2;
          continue;
        }
        if (ch === '"') inDq = false;
        i += 1;
        continue;
      }
      if (ch === "/" && next === "/") {
        inLineComment = true;
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSq = true;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDq = true;
        i += 1;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        expect(depth).toBeGreaterThanOrEqual(0);
      }
      i += 1;
    }
    expect(depth).toBe(0);

    const consoleSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(consoleSrc).toContain("HUB_SHIPPING_PLUGIN_VERSION");
    expect(consoleSrc).toContain(
      "`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION})`",
    );
    expect(consoleSrc).toContain("hub-shipping-plugin-version");
    expect(consoleSrc).toContain("WP Admin → WooCommerce → CC Patio Hub Sync → Pull &amp; Sync");

    const pullFeedSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
      "utf8",
    );
    expect(pullFeedSrc).toContain("_ccpatio_addons_json");
    expect(pullFeedSrc).toContain("storefrontAddons");
  });
});

describe("Strike E WS3.4 — Inbound _ccpatio_addons_selected_json -> Katana SO expansion & attribute_only", () => {
  it("expands physical pillows into Katana SO lines (inheriting fabric) and attaches virtual upgrades as attribute_only without quarantine", async () => {
    const order: WooOrderWebhook = {
      id: 90421,
      status: "processing",
      currency: "USD",
      meta_data: [],
      line_items: [
        {
          id: 501,
          name: 'Bravada Sofa 84" (Left-Side Facing)',
          product_id: 101,
          sku: "FIN-BRV-84-LS",
          quantity: 1,
          meta_data: [
            { key: "fabric_sku", value: "FAB-CAN-WHI" },
            { key: "powder_coat", value: "PWD-BLACK" },
            {
              key: "_ccpatio_addons_selected_json",
              value: JSON.stringify([
                {
                  addonSku: "FIN-SQB-MIS-17X17",
                  label: '21" × 21" Square Throw Pillow',
                  qty: 2,
                  unitPriceDelta: 85,
                  katanaVariantId: 42013553,
                },
                {
                  addonSku: "ADD-QDR-COR",
                  label: "Quick-Dry Reticulated Foam Cushion Core Upgrade",
                  qty: 1,
                  unitPriceDelta: 150,
                  katanaVariantId: null,
                },
                {
                  addonSku: "ADD-PRO-COV",
                  label: "All-Weather Protective Furniture Cover",
                  qty: 1,
                  unitPriceDelta: 195,
                  katanaVariantId: null,
                },
              ]),
            },
          ],
        },
      ],
    };

    const specs = extractWooLineSpecs(order);
    expect(specs.issues).toHaveLength(0);
    expect(specs.specs[0]!.addons).toHaveLength(3);

    const deps: WooResolveDeps = {
      async lookupSkus(skus) {
        const map = new Map();
        for (const s of skus) {
          if (s === "FIN-BRV-84-LS") {
            map.set(s, {
              sku: s,
              itemType: "finished_good",
              isActive: true,
              syncToWoo: true,
              katanaVariantId: 1001,
              attributes: { web_sellable: true },
              hasCatalogRow: true,
              hasActiveListing: true,
            });
          } else if (s === "RM-FAB-GENERIC") {
            map.set(s, {
              sku: s,
              itemType: "raw_material",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: 2001,
              attributes: {},
              hasCatalogRow: false,
              hasActiveListing: false,
            });
          } else if (s === "RM-PWD-GENERIC") {
            map.set(s, {
              sku: s,
              itemType: "raw_material",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: 2002,
              attributes: {},
              hasCatalogRow: false,
              hasActiveListing: false,
            });
          } else if (s === "FAB-CAN-WHI") {
            map.set(s, {
              sku: s,
              itemType: "raw_material",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: 3001,
              attributes: { web_sellable: true },
              hasCatalogRow: false,
              hasActiveListing: false,
            });
          } else if (s === "PWD-BLACK") {
            map.set(s, {
              sku: s,
              itemType: "raw_material",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: 3002,
              attributes: { web_sellable: true },
              hasCatalogRow: false,
              hasActiveListing: false,
            });
          } else if (s === "MET-ALUM") {
            map.set(s, {
              sku: s,
              itemType: "raw_material",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: null,
              attributes: { web_sellable: true },
              hasCatalogRow: false,
              hasActiveListing: false,
            });
          } else if (s === "FIN-SQB-MIS-17X17" || s === "FIN-SQB-MIS-21X21") {
            map.set(s, {
              sku: s,
              itemType: "finished_good",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: 42013553,
              katanaMatchedSku: "FIN-CAB-MIS-17X17",
              katanaMatchedName: 'SQUARE PILLOW 17" X 17"',
              attributes: { web_sellable: true, storefront_addon: true },
              hasCatalogRow: false,
              hasActiveListing: false,
              isStorefrontAddon: true,
            });
          } else if (s === "ADD-QDR-COR") {
            map.set(s, {
              sku: s,
              itemType: "service",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: null,
              attributes: { web_sellable: true, storefront_addon: true },
              hasCatalogRow: false,
              hasActiveListing: false,
              isStorefrontAddon: true,
            });
          } else if (s === "ADD-PRO-COV") {
            map.set(s, {
              sku: s,
              itemType: "finished_good",
              isActive: true,
              syncToWoo: false,
              katanaVariantId: null,
              attributes: { web_sellable: true, storefront_addon: true },
              hasCatalogRow: false,
              hasActiveListing: false,
              isStorefrontAddon: true,
            });
          }
        }
        return map;
      },
      async recipeSkus() {
        return ["RM-FAB-GENERIC", "RM-PWD-GENERIC", "FRM-BRV-84"];
      },
      async isThirdParty(sku) {
        return sku === "FIN-SQB-MIS-17X17" || sku === "FIN-SQB-MIS-21X21";
      },
    };

    const resolved = await resolveWooOrder(order, deps, { requireKatanaIds: true });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    // 1 parent SO line + 1 physical throw pillow SO line (qty 2); virtual/unlinked stay attribute_only on parent
    expect(resolved.lines).toHaveLength(2);

    const parentLine = resolved.lines[0]!;
    expect(parentLine.spec.sku).toBe("FIN-BRV-84-LS");
    expect(parentLine.addons.map((a) => [a.sku, a.mode])).toEqual([
      ["ADD-QDR-COR", "attribute_only"],
      ["ADD-PRO-COV", "attribute_only"],
    ]);

    const pillowLine = resolved.lines[1]!;
    expect(pillowLine.spec.sku).toBe("FIN-SQB-MIS-17X17");
    expect(pillowLine.spec.quantity).toBe(2);
    expect(pillowLine.baseVariantId).toBe(42013553);
    expect(pillowLine.finishes.find((f) => f.slot === "fabric")?.sku).toBe("FAB-CAN-WHI");

    const so = mapWooOrderToKatanaSalesOrder(order, resolved.lines);
    expect(so.salesOrderRows).toHaveLength(2);
    expect(so.additionalInfo).toContain("ADD-QDR-COR");
    expect(so.additionalInfo).toContain("[attribute only]");
    expect(so.salesOrderRows[0]!.attributes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "addon_add-qdr-cor" }),
        expect.objectContaining({ key: "addon_add-pro-cov" }),
      ]),
    );
    expect(so.salesOrderRows[1]!.attributes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "finish_fabric", value: "FAB-CAN-WHI" }),
      ]),
    );
  });
});
