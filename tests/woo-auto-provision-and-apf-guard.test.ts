import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasAutoProvisionAndApfGuard,
  hubShippingPhpHasCatalogSyncBridge,
  hubShippingZipContainsPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  runWooStoreProvision,
  wooAttributeSlug,
  WOO_BUILD_DIM_ATTRIBUTE_NAMES,
  WOO_REQUIRED_GLOBAL_ATTRIBUTES,
  WOO_VARIATION_ATTRIBUTE_NAMES,
  type WooProvisionFetch,
  type WooSoftResponse,
} from "@/server/ecommerce/woo-store-provisioner";
import { POST as wooProvisionPost } from "@/app/api/ecommerce/woo-provision/route";
import { classifyFinishKey, normalizeFinishKey } from "@/server/woocommerce/finish-keys";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

function soft(
  status: number,
  json: unknown | null,
  opts: Partial<WooSoftResponse> = {},
): WooSoftResponse {
  const isHtmlFatal = opts.isHtmlFatal === true;
  return {
    ok: status >= 200 && status < 300 && !isHtmlFatal,
    status,
    contentType: isHtmlFatal ? "text/html" : "application/json",
    json: isHtmlFatal ? null : json,
    text: isHtmlFatal
      ? "<html><body>There has been a critical error on this website.</body></html>"
      : json
        ? JSON.stringify(json)
        : "",
    isHtmlFatal,
    ...opts,
  };
}

function mockStore(state: {
  systemStatus?: WooSoftResponse;
  weight?: string;
  dims?: string;
  calcTaxes?: string;
  country?: string;
  city?: string;
  postcode?: string;
  plugins?: string[];
  webhooks?: Array<{
    id: number;
    topic: string;
    status: string;
    delivery_url: string;
    name?: string;
  }>;
  attributes?: Array<{ id: number; name: string; slug: string }>;
  products?: Array<Record<string, unknown>>;
  trash?: Array<Record<string, unknown>>;
  zones?: Array<Record<string, unknown>>;
  zoneMethods?: Array<Record<string, unknown>>;
}): { fetch: WooProvisionFetch; calls: Array<{ path: string; method: string; body?: unknown }> } {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const webhooks = [...(state.webhooks ?? [])];
  const attributes = [...(state.attributes ?? [])];
  let nextWhId = 100;
  let nextAttrId = 50;
  let nextZoneId = 1;
  let zones = state.zones ?? [];
  let methods = state.zoneMethods ?? [];

  const fetchFn: WooProvisionFetch = async (pathname, options = {}) => {
    const method = (options.method ?? "GET").toUpperCase();
    calls.push({ path: pathname, method, body: options.body });

    if (pathname.startsWith("/system_status")) {
      return (
        state.systemStatus ??
        soft(200, {
          environment: {
            wp_memory_limit: "256M",
            max_execution_time: "120",
            wp_version: "6.7",
            version: "9.0",
          },
          active_plugins: state.plugins ?? [
            "ccpatio-hub-shipping/ccpatio-hub-shipping.php",
            "taxjar-for-woocommerce/taxjar-woocommerce.php",
            "advanced-product-fields-for-woocommerce/advanced-product-fields-for-woocommerce.php",
          ],
        })
      );
    }

    if (pathname === "/settings/products" && method === "GET") {
      return soft(200, [
        { id: "woocommerce_weight_unit", value: state.weight ?? "kg" },
        { id: "woocommerce_dimension_unit", value: state.dims ?? "cm" },
      ]);
    }
    if (pathname.startsWith("/settings/products/") && method === "PUT") {
      const id = pathname.split("/").pop()!;
      if (id === "woocommerce_weight_unit") state.weight = "lbs";
      if (id === "woocommerce_dimension_unit") state.dims = "in";
      return soft(200, { id, value: (options.body as { value?: string })?.value });
    }

    if (pathname === "/settings/general" && method === "GET") {
      return soft(200, [
        { id: "woocommerce_calc_taxes", value: state.calcTaxes ?? "no" },
        { id: "woocommerce_default_country", value: state.country ?? "US:CA" },
        { id: "woocommerce_store_city", value: state.city ?? "Los Angeles" },
        { id: "woocommerce_store_postcode", value: state.postcode ?? "90001" },
        { id: "woocommerce_store_address", value: "123 Existing St" },
      ]);
    }
    if (pathname.startsWith("/settings/general/") && method === "PUT") {
      const id = pathname.split("/").pop()!;
      const value = (options.body as { value?: string })?.value ?? "";
      if (id === "woocommerce_calc_taxes") state.calcTaxes = value;
      if (id === "woocommerce_default_country") state.country = value;
      if (id === "woocommerce_store_city") state.city = value;
      if (id === "woocommerce_store_postcode") state.postcode = value;
      return soft(200, { id, value });
    }

    if (pathname.startsWith("/webhooks") && method === "GET") {
      return soft(200, webhooks);
    }
    if (pathname === "/webhooks" && method === "POST") {
      const body = options.body as Record<string, unknown>;
      const row = {
        id: nextWhId++,
        name: String(body.name ?? ""),
        topic: String(body.topic ?? ""),
        status: String(body.status ?? "active"),
        delivery_url: String(body.delivery_url ?? ""),
      };
      webhooks.push(row);
      return soft(201, row);
    }
    if (pathname.startsWith("/webhooks/") && method === "PUT") {
      const id = Number(pathname.split("/")[2]);
      const body = options.body as Record<string, unknown>;
      const idx = webhooks.findIndex((w) => w.id === id);
      if (idx >= 0) {
        webhooks[idx] = {
          ...webhooks[idx]!,
          status: String(body.status ?? webhooks[idx]!.status),
        };
        return soft(200, webhooks[idx]);
      }
      return soft(404, { message: "not found" });
    }

    if (pathname.startsWith("/products/attributes") && method === "GET") {
      return soft(200, attributes);
    }
    if (pathname === "/products/attributes" && method === "POST") {
      const body = options.body as Record<string, unknown>;
      const row = {
        id: nextAttrId++,
        name: String(body.name ?? ""),
        slug: String(body.slug ?? ""),
      };
      attributes.push(row);
      return soft(201, row);
    }

    if (pathname.startsWith("/products?") || pathname === "/products") {
      if (pathname.includes("status=trash")) {
        return soft(200, state.trash ?? []);
      }
      return soft(200, state.products ?? []);
    }
    if (pathname.startsWith("/products/") && method === "DELETE") {
      return soft(200, { deleted: true });
    }
    if (pathname.startsWith("/products/") && method === "PUT") {
      return soft(200, { updated: true });
    }

    if (pathname === "/shipping/zones" && method === "GET") {
      return soft(200, zones);
    }
    if (pathname === "/shipping/zones" && method === "POST") {
      const row = { id: nextZoneId++, name: "United States" };
      zones = [...zones, row];
      return soft(201, row);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/locations/) && method === "PUT") {
      return soft(200, [{ code: "US", type: "country" }]);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/locations/) && method === "GET") {
      return soft(200, [{ code: "US", type: "country" }]);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods$/) && method === "GET") {
      return soft(200, methods);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods$/) && method === "POST") {
      const body = options.body as Record<string, unknown>;
      const row = {
        instance_id: 9,
        method_id: body.method_id,
        enabled: true,
      };
      methods = [...methods, row];
      return soft(200, row);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods\/\d+/) && method === "PUT") {
      return soft(200, { enabled: true });
    }

    return soft(404, { message: `unhandled ${method} ${pathname}` });
  };

  return { fetch: fetchFn, calls };
}

describe("1 · Attribute slug parity with woo-sync / woo-pull-feed", () => {
  it("registers exact Select Size / Select Facing + Build-Dim names", () => {
    expect([...WOO_VARIATION_ATTRIBUTE_NAMES]).toEqual(["Select Size", "Select Facing"]);
    expect(WOO_BUILD_DIM_ATTRIBUTE_NAMES).toContain("Overall Dimensions");
    expect(WOO_BUILD_DIM_ATTRIBUTE_NAMES).toContain("Seat Height");
    expect(WOO_REQUIRED_GLOBAL_ATTRIBUTES.length).toBe(
      WOO_VARIATION_ATTRIBUTE_NAMES.length + WOO_BUILD_DIM_ATTRIBUTE_NAMES.length,
    );

    const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(sync).toContain('"Select Size"');
    expect(sync).toContain('"Select Facing"');

    const pull = read("src/server/ecommerce/woo-pull-feed.ts");
    for (const name of WOO_BUILD_DIM_ATTRIBUTE_NAMES) {
      expect(pull).toContain(`"${name}"`);
    }

    expect(wooAttributeSlug("Select Size")).toBe("select-size");
    expect(wooAttributeSlug("Overall Dimensions")).toBe("overall-dimensions");
  });
});

describe("2 · Store provisioner audit / apply", () => {
  it("handles WP HTTP 500 HTML fatal gracefully in audit mode", async () => {
    const { fetch } = mockStore({
      systemStatus: soft(500, null, { isHtmlFatal: true }),
    });
    const result = await runWooStoreProvision(
      { mode: "audit" },
      {
        fetch,
        env: {
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOOCOMMERCE_WEBHOOK_SECRET: "whsec",
        },
      },
    );
    expect(result.blockedByWpHttp500).toBe(true);
    expect(result.applied).toBe(false);
    expect(result.checks.find((c) => c.id === "wp_rest_runtime")?.status).toBe("blocked");
    expect(result.checks.every((c) => c.status === "blocked" || c.id === "wp_rest_runtime")).toBe(
      true,
    );
    expect(result.erpLocksIntact.DOWNSTREAM_MUTATIONS).toBe("false");
    expect(result.erpLocksIntact.WOO_LEDGER_MODE).toBe("log");
  });

  it("detects wrong units, disabled webhooks, missing attrs, trashed FIN-* in audit", async () => {
    const { fetch, calls } = mockStore({
      weight: "kg",
      dims: "cm",
      calcTaxes: "no",
      plugins: [
        "ccpatio-hub-shipping/ccpatio-hub-shipping.php",
        "taxjar-for-woocommerce/taxjar-woocommerce.php",
        "advanced-product-fields-for-woocommerce/x.php",
      ],
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "disabled",
          delivery_url: "https://hub.ccpatio.com/api/webhooks/woocommerce",
        },
      ],
      attributes: [],
      zones: [{ id: 1, name: "United States" }],
      zoneMethods: [],
      trash: [{ id: 88, sku: "FIN-BRV-OTT-22X42", status: "trash", type: "simple", parent_id: 0 }],
      products: [],
    });

    const result = await runWooStoreProvision(
      { mode: "audit" },
      { fetch, env: { DOWNSTREAM_MUTATIONS: "false", WOO_LEDGER_MODE: "log" } },
    );

    expect(result.applied).toBe(false);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(result.checks.find((c) => c.id === "units_phoenix_tax")?.status).toBe("needs_fix");
    expect(result.checks.find((c) => c.id === "order_webhooks")?.status).toBe("needs_fix");
    expect(result.checks.find((c) => c.id === "global_attributes")?.status).toBe("needs_fix");
    expect(result.checks.find((c) => c.id === "sku_collision_trash")?.status).toBe("needs_fix");
    expect(result.checks.find((c) => c.id === "bridge_plugin_shipping_zone")?.status).toBe(
      "needs_fix",
    );
  });

  it("remediates in apply mode with confirmLiveStoreProvision", async () => {
    const { fetch, calls } = mockStore({
      weight: "kg",
      dims: "cm",
      calcTaxes: "no",
      country: "US:CA",
      city: "LA",
      postcode: "90001",
      plugins: [
        "ccpatio-hub-shipping/ccpatio-hub-shipping.php",
        "taxjar-for-woocommerce/taxjar-woocommerce.php",
        "advanced-product-fields-for-woocommerce/x.php",
      ],
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "paused",
          delivery_url: "https://hub.ccpatio.com/api/webhooks/woocommerce",
        },
      ],
      attributes: [{ id: 1, name: "Select Size", slug: "select-size" }],
      zones: [{ id: 1, name: "United States" }],
      zoneMethods: [],
      trash: [{ id: 88, sku: "FIN-BRV-OTT-22X42", status: "trash", type: "simple", parent_id: 0 }],
      products: [],
    });

    const result = await runWooStoreProvision(
      { mode: "apply", confirmLiveStoreProvision: true },
      {
        fetch,
        env: {
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOOCOMMERCE_WEBHOOK_SECRET: "whsec",
          WOO_SHIPPING_QUOTE_SECRET: "shipsec",
        },
      },
    );

    expect(result.applied).toBe(true);
    expect(calls.some((c) => c.method === "PUT" || c.method === "POST" || c.method === "DELETE")).toBe(
      true,
    );
    expect(result.remediations.length).toBeGreaterThan(0);
    expect(result.checks.find((c) => c.id === "units_phoenix_tax")?.status).toBe("ready");
    expect(result.checks.find((c) => c.id === "order_webhooks")?.status).toBe("ready");
    expect(result.checks.find((c) => c.id === "global_attributes")?.status).toBe("ready");
    expect(result.checks.find((c) => c.id === "bridge_plugin_shipping_zone")?.status).toBe("ready");
    expect(result.checks.find((c) => c.id === "sku_collision_trash")?.status).toBe("ready");
    expect(result.erpLocksIntact.DOWNSTREAM_MUTATIONS).toBe("false");
    expect(result.erpLocksIntact.WOO_LEDGER_MODE).toBe("log");
  });

  it("apply without confirmLiveStoreProvision does not mutate (route gate)", async () => {
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevEmbed = process.env.GHL_EMBED_SECRET;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "partner-test-token-xyz";
    delete process.env.GHL_EMBED_SECRET;
    try {
      const req = new Request("http://localhost/api/ecommerce/woo-provision", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CCPatio-Partner-Token": "partner-test-token-xyz",
        },
        body: JSON.stringify({ mode: "apply" }),
      });
      const res = await wooProvisionPost(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("confirmLiveStoreProvision_required");
    } finally {
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevEmbed === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevEmbed;
    }
  });

  it("rejects unauthorized provision requests with 401", async () => {
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevEmbed = process.env.GHL_EMBED_SECRET;
    const prevPim = process.env.PIM_SESSION_SECRET;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "secret-partner";
    delete process.env.GHL_EMBED_SECRET;
    try {
      vi.spyOn(await import("@/lib/pim-audit"), "getPimSession").mockResolvedValue(null as never);
      const req = new Request("http://localhost/api/ecommerce/woo-provision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "audit" }),
      });
      const res = await wooProvisionPost(req);
      expect(res.status).toBe(401);
    } finally {
      vi.restoreAllMocks();
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevEmbed === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevEmbed;
      void prevPim;
    }
  });
});

describe("3 · Shipping zip preserves prior bridges + adds APF / Auto-Configure", () => {
  it("PKZIP integrity + shipping method + Pull & Sync + Auto-Configure + APF + 2048 guard", () => {
    expect(hubShippingPhpHasCatalogSyncBridge()).toBe(true);
    expect(hubShippingPhpHasAutoProvisionAndApfGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("class WC_CCPatio_Hub_Shipping_Method");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Pull & Sync Certified Finishes + Products from CC Patio Hub",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "1-Click Auto-Configure Store Settings, Webhooks, Shipping Zone & TaxJar Flags",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("woocommerce_checkout_create_order_line_item");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_cushion_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_frame_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_tabletop_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("big_image_size_threshold");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("register_activation_hook");

    const bake = {
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "baked-secret",
      pullToken: "baked-token",
    };
    const zip = buildCcpatioHubShippingZip(bake);
    expect(hubShippingZipContainsPhp(zip)).toBe(true);
    const bakedPhp = buildCcpatioHubShippingPhp(bake);
    expect(bakedPhp).toContain("baked-secret");
    expect(bakedPhp).toContain("baked-token");
    expect(bakedPhp).not.toContain("%%CCPATIO_BAKED_SHARED_SECRET%%");
  });
});

describe("4 · Webhook ingests canonical APF finish meta keys", () => {
  it("maps _ccpatio_cushion_sku / frame / tabletop into finish slots", () => {
    expect(normalizeFinishKey("_ccpatio_cushion_sku")).toBe("ccpatio_cushion_sku");
    expect(classifyFinishKey("_ccpatio_cushion_sku")).toEqual({
      kind: "slot",
      slot: "fabric",
    });
    expect(classifyFinishKey("_ccpatio_tabletop_sku")).toEqual({
      kind: "slot",
      slot: "dekton",
    });

    const order = {
      id: 1,
      status: "processing",
      currency: "USD",
      prices_include_tax: false,
      discount_total: "0",
      discount_tax: "0",
      shipping_total: "0",
      shipping_tax: "0",
      cart_tax: "0",
      total: "100",
      total_tax: "0",
      customer_id: 0,
      billing: {},
      shipping: {},
      line_items: [
        {
          id: 10,
          name: "Bravada Ottoman",
          sku: "FIN-BRV-OTT-22X42",
          quantity: 1,
          subtotal: "100",
          subtotal_tax: "0",
          total: "100",
          total_tax: "0",
          meta_data: [
            { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
            { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
            { key: "_ccpatio_tabletop_sku", value: "DKT-ALDEM" },
          ],
        },
      ],
      shipping_lines: [],
      fee_lines: [],
      coupon_lines: [],
      tax_lines: [],
      meta_data: [],
    } as unknown as WooOrderWebhook;

    const { specs, issues } = extractWooLineSpecs(order);
    expect(issues).toHaveLength(0);
    expect(specs[0]?.finishes.fabric).toBe("FAB-CAN-WHI");
    expect(specs[0]?.finishes.powder_coat).toBe("PWD-BLACK");
    expect(specs[0]?.finishes.dekton).toBe("DKT-ALDEM");
  });

  it("slots MET-* on _ccpatio_frame_sku into frame", () => {
    const order = {
      id: 2,
      status: "processing",
      currency: "USD",
      prices_include_tax: false,
      discount_total: "0",
      discount_tax: "0",
      shipping_total: "0",
      shipping_tax: "0",
      cart_tax: "0",
      total: "100",
      total_tax: "0",
      customer_id: 0,
      billing: {},
      shipping: {},
      line_items: [
        {
          id: 11,
          name: "Chair",
          sku: "FIN-TEST-CHAIR",
          quantity: 1,
          subtotal: "100",
          subtotal_tax: "0",
          total: "100",
          total_tax: "0",
          meta_data: [{ key: "_ccpatio_frame_sku", value: "MET-ALUM" }],
        },
      ],
      shipping_lines: [],
      fee_lines: [],
      coupon_lines: [],
      tax_lines: [],
      meta_data: [],
    } as unknown as WooOrderWebhook;

    const { specs, issues } = extractWooLineSpecs(order);
    expect(issues).toHaveLength(0);
    expect(specs[0]?.finishes.frame).toBe("MET-ALUM");
  });
});

describe("5 · UI contracts — Tab 4 + Partner handoff", () => {
  it("ShippingTaxjarConsole ships Store Readiness panel (metal-white chrome)", () => {
    const src = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    expect(src).toMatch(/WooCommerce Store Readiness &amp; 1-Click Auto-Provision/);
    expect(src).toContain("Run Store Readiness Audit (Read-Only)");
    expect(src).toContain("Auto-Configure WooCommerce Store Now");
    expect(src).toContain("store-readiness");
    expect(src).toContain("/api/ecommerce/woo-provision");
    expect(src).toContain("confirmLiveStoreProvision");
    expect(src).toContain("h-9");
    // Metal-white theme: white/slate surfaces are required (dark bg-slate-950 banned).
    expect(src).not.toContain("bg-slate-950");
  });

  it("Tab 4 portal + PartnerHandoff both mount ShippingTaxjarConsole", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const partner = read("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx");
    expect(portal).toContain("ShippingTaxjarConsole");
    expect(partner).toContain("ShippingTaxjarConsole");
  });
});

describe("6 · ERP locks untouched in source contracts", () => {
  it("provision route never assigns DOWNSTREAM_MUTATIONS or LEDGER_MODE", () => {
    const route = read("src/app/api/ecommerce/woo-provision/route.ts");
    expect(route).toContain("confirmLiveStoreProvision");
    expect(route).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(route).not.toMatch(/WOO_LEDGER_MODE\s*=/);
    const prov = read("src/server/ecommerce/woo-store-provisioner.ts");
    expect(prov).not.toMatch(/process\.env\.DOWNSTREAM_MUTATIONS\s*=/);
    expect(prov).not.toMatch(/process\.env\.WOO_LEDGER_MODE\s*=/);
  });
});
