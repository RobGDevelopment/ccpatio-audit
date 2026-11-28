import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildCollisionClearBody,
  findFinSkuCollisions,
  hasExactCanonicalDeliveryUrl,
  isEphemeralOrLocalOrigin,
  isHubWebhookCandidate,
  resolveHubWebhookDeliveryUrl,
  runWooStoreProvision,
  type WooProvisionFetch,
  type WooSoftResponse,
} from "@/server/ecommerce/woo-store-provisioner";
import {
  buildSurgicalWooPayload,
  clearConflictingSimpleFinSku,
  nonEmptyUrl,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  pickHarvestUrls,
  runWooHarvest3d,
} from "@/server/ecommerce/woo-harvest-3d";
import { collectChildVariationSkus } from "@/server/ecommerce/website-families";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  hubShippingPhpHasAutoProvisionAndApfGuard,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { POST as harvestPost } from "@/app/api/ecommerce/woo-harvest-3d/route";
import { PRODUCTION_WOO_WEBHOOK_URL } from "@/lib/primeview-handoff-auth";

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
  webhooks?: Array<{
    id: number;
    topic: string;
    status: string;
    delivery_url: string;
    name?: string;
  }>;
  products?: Array<Record<string, unknown>>;
  trash?: Array<Record<string, unknown>>;
  zones?: Array<Record<string, unknown>>;
  zoneMethods?: Array<Record<string, unknown>>;
  plugins?: string[];
  weight?: string;
  dims?: string;
  calcTaxes?: string;
  country?: string;
  city?: string;
  postcode?: string;
  attributes?: Array<{ id: number; name: string; slug: string }>;
}): { fetch: WooProvisionFetch; calls: Array<{ path: string; method: string; body?: unknown }> } {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const webhooks = [...(state.webhooks ?? [])];
  let methods = [...(state.zoneMethods ?? [])];
  const products = [...(state.products ?? [])];
  let nextWhId = 200;
  let nextInstance = 40;

  const attrs =
    state.attributes ??
    [
      { id: 1, name: "Select Size", slug: "select-size" },
      { id: 2, name: "Select Facing", slug: "select-facing" },
      { id: 3, name: "Overall Dimensions", slug: "overall-dimensions" },
      { id: 4, name: "Diameter / Radius", slug: "diameter-radius" },
      { id: 5, name: "Seat Height", slug: "seat-height" },
      { id: 6, name: "Back Height", slug: "back-height" },
      { id: 7, name: "Arm Height", slug: "arm-height" },
      { id: 8, name: "Table Height", slug: "table-height" },
      { id: 9, name: "Apron Clearance", slug: "apron-clearance" },
    ];

  const fetchFn: WooProvisionFetch = async (pathname, options = {}) => {
    const method = (options.method ?? "GET").toUpperCase();
    calls.push({ path: pathname, method, body: options.body });

    if (pathname.startsWith("/system_status")) {
      return soft(200, {
        environment: {
          wp_memory_limit: "256M",
          max_execution_time: "120",
          wp_version: "6.7",
          version: "9.0",
        },
        active_plugins: state.plugins ?? [
          "ccpatio-hub-shipping/ccpatio-hub-shipping.php",
          "taxjar-for-woocommerce/taxjar-woocommerce.php",
          "advanced-product-fields-for-woocommerce/x.php",
        ],
      });
    }
    if (pathname === "/settings/products" && method === "GET") {
      return soft(200, [
        { id: "woocommerce_weight_unit", value: state.weight ?? "lbs" },
        { id: "woocommerce_dimension_unit", value: state.dims ?? "in" },
      ]);
    }
    if (pathname.startsWith("/settings/products/") && method === "PUT") {
      return soft(200, { ok: true });
    }
    if (pathname === "/settings/general" && method === "GET") {
      return soft(200, [
        { id: "woocommerce_calc_taxes", value: state.calcTaxes ?? "yes" },
        { id: "woocommerce_default_country", value: state.country ?? "US:AZ" },
        { id: "woocommerce_store_city", value: state.city ?? "Phoenix" },
        { id: "woocommerce_store_postcode", value: state.postcode ?? "85043" },
      ]);
    }
    if (pathname.startsWith("/settings/general/") && method === "PUT") {
      return soft(200, { ok: true });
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
          delivery_url: String(body.delivery_url ?? webhooks[idx]!.delivery_url),
        };
        return soft(200, webhooks[idx]);
      }
      return soft(404, { message: "not found" });
    }
    if (pathname.startsWith("/products/attributes")) {
      return soft(200, attrs);
    }
    if (pathname.includes("status=trash")) {
      return soft(200, state.trash ?? []);
    }
    if (pathname.startsWith("/products?") || pathname === "/products") {
      // Paginated any — never rely on sku=FIN-
      expect(pathname.includes("sku=FIN-")).toBe(false);
      return soft(200, products);
    }
    if (pathname.startsWith("/products/") && method === "PUT") {
      const id = Number(pathname.split("/")[2]);
      const body = options.body as Record<string, unknown>;
      const idx = products.findIndex((p) => Number(p.id) === id);
      if (idx >= 0) {
        products[idx] = { ...products[idx], ...body, id };
      }
      return soft(200, { id, ...(body as object) });
    }
    if (pathname.startsWith("/products/") && method === "DELETE") {
      return soft(200, { deleted: true });
    }
    if (pathname === "/shipping/zones" && method === "GET") {
      return soft(200, state.zones ?? [{ id: 1, name: "United States" }]);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/locations/)) {
      return soft(200, [{ code: "US", type: "country" }]);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods$/) && method === "GET") {
      return soft(200, methods);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods$/) && method === "POST") {
      const body = options.body as Record<string, unknown>;
      // POST must not rely on settings (WC ignores them).
      expect(body).toEqual({ method_id: "ccpatio_hub_shipping" });
      const row = {
        instance_id: nextInstance++,
        method_id: body.method_id,
        enabled: false,
        settings: {},
      };
      methods = [...methods, row];
      return soft(200, row);
    }
    if (pathname.match(/\/shipping\/zones\/\d+\/methods\/\d+/) && method === "PUT") {
      const instanceId = Number(pathname.split("/").pop());
      const body = options.body as Record<string, unknown>;
      const idx = methods.findIndex((m) => Number(m.instance_id) === instanceId);
      if (idx >= 0) {
        methods[idx] = {
          ...methods[idx],
          enabled: body.enabled ?? methods[idx]!.enabled,
          settings: (body.settings as Record<string, unknown>) ?? methods[idx]!.settings,
        };
      }
      return soft(200, methods[idx] ?? { enabled: true, ...(body as object) });
    }
    return soft(404, { message: `unhandled ${method} ${pathname}` });
  };

  return { fetch: fetchFn, calls };
}

describe("1 · resolveHubWebhookDeliveryUrl ignores Vercel/localhost", () => {
  it("falls back to hub.ccpatio.com when VERCEL_URL / localhost are the only candidates", () => {
    expect(
      resolveHubWebhookDeliveryUrl({
        VERCEL_URL: "ccpatio-middleware-git-main-xyz.vercel.app",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      }),
    ).toBe(PRODUCTION_WOO_WEBHOOK_URL);

    expect(
      resolveHubWebhookDeliveryUrl({
        VERCEL_URL: "something.vercel.app",
      }),
    ).toBe("https://hub.ccpatio.com/api/webhooks/woocommerce");

    expect(isEphemeralOrLocalOrigin("https://foo.vercel.app")).toBe(true);
    expect(isEphemeralOrLocalOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isEphemeralOrLocalOrigin("https://hub.ccpatio.com")).toBe(false);
  });

  it("prefers CCPATIO_HUB_PUBLIC_URL / non-ephemeral NEXT_PUBLIC_APP_URL", () => {
    expect(
      resolveHubWebhookDeliveryUrl({
        CCPATIO_HUB_PUBLIC_URL: "https://hub.ccpatio.com",
        VERCEL_URL: "x.vercel.app",
      }),
    ).toBe("https://hub.ccpatio.com/api/webhooks/woocommerce");

    expect(
      resolveHubWebhookDeliveryUrl({
        NEXT_PUBLIC_APP_URL: "https://staging.ccpatio.com",
        VERCEL_URL: "x.vercel.app",
      }),
    ).toBe("https://staging.ccpatio.com/api/webhooks/woocommerce");
  });

  it("separates candidate path match from exact canonical URL", () => {
    expect(
      isHubWebhookCandidate("https://old.vercel.app/api/webhooks/woocommerce"),
    ).toBe(true);
    expect(
      hasExactCanonicalDeliveryUrl(
        "https://old.vercel.app/api/webhooks/woocommerce",
        PRODUCTION_WOO_WEBHOOK_URL,
      ),
    ).toBe(false);
    expect(
      hasExactCanonicalDeliveryUrl(
        "https://hub.ccpatio.com/api/webhooks/woocommerce/",
        PRODUCTION_WOO_WEBHOOK_URL,
      ),
    ).toBe(true);
  });
});

describe("2 · Webhook delivery_url drift PUT self-heal", () => {
  it("audit marks active stale-host webhook as needs_fix with stale URL in detail", async () => {
    const stale = "https://ccpatio-git-abc.vercel.app/api/webhooks/woocommerce";
    const { fetch, calls } = mockStore({
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "active",
          delivery_url: stale,
        },
        {
          id: 2,
          topic: "order.updated",
          status: "active",
          delivery_url: stale,
        },
      ],
      zoneMethods: [
        {
          instance_id: 7,
          method_id: "ccpatio_hub_shipping",
          enabled: true,
          settings: {
            hub_url: { value: "https://hub.ccpatio.com" },
            shared_secret: { value: "shipsec" },
          },
        },
      ],
    });

    const result = await runWooStoreProvision(
      { mode: "audit" },
      {
        fetch,
        env: {
          VERCEL_URL: "ignored.vercel.app",
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOO_SHIPPING_QUOTE_SECRET: "shipsec",
        },
      },
    );

    expect(calls.every((c) => c.method === "GET")).toBe(true);
    const wh = result.checks.find((c) => c.id === "order_webhooks");
    expect(wh?.status).toBe("needs_fix");
    expect(wh?.detail).toContain("stale_url=");
    expect(wh?.detail).toContain("vercel.app");
  });

  it("apply PUTs exact hub delivery_url on stale active webhooks", async () => {
    const stale = "https://old.vercel.app/api/webhooks/woocommerce";
    const { fetch, calls } = mockStore({
      webhooks: [
        { id: 1, topic: "order.created", status: "active", delivery_url: stale },
        { id: 2, topic: "order.updated", status: "active", delivery_url: stale },
      ],
      zoneMethods: [
        {
          instance_id: 7,
          method_id: "ccpatio_hub_shipping",
          enabled: true,
          settings: {
            hub_url: { value: "https://hub.ccpatio.com" },
            shared_secret: { value: "shipsec" },
          },
        },
      ],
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

    const puts = calls.filter(
      (c) => c.method === "PUT" && c.path.startsWith("/webhooks/"),
    );
    expect(puts.length).toBeGreaterThanOrEqual(2);
    for (const put of puts) {
      const body = put.body as Record<string, unknown>;
      expect(body.delivery_url).toBe(PRODUCTION_WOO_WEBHOOK_URL);
      expect(body.status).toBe("active");
      expect(body.api_version).toBe("wp_api_v3");
    }
    expect(result.checks.find((c) => c.id === "order_webhooks")?.status).toBe("ready");
    expect(result.remediations.some((r) => /PUT webhook/.test(r))).toBe(true);
  });
});

describe("3 · Paginated FIN-* scan + Simple→Variation collision + 3D preserve", () => {
  it("findFinSkuCollisions flags standalone simple holding child variation SKU", () => {
    const childSkus = new Set(["FIN-BRV-OTT-22X42"]);
    const collisions = findFinSkuCollisions(
      [
        {
          id: 55,
          sku: "FIN-BRV-OTT-22X42",
          status: "publish",
          type: "simple",
          parent_id: 0,
          name: "Legacy Ottoman CSV",
          meta_data: [
            {
              key: "_ccpatio_glb_url",
              value: "https://cdn.example.com/ott.glb",
            },
          ],
        },
      ],
      childSkus,
    );
    expect(collisions).toHaveLength(1);
    expect(collisions[0]!.sku).toBe("FIN-BRV-OTT-22X42");
    const body = buildCollisionClearBody(collisions[0]!);
    expect(body.preserved3d.glbUrl).toBe("https://cdn.example.com/ott.glb");
    expect(body.body.sku).toBe("");
    expect(body.body.status).toBe("draft");
    expect(
      (body.body.meta_data as Array<{ key: string }>).some(
        (m) => m.key === "_ccpatio_superseded_sku",
      ),
    ).toBe(true);
  });

  it("runWooStoreProvision paginates products and clears colliding simple with glb preserved", async () => {
    const glb = "https://cdn.example.com/preserved.glb";
    const { fetch, calls } = mockStore({
      products: [
        {
          id: 55,
          sku: "FIN-BRV-OTT-22X42",
          status: "publish",
          type: "simple",
          parent_id: 0,
          name: "Ottoman",
          meta_data: [{ key: "_ccpatio_glb_url", value: glb }],
        },
      ],
      zoneMethods: [
        {
          instance_id: 7,
          method_id: "ccpatio_hub_shipping",
          enabled: true,
          settings: {
            hub_url: { value: "https://hub.ccpatio.com" },
            shared_secret: { value: "shipsec" },
          },
        },
      ],
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
        {
          id: 2,
          topic: "order.updated",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
      ],
    });

    const cleared: Array<{ sku: string; glb: string | null }> = [];
    const result = await runWooStoreProvision(
      {
        mode: "apply",
        confirmLiveStoreProvision: true,
        childVariationSkus: ["FIN-BRV-OTT-22X42"],
      },
      {
        fetch,
        env: {
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOO_SHIPPING_QUOTE_SECRET: "shipsec",
        },
        onCollisionCleared: (hit) => {
          cleared.push({ sku: hit.sku, glb: hit.preserved3d.glbUrl });
        },
      },
    );

    expect(
      calls.some(
        (c) =>
          c.method === "GET" &&
          c.path.includes("/products?status=any&per_page=100&page=1"),
      ),
    ).toBe(true);
    expect(calls.every((c) => !c.path.includes("sku=FIN-"))).toBe(true);

    const put = calls.find(
      (c) => c.method === "PUT" && c.path === "/products/55",
    );
    expect(put).toBeTruthy();
    const body = put!.body as {
      sku: string;
      status: string;
      meta_data: Array<{ key: string; value: string }>;
    };
    expect(body.sku).toBe("");
    expect(body.status).toBe("draft");
    expect(body.meta_data.find((m) => m.key === "_ccpatio_glb_url")?.value).toBe(glb);
    expect(cleared[0]?.glb).toBe(glb);
    expect(result.checks.find((c) => c.id === "sku_collision_trash")?.status).toBe(
      "ready",
    );
  });

  it("collectChildVariationSkus pulls FIN-* from variable_parent families", () => {
    const set = collectChildVariationSkus([
      {
        familyKey: "bravada ottoman",
        familyTitle: "Bravada Ottoman",
        productKind: "variable_parent",
        variationSummary: "2 sizes",
        sizeOptions: ["22×42", "30×22"],
        configurationOptions: [],
        childCount: 2,
        certifiedCount: 2,
        readinessLabel: "Certified",
        children: [
          {
            globalSku: "FIN-BRV-OTT-22X42",
            wooSku: "FIN-BRV-OTT-22X42",
            storefrontDisplayTitle: "Ottoman",
            configPill: null,
            sizeLabel: "22×42",
            facingLabel: null,
            aluminumMsrp: 100,
            aluminumMsrpLabel: "$100",
            katanaVariantId: null,
            buildDimsLabel: null,
            crateDimsLabel: null,
            hasMedia: false,
            miaApproved: true,
            listingId: null,
          },
          {
            globalSku: "FIN-BRV-OTT-30X22",
            wooSku: null,
            storefrontDisplayTitle: "Ottoman",
            configPill: null,
            sizeLabel: "30×22",
            facingLabel: null,
            aluminumMsrp: 110,
            aluminumMsrpLabel: "$110",
            katanaVariantId: null,
            buildDimsLabel: null,
            crateDimsLabel: null,
            hasMedia: false,
            miaApproved: true,
            listingId: null,
          },
        ],
      },
      {
        familyKey: "simple stool",
        familyTitle: "Simple Stool",
        productKind: "simple",
        variationSummary: "Simple Product",
        sizeOptions: [],
        configurationOptions: [],
        childCount: 1,
        certifiedCount: 1,
        readinessLabel: "Certified",
        children: [
          {
            globalSku: "FIN-SIMPLE-STOOL",
            wooSku: null,
            storefrontDisplayTitle: "Stool",
            configPill: null,
            sizeLabel: null,
            facingLabel: null,
            aluminumMsrp: 50,
            aluminumMsrpLabel: "$50",
            katanaVariantId: null,
            buildDimsLabel: null,
            crateDimsLabel: null,
            hasMedia: false,
            miaApproved: true,
            listingId: null,
          },
        ],
      },
    ]);
    expect(set.has("FIN-BRV-OTT-22X42")).toBe(true);
    expect(set.has("FIN-BRV-OTT-30X22")).toBe(true);
    expect(set.has("FIN-SIMPLE-STOOL")).toBe(false);
  });
});

describe("4 · Shipping method POST → PUT settings + secret rotation", () => {
  it("attach executes POST method_id then PUT settings with hub_url + shared_secret", async () => {
    const { fetch, calls } = mockStore({
      zoneMethods: [],
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
        {
          id: 2,
          topic: "order.updated",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
      ],
    });

    await runWooStoreProvision(
      { mode: "apply", confirmLiveStoreProvision: true },
      {
        fetch,
        env: {
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOO_SHIPPING_QUOTE_SECRET: "rotating-secret",
        },
      },
    );

    const post = calls.find(
      (c) => c.method === "POST" && /\/shipping\/zones\/\d+\/methods$/.test(c.path),
    );
    expect(post?.body).toEqual({ method_id: "ccpatio_hub_shipping" });
    const put = calls.find(
      (c) =>
        c.method === "PUT" && /\/shipping\/zones\/\d+\/methods\/\d+/.test(c.path),
    );
    expect(put).toBeTruthy();
    expect(put!.body).toEqual({
      enabled: true,
      settings: {
        hub_url: "https://hub.ccpatio.com",
        shared_secret: "rotating-secret",
      },
    });
  });

  it("apply always PUTs shared_secret on already-enabled instance", async () => {
    const { fetch, calls } = mockStore({
      zoneMethods: [
        {
          instance_id: 12,
          method_id: "ccpatio_hub_shipping",
          enabled: true,
          settings: {
            hub_url: { value: "https://hub.ccpatio.com" },
            shared_secret: { value: "old-secret" },
          },
        },
      ],
      webhooks: [
        {
          id: 1,
          topic: "order.created",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
        {
          id: 2,
          topic: "order.updated",
          status: "active",
          delivery_url: PRODUCTION_WOO_WEBHOOK_URL,
        },
      ],
    });

    const result = await runWooStoreProvision(
      { mode: "apply", confirmLiveStoreProvision: true },
      {
        fetch,
        env: {
          DOWNSTREAM_MUTATIONS: "false",
          WOO_LEDGER_MODE: "log",
          WOO_SHIPPING_QUOTE_SECRET: "new-secret",
        },
      },
    );

    const put = calls.find(
      (c) => c.method === "PUT" && c.path.includes("/methods/12"),
    );
    expect(put).toBeTruthy();
    expect(
      (put!.body as { settings: { shared_secret: string } }).settings.shared_secret,
    ).toBe("new-secret");
    expect(result.checks.find((c) => c.id === "bridge_plugin_shipping_zone")?.status).toBe(
      "ready",
    );
  });
});

describe("5 · Omit empty Hub 3D meta + harvest into Hub", () => {
  it("buildSurgicalWooPayload omits _ccpatio_glb_url / acf when Hub glb empty", () => {
    const built = buildSurgicalWooPayload(
      {
        sku: "PARENT-OTT",
        name: "Ottoman",
        status: "publish",
        model3dGlbUrl: null,
        model3dUsdzUrl: "",
        variations: [
          {
            sku: "FIN-BRV-OTT-22X42",
            regularPrice: 500,
            weightLb: 40,
            lengthIn: 22,
            widthIn: 42,
            heightIn: 18,
            sizeLabel: "22×42",
            model3dGlbUrl: null,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    const meta = built.product.meta_data as Array<{ key: string }>;
    expect(meta.some((m) => m.key === "_ccpatio_glb_url")).toBe(false);
    expect(meta.some((m) => m.key === "acf_3d_model_glb_url")).toBe(false);
    expect(nonEmptyUrl("")).toBeNull();
  });

  it("WP Pull & Sync PHP only updates glb meta when non-empty", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("! empty( $row['_ccpatio_glb_url'] )");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_superseded_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Healed webhook");
    expect(hubShippingPhpHasAutoProvisionAndApfGuard()).toBe(true);
  });

  it("runWooHarvest3d dry_run / apply fills empty unlocked Hub glb only", async () => {
    const listings = [
      {
        id: "list-1",
        global_sku: "FIN-BRV-OTT-22X42",
        woo_sku: "FIN-BRV-OTT-22X42",
        model_3d_glb_url: null as string | null,
        model_3d_usdz_url: null as string | null,
        operator_locked_fields: [] as string[],
      },
      {
        id: "list-2",
        global_sku: "FIN-LOCKED",
        woo_sku: "FIN-LOCKED",
        model_3d_glb_url: null as string | null,
        model_3d_usdz_url: null as string | null,
        operator_locked_fields: ["model_3d_glb_url"],
      },
      {
        id: "list-3",
        global_sku: "FIN-HAS-GLB",
        woo_sku: "FIN-HAS-GLB",
        model_3d_glb_url: "https://hub.cdn/existing.glb",
        model_3d_usdz_url: null as string | null,
        operator_locked_fields: [] as string[],
      },
    ];
    const updates: Array<{ id: string; glbUrl?: string | null }> = [];

    const products = [
      {
        id: 1,
        sku: "FIN-BRV-OTT-22X42",
        status: "publish",
        type: "simple",
        parent_id: 0,
        name: "Ott",
        meta_data: [
          { key: "_ccpatio_glb_url", value: "https://wp.cdn/ott.glb" },
        ],
      },
      {
        id: 2,
        sku: "FIN-LOCKED",
        status: "publish",
        type: "simple",
        parent_id: 0,
        name: "Locked",
        meta_data: [{ key: "acf_3d_model_glb_url", value: "https://wp.cdn/locked.glb" }],
      },
      {
        id: 3,
        sku: "FIN-HAS-GLB",
        status: "publish",
        type: "simple",
        parent_id: 0,
        name: "Has",
        meta_data: [{ key: "_ccpatio_glb_url", value: "https://wp.cdn/other.glb" }],
      },
    ];

    const dry = await runWooHarvest3d(
      { mode: "dry_run" },
      {
        paginateProducts: async () => products as never,
        listListingsBySkus: async () => listings,
        updateListing3d: async (u) => {
          updates.push(u);
        },
      },
    );
    expect(dry.wouldUpdate).toBe(1);
    expect(dry.hits.some((h) => h.action === "would_update" && h.sku === "FIN-BRV-OTT-22X42")).toBe(
      true,
    );
    expect(dry.hits.some((h) => h.action === "skipped_locked")).toBe(true);
    expect(dry.hits.some((h) => h.action === "skipped_hub_has_value")).toBe(true);

    const applied = await runWooHarvest3d(
      { mode: "apply" },
      {
        paginateProducts: async () => products as never,
        listListingsBySkus: async () => listings,
        updateListing3d: async (u) => {
          updates.push(u);
        },
      },
    );
    expect(applied.updated).toBe(1);
    expect(updates.some((u) => u.id === "list-1" && u.glbUrl === "https://wp.cdn/ott.glb")).toBe(
      true,
    );
    expect(updates.every((u) => u.id !== "list-2" && u.id !== "list-3")).toBe(true);
  });

  it("pickHarvestUrls requires FIN-* + non-empty glb/usdz", () => {
    expect(
      pickHarvestUrls({
        id: 1,
        sku: "FIN-X",
        status: "publish",
        type: "simple",
        parent_id: 0,
        name: "x",
        meta_data: [{ key: "_ccpatio_glb_url", value: "https://a.glb" }],
      })?.glbUrl,
    ).toBe("https://a.glb");
    expect(
      pickHarvestUrls({
        id: 2,
        sku: "OTHER",
        status: "publish",
        type: "simple",
        parent_id: 0,
        name: "x",
        meta_data: [{ key: "_ccpatio_glb_url", value: "https://a.glb" }],
      }),
    ).toBeNull();
  });

  it("clearConflictingSimpleFinSku drafts colliding simple and returns preserved glb", async () => {
    const fetchMock = vi.fn(async (pathname: string, options?: { method?: string; body?: unknown }) => {
      if (pathname.includes("sku=") && (!options?.method || options.method === "GET")) {
        return {
          data: [
            {
              id: 99,
              sku: "FIN-BRV-OTT-22X42",
              type: "simple",
              status: "publish",
              parent_id: 0,
              meta_data: [{ key: "_ccpatio_glb_url", value: "https://cdn/x.glb" }],
            },
          ],
          status: 200,
        };
      }
      if (pathname.includes("/products/99") && options?.method === "PUT") {
        const body = options.body as {
          sku: string;
          status: string;
          meta_data: Array<{ key: string; value: string }>;
        };
        expect(body.sku).toBe("");
        expect(body.status).toBe("draft");
        expect(body.meta_data.find((m) => m.key === "_ccpatio_glb_url")?.value).toBe(
          "https://cdn/x.glb",
        );
        return { data: { id: 99 }, status: 200 };
      }
      return { data: {}, status: 200 };
    });

    const cleared = await clearConflictingSimpleFinSku("FIN-BRV-OTT-22X42", {
      fetch: fetchMock as never,
    });
    expect(cleared?.glbUrl).toBe("https://cdn/x.glb");
    expect(cleared?.wooProductId).toBe(99);
  });
});

describe("6 · UI + route contracts", () => {
  it("ShippingTaxjarConsole exposes harvest button for Tab 4", () => {
    const src = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    expect(src).toContain("Pull 3D (.glb) Models from WooCommerce");
    expect(src).toContain("/api/ecommerce/woo-harvest-3d");
    expect(src).toContain("allowHarvest3d");
    // Metal-white theme allows bg-white cards; ban dark walls.
    expect(src).not.toContain("bg-slate-950");
  });

  it("Tab 4 enables harvest; partner portal disables", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const partner = read("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx");
    expect(portal).toMatch(/allowHarvest3d/);
    expect(partner).toContain("allowHarvest3d={false}");
  });

  it("harvest route rejects unauthorized", async () => {
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevEmbed = process.env.GHL_EMBED_SECRET;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "secret-partner";
    delete process.env.GHL_EMBED_SECRET;
    try {
      vi.spyOn(await import("@/lib/pim-audit"), "getPimSession").mockResolvedValue(null as never);
      const res = await harvestPost(
        new Request("http://localhost/api/ecommerce/woo-harvest-3d", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "dry_run" }),
        }),
      );
      expect(res.status).toBe(401);
    } finally {
      vi.restoreAllMocks();
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevEmbed === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevEmbed;
    }
  });

  it("ERP locks untouched in new modules", () => {
    const harvest = read("src/server/ecommerce/woo-harvest-3d.ts");
    const route = read("src/app/api/ecommerce/woo-harvest-3d/route.ts");
    const prov = read("src/server/ecommerce/woo-store-provisioner.ts");
    expect(harvest).not.toMatch(/process\.env\.DOWNSTREAM_MUTATIONS\s*=/);
    expect(route).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(prov).not.toMatch(/process\.env\.DOWNSTREAM_MUTATIONS\s*=/);
    expect(prov).toContain("resolveHubWebhookDeliveryUrl");
    expect(prov).toContain("hasExactCanonicalDeliveryUrl");
    expect(prov).toContain("paginateWooProducts");
  });
});
