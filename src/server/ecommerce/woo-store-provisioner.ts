/**
 * WooCommerce store readiness auditor + 1-click auto-provisioner.
 * Audit mode = read-only GETs. Apply mode requires confirmLiveStoreProvision
 * and never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE.
 */

import { PRODUCTION_WOO_WEBHOOK_URL } from "@/lib/primeview-handoff-auth";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";
import { resolveShippingQuoteSecret } from "@/server/shipping/woo-checkout-quote";

/** Exact variation attribute names emitted by woo-catalog-sync / woo-sync. */
export const WOO_VARIATION_ATTRIBUTE_NAMES = [
  "Select Size",
  "Select Facing",
] as const;

/**
 * Exact Additional Information / Build-Dim attribute names from woo-pull-feed
 * `additionalInformation` keys (must stay 1:1 to avoid local vs global dupes).
 */
export const WOO_BUILD_DIM_ATTRIBUTE_NAMES = [
  "Overall Dimensions",
  "Diameter / Radius",
  "Seat Height",
  "Back Height",
  "Arm Height",
  "Table Height",
  "Apron Clearance",
] as const;

export const WOO_REQUIRED_GLOBAL_ATTRIBUTES = [
  ...WOO_VARIATION_ATTRIBUTE_NAMES,
  ...WOO_BUILD_DIM_ATTRIBUTE_NAMES,
] as const;

export type ProvisionCheckStatus = "ready" | "needs_fix" | "blocked";

export type ProvisionCheckRow = {
  id:
    | "wp_rest_runtime"
    | "units_phoenix_tax"
    | "bridge_plugin_shipping_zone"
    | "order_webhooks"
    | "global_attributes"
    | "sku_collision_trash"
    | "taxjar_apf_active";
  label: string;
  status: ProvisionCheckStatus;
  detail: string;
  actions?: string[];
};

export type WooProvisionMode = "audit" | "apply";

export type WooProvisionInput = {
  mode: WooProvisionMode;
  confirmLiveStoreProvision?: boolean;
  archiveLegacyNonAluminum?: boolean;
};

export type WooSoftResponse = {
  ok: boolean;
  status: number;
  contentType: string | null;
  json: unknown | null;
  text: string;
  isHtmlFatal: boolean;
};

export type WooProvisionFetch = (
  pathname: string,
  options?: { method?: string; body?: unknown },
) => Promise<WooSoftResponse>;

export type WooProvisionResult = {
  ok: boolean;
  mode: WooProvisionMode;
  applied: boolean;
  blockedByWpHttp500: boolean;
  checks: ProvisionCheckRow[];
  remediations: string[];
  errors: string[];
  erpLocksIntact: {
    DOWNSTREAM_MUTATIONS: string;
    WOO_LEDGER_MODE: string;
  };
};

function slugifyAttr(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function wooAttributeSlug(name: string): string {
  return slugifyAttr(name);
}

export function resolveHubWebhookDeliveryUrl(
  env: NodeJS.Dict<string> = process.env,
): string {
  const origin = (env.NEXT_PUBLIC_APP_URL || env.VERCEL_URL || "").trim();
  if (origin) {
    const base = origin.startsWith("http") ? origin : `https://${origin}`;
    return `${base.replace(/\/$/, "")}/api/webhooks/woocommerce`;
  }
  return PRODUCTION_WOO_WEBHOOK_URL;
}

export function resolveFactoryShipFrom(env: NodeJS.Dict<string> = process.env): {
  country: string;
  city: string;
  postcode: string;
  address: string | null;
} {
  return {
    country: "US:AZ",
    city: (env.CCPATIO_FACTORY_CITY || "Phoenix").trim() || "Phoenix",
    postcode: (env.CCPATIO_FACTORY_ZIP || "85043").trim() || "85043",
    address: (env.CCPATIO_FACTORY_ADDRESS || "").trim() || null,
  };
}

function settingValue(rows: unknown, id: string): string | null {
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as { id?: unknown; value?: unknown };
    if (r.id === id) {
      if (typeof r.value === "string") return r.value;
      if (typeof r.value === "number" || typeof r.value === "boolean") {
        return String(r.value);
      }
    }
  }
  return null;
}

function pluginActive(plugins: unknown, needle: string): boolean {
  const n = needle.toLowerCase();
  if (!Array.isArray(plugins)) return false;
  for (const p of plugins) {
    if (typeof p === "string" && p.toLowerCase().includes(n)) return true;
    if (p && typeof p === "object") {
      const o = p as { plugin?: unknown; name?: unknown };
      const hay = `${String(o.plugin ?? "")} ${String(o.name ?? "")}`.toLowerCase();
      if (hay.includes(n)) return true;
    }
  }
  return false;
}

function deliveryMatchesHub(deliveryUrl: string, hubUrl: string): boolean {
  const a = deliveryUrl.trim().replace(/\/$/, "").toLowerCase();
  const b = hubUrl.trim().replace(/\/$/, "").toLowerCase();
  return a === b || a.includes("/api/webhooks/woocommerce");
}

/** Soft Woo REST call — never throws; captures HTML 500 fatals. */
export async function createDefaultWooProvisionFetch(): Promise<WooProvisionFetch> {
  const conn = resolveWooConnection();
  if (!conn.configured) {
    return async () => ({
      ok: false,
      status: 0,
      contentType: null,
      json: null,
      text: conn.reason,
      isHtmlFatal: false,
    });
  }
  return async (pathname, options = {}) => {
    const url = `${conn.baseUrl}/wp-json/wc/v3${pathname}`;
    try {
      const response = await fetch(url, {
        method: options.method ?? "GET",
        headers: {
          Authorization: conn.authHeader,
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const text = await response.text();
      const contentType = response.headers.get("content-type");
      const isHtml =
        /text\/html/i.test(contentType ?? "") ||
        /<!DOCTYPE\s+html|<html[\s>]/i.test(text);
      const isHtmlFatal =
        isHtml && (response.status >= 500 || /critical\s+error/i.test(text));
      let json: unknown | null = null;
      if (text && !isHtmlFatal) {
        try {
          json = JSON.parse(text) as unknown;
        } catch {
          json = null;
        }
      }
      return {
        ok: response.ok && !isHtmlFatal,
        status: response.status,
        contentType,
        json,
        text,
        isHtmlFatal,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        contentType: null,
        json: null,
        text: err instanceof Error ? err.message : String(err),
        isHtmlFatal: false,
      };
    }
  };
}

function erpLocksSnapshot(env: NodeJS.Dict<string> = process.env) {
  return {
    DOWNSTREAM_MUTATIONS: (env.DOWNSTREAM_MUTATIONS ?? "false").trim() || "false",
    WOO_LEDGER_MODE: (env.WOO_LEDGER_MODE ?? "log").trim() || "log",
  };
}

type AttrRecord = { id: number; name: string; slug: string };

function parseAttributes(json: unknown): AttrRecord[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as { id?: unknown; name?: unknown; slug?: unknown };
      const id = typeof r.id === "number" ? r.id : Number(r.id);
      const name = typeof r.name === "string" ? r.name : "";
      const slug =
        typeof r.slug === "string" && r.slug
          ? r.slug.replace(/^pa_/, "")
          : slugifyAttr(name);
      if (!Number.isFinite(id) || !name) return null;
      return { id, name, slug };
    })
    .filter((x): x is AttrRecord => Boolean(x));
}

type WebhookRecord = {
  id: number;
  name: string;
  status: string;
  topic: string;
  delivery_url: string;
};

function parseWebhooks(json: unknown): WebhookRecord[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      const id = typeof r.id === "number" ? r.id : Number(r.id);
      if (!Number.isFinite(id)) return null;
      return {
        id,
        name: String(r.name ?? ""),
        status: String(r.status ?? "").toLowerCase(),
        topic: String(r.topic ?? "").toLowerCase(),
        delivery_url: String(r.delivery_url ?? ""),
      };
    })
    .filter((x): x is WebhookRecord => Boolean(x));
}

type ProductHit = {
  id: number;
  sku: string;
  status: string;
  type: string;
  parent_id: number;
  name: string;
};

function parseProducts(json: unknown): ProductHit[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      const id = typeof r.id === "number" ? r.id : Number(r.id);
      if (!Number.isFinite(id)) return null;
      return {
        id,
        sku: String(r.sku ?? "").trim().toUpperCase(),
        status: String(r.status ?? "").toLowerCase(),
        type: String(r.type ?? "simple").toLowerCase(),
        parent_id: typeof r.parent_id === "number" ? r.parent_id : Number(r.parent_id) || 0,
        name: String(r.name ?? ""),
      };
    })
    .filter((x): x is ProductHit => Boolean(x));
}

function findFinSkuCollisions(products: ProductHit[]): ProductHit[] {
  const bySku = new Map<string, ProductHit[]>();
  for (const p of products) {
    if (!p.sku.startsWith("FIN-")) continue;
    const list = bySku.get(p.sku) ?? [];
    list.push(p);
    bySku.set(p.sku, list);
  }
  const collisions: ProductHit[] = [];
  for (const list of bySku.values()) {
    const trashOrOrphan = list.filter(
      (p) =>
        p.status === "trash" ||
        (p.type === "simple" && p.parent_id === 0 && list.some((o) => o.id !== p.id)),
    );
    // Trashed FIN-* holding a SKU that also exists (or should be a variation) is a collision.
    for (const p of list) {
      if (p.status === "trash") collisions.push(p);
      else if (
        p.type === "simple" &&
        p.parent_id === 0 &&
        list.some((o) => o.id !== p.id && (o.type === "variation" || o.parent_id > 0))
      ) {
        collisions.push(p);
      }
    }
    void trashOrOrphan;
  }
  // Also: sole trash FIN-* that would block family sync (product_invalid_sku).
  for (const list of bySku.values()) {
    if (list.length === 1 && list[0]!.status === "trash") {
      if (!collisions.some((c) => c.id === list[0]!.id)) collisions.push(list[0]!);
    }
  }
  return collisions;
}

function isLegacyNonAluminum(p: ProductHit): boolean {
  const hay = `${p.sku} ${p.name}`.toLowerCase();
  return /\bteak\b|\bwood\b|non-?aluminum|steel.?frame/i.test(hay);
}

export async function runWooStoreProvision(
  input: WooProvisionInput,
  deps: { fetch?: WooProvisionFetch; env?: NodeJS.Dict<string> } = {},
): Promise<WooProvisionResult> {
  const env = (deps.env ?? process.env) as NodeJS.ProcessEnv;
  const mode = input.mode === "apply" ? "apply" : "audit";
  const apply =
    mode === "apply" && input.confirmLiveStoreProvision === true;
  const remediations: string[] = [];
  const errors: string[] = [];
  const fetchFn = deps.fetch ?? (await createDefaultWooProvisionFetch());
  const hubWebhookUrl = resolveHubWebhookDeliveryUrl(env);
  const shipFrom = resolveFactoryShipFrom(env);
  const webhookSecret = (env.WOOCOMMERCE_WEBHOOK_SECRET || "").trim();
  const shippingSecret = resolveShippingQuoteSecret(env);
  const hubUrl = "https://hub.ccpatio.com";

  const checks: ProvisionCheckRow[] = [];

  // ── 1. Runtime / plugins ────────────────────────────────────────────
  const sys = await fetchFn("/system_status");
  let blockedByWpHttp500 = sys.isHtmlFatal || (sys.status >= 500 && !sys.ok);
  let activePlugins: unknown = [];
  let memory = "";
  let maxExec = "";
  let wpVersion = "";
  let wooVersion = "";

  if (blockedByWpHttp500) {
    checks.push({
      id: "wp_rest_runtime",
      label: "WP REST Runtime",
      status: "blocked",
      detail: `WP HTTP ${sys.status || 500} HTML fatal — clear PHP critical error before REST provisioning.`,
    });
  } else if (!sys.ok || !sys.json) {
    checks.push({
      id: "wp_rest_runtime",
      label: "WP REST Runtime",
      status: "needs_fix",
      detail: `system_status unreachable (HTTP ${sys.status}): ${sys.text.slice(0, 160)}`,
    });
  } else {
    const root = sys.json as Record<string, unknown>;
    const envBlock = (root.environment ?? {}) as Record<string, unknown>;
    const settings = (root.settings ?? {}) as Record<string, unknown>;
    memory = String(envBlock.wp_memory_limit ?? envBlock.memory_limit ?? "");
    maxExec = String(envBlock.max_execution_time ?? "");
    wpVersion = String(envBlock.wp_version ?? "");
    wooVersion = String(envBlock.version ?? settings.version ?? "");
    activePlugins = root.active_plugins ?? settings.active_plugins ?? [];
    checks.push({
      id: "wp_rest_runtime",
      label: "WP REST Runtime",
      status: "ready",
      detail: `WP ${wpVersion || "?"} · Woo ${wooVersion || "?"} · memory ${memory || "?"} · max_exec ${maxExec || "?"}`,
    });
  }

  const hasBridge = pluginActive(activePlugins, "ccpatio-hub-shipping");
  const hasTaxJar =
    pluginActive(activePlugins, "taxjar") || pluginActive(activePlugins, "tax-jar");
  const hasApf =
    pluginActive(activePlugins, "advanced-product-fields") ||
    pluginActive(activePlugins, "apf") ||
    pluginActive(activePlugins, "acf") ||
    pluginActive(activePlugins, "advanced-custom-fields") ||
    pluginActive(activePlugins, "woocommerce-product-addons");

  // ── 2. Units / Phoenix / tax ────────────────────────────────────────
  let unitsStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let unitsDetail = blockedByWpHttp500
    ? "Blocked by WP HTTP 500"
    : "Unable to read product/general settings";
  const unitActions: string[] = [];

  if (!blockedByWpHttp500) {
    const productsSettings = await fetchFn("/settings/products");
    const generalSettings = await fetchFn("/settings/general");
    const weight = settingValue(productsSettings.json, "woocommerce_weight_unit");
    const dims = settingValue(productsSettings.json, "woocommerce_dimension_unit");
    const calcTaxes = settingValue(generalSettings.json, "woocommerce_calc_taxes");
    const country = settingValue(generalSettings.json, "woocommerce_default_country");
    const city = settingValue(generalSettings.json, "woocommerce_store_city");
    const postcode = settingValue(generalSettings.json, "woocommerce_store_postcode");
    const address = settingValue(generalSettings.json, "woocommerce_store_address");

    const mismatches: string[] = [];
    if (weight !== "lbs") mismatches.push(`weight_unit=${weight ?? "∅"}`);
    if (dims !== "in") mismatches.push(`dimension_unit=${dims ?? "∅"}`);
    if (calcTaxes !== "yes") mismatches.push(`calc_taxes=${calcTaxes ?? "∅"}`);
    if (country !== shipFrom.country) mismatches.push(`default_country=${country ?? "∅"}`);
    if ((city || "").toLowerCase() !== shipFrom.city.toLowerCase()) {
      mismatches.push(`store_city=${city ?? "∅"}`);
    }
    if (postcode !== shipFrom.postcode) mismatches.push(`store_postcode=${postcode ?? "∅"}`);

    if (mismatches.length === 0) {
      unitsStatus = "ready";
      unitsDetail = `lbs/in · calc_taxes=yes · ${shipFrom.city} ${shipFrom.postcode} (${shipFrom.country})`;
    } else {
      unitsStatus = "needs_fix";
      unitsDetail = `Mismatch: ${mismatches.join(", ")}`;
      if (apply) {
        const putProduct = async (id: string, value: string) => {
          const res = await fetchFn(`/settings/products/${id}`, {
            method: "PUT",
            body: { value },
          });
          if (res.ok) {
            remediations.push(`PUT settings/products/${id}=${value}`);
            unitActions.push(id);
          } else {
            errors.push(`Failed PUT products/${id}: HTTP ${res.status}`);
          }
        };
        const putGeneral = async (id: string, value: string) => {
          const res = await fetchFn(`/settings/general/${id}`, {
            method: "PUT",
            body: { value },
          });
          if (res.ok) {
            remediations.push(`PUT settings/general/${id}=${value}`);
            unitActions.push(id);
          } else {
            errors.push(`Failed PUT general/${id}: HTTP ${res.status}`);
          }
        };
        if (weight !== "lbs") await putProduct("woocommerce_weight_unit", "lbs");
        if (dims !== "in") await putProduct("woocommerce_dimension_unit", "in");
        if (calcTaxes !== "yes") await putGeneral("woocommerce_calc_taxes", "yes");
        if (country !== shipFrom.country) {
          await putGeneral("woocommerce_default_country", shipFrom.country);
        }
        if ((city || "").toLowerCase() !== shipFrom.city.toLowerCase()) {
          await putGeneral("woocommerce_store_city", shipFrom.city);
        }
        if (postcode !== shipFrom.postcode) {
          await putGeneral("woocommerce_store_postcode", shipFrom.postcode);
        }
        if (shipFrom.address && (!address || address.trim() === "")) {
          await putGeneral("woocommerce_store_address", shipFrom.address);
        }
        unitsStatus = errors.length === 0 ? "ready" : "needs_fix";
        unitsDetail =
          errors.length === 0
            ? `Remediated to lbs/in · Phoenix tax origin`
            : unitsDetail;
      }
    }
  }

  checks.push({
    id: "units_phoenix_tax",
    label: "Units & Phoenix Tax Origin",
    status: unitsStatus,
    detail: unitsDetail,
    actions: unitActions.length ? unitActions : undefined,
  });

  // ── 3. Bridge plugin + US shipping zone ─────────────────────────────
  let bridgeStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let bridgeDetail = blockedByWpHttp500
    ? "Blocked by WP HTTP 500"
    : "Bridge plugin / US zone not verified";
  const bridgeActions: string[] = [];

  if (!blockedByWpHttp500) {
    if (!hasBridge) {
      bridgeStatus = "needs_fix";
      bridgeDetail = "ccpatio-hub-shipping not in active_plugins — install/activate zip first";
    } else {
      const zonesRes = await fetchFn("/shipping/zones");
      const zones = Array.isArray(zonesRes.json) ? zonesRes.json : [];
      let usZone = zones.find((z) => {
        if (!z || typeof z !== "object") return false;
        const name = String((z as { name?: unknown }).name ?? "").toLowerCase();
        return name.includes("united states") || name === "us" || name.includes("usa");
      }) as { id?: number; name?: string } | undefined;

      // Also check zone locations
      if (!usZone) {
        for (const z of zones) {
          if (!z || typeof z !== "object") continue;
          const id = (z as { id?: number }).id;
          if (id == null) continue;
          const locs = await fetchFn(`/shipping/zones/${id}/locations`);
          const locArr = Array.isArray(locs.json) ? locs.json : [];
          const hasUs = locArr.some(
            (l) =>
              l &&
              typeof l === "object" &&
              String((l as { code?: unknown }).code ?? "").toUpperCase() === "US",
          );
          if (hasUs) {
            usZone = z as { id: number; name?: string };
            break;
          }
        }
      }

      if (!usZone && apply) {
        const created = await fetchFn("/shipping/zones", {
          method: "POST",
          body: { name: "United States", order: 0 },
        });
        if (created.ok && created.json && typeof created.json === "object") {
          usZone = created.json as { id: number; name?: string };
          remediations.push("POST shipping/zones United States");
          if (usZone.id != null) {
            await fetchFn(`/shipping/zones/${usZone.id}/locations`, {
              method: "PUT",
              body: [{ code: "US", type: "country" }],
            });
            remediations.push(`PUT shipping/zones/${usZone.id}/locations US`);
          }
        }
      }

      if (!usZone) {
        bridgeStatus = "needs_fix";
        bridgeDetail = "US shipping zone missing";
      } else {
        const zoneId = usZone.id!;
        const methodsRes = await fetchFn(`/shipping/zones/${zoneId}/methods`);
        const methods = Array.isArray(methodsRes.json) ? methodsRes.json : [];
        const hubMethod = methods.find(
          (m) =>
            m &&
            typeof m === "object" &&
            String((m as { method_id?: unknown }).method_id ?? "") ===
              "ccpatio_hub_shipping",
        ) as { instance_id?: number; enabled?: boolean | string } | undefined;

        if (!hubMethod) {
          bridgeStatus = "needs_fix";
          bridgeDetail = `Plugin active but ccpatio_hub_shipping not on zone ${zoneId}`;
          if (apply) {
            const attached = await fetchFn(`/shipping/zones/${zoneId}/methods`, {
              method: "POST",
              body: {
                method_id: "ccpatio_hub_shipping",
                enabled: true,
                settings: {
                  hub_url: hubUrl,
                  shared_secret: shippingSecret,
                },
              },
            });
            if (attached.ok) {
              remediations.push(`POST zone ${zoneId} method ccpatio_hub_shipping`);
              bridgeActions.push("attach_method");
              bridgeStatus = "ready";
              bridgeDetail = `US zone ${zoneId} · ccpatio_hub_shipping attached`;
            } else {
              errors.push(`Failed attach shipping method: HTTP ${attached.status}`);
            }
          }
        } else {
          const enabled =
            hubMethod.enabled === true || String(hubMethod.enabled) === "yes";
          if (!enabled && apply && hubMethod.instance_id != null) {
            await fetchFn(`/shipping/zones/${zoneId}/methods/${hubMethod.instance_id}`, {
              method: "PUT",
              body: {
                enabled: true,
                settings: {
                  hub_url: hubUrl,
                  shared_secret: shippingSecret,
                },
              },
            });
            remediations.push(`PUT enable ccpatio_hub_shipping instance ${hubMethod.instance_id}`);
            bridgeActions.push("enable_method");
          }
          bridgeStatus = "ready";
          bridgeDetail = `Plugin active · US zone ${zoneId} · method attached`;
        }
      }
    }
  }

  checks.push({
    id: "bridge_plugin_shipping_zone",
    label: "Bridge Plugin & US Shipping Zone",
    status: bridgeStatus,
    detail: bridgeDetail,
    actions: bridgeActions.length ? bridgeActions : undefined,
  });

  // ── 4. Order webhooks ───────────────────────────────────────────────
  let whStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let whDetail = blockedByWpHttp500 ? "Blocked by WP HTTP 500" : "Webhooks not verified";
  const whActions: string[] = [];

  if (!blockedByWpHttp500) {
    const whRes = await fetchFn("/webhooks?per_page=100");
    const hooks = parseWebhooks(whRes.json);
    const hubHooks = hooks.filter((h) => deliveryMatchesHub(h.delivery_url, hubWebhookUrl));
    const topicsNeeded = ["order.created", "order.updated"] as const;
    const missing: string[] = [];
    const inactive: WebhookRecord[] = [];

    for (const topic of topicsNeeded) {
      const match = hubHooks.find((h) => h.topic === topic);
      if (!match) missing.push(topic);
      else if (match.status !== "active") inactive.push(match);
    }

    if (missing.length === 0 && inactive.length === 0) {
      whStatus = "ready";
      whDetail = `Hub webhooks active for ${topicsNeeded.join(" & ")}`;
    } else {
      whStatus = "needs_fix";
      whDetail = [
        missing.length ? `missing: ${missing.join(", ")}` : null,
        inactive.length
          ? `inactive: ${inactive.map((h) => `${h.topic}=${h.status}`).join(", ")}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ");

      if (apply) {
        for (const topic of missing) {
          const created = await fetchFn("/webhooks", {
            method: "POST",
            body: {
              name: `CC Patio Hub · ${topic}`,
              topic,
              delivery_url: hubWebhookUrl,
              status: "active",
              secret: webhookSecret,
              api_version: "wp_api_v3",
            },
          });
          if (created.ok) {
            remediations.push(`POST webhook ${topic}`);
            whActions.push(`create:${topic}`);
          } else {
            errors.push(`Failed create webhook ${topic}: HTTP ${created.status}`);
          }
        }
        for (const h of inactive) {
          const put = await fetchFn(`/webhooks/${h.id}`, {
            method: "PUT",
            body: { status: "active", secret: webhookSecret },
          });
          if (put.ok) {
            remediations.push(`PUT webhook ${h.id} → active`);
            whActions.push(`reactivate:${h.topic}`);
          } else {
            errors.push(`Failed reactivate webhook ${h.id}: HTTP ${put.status}`);
          }
        }
        if (errors.filter((e) => /webhook/i.test(e)).length === 0) {
          whStatus = "ready";
          whDetail = "Webhooks remediated (created / re-activated)";
        }
      }
    }
  }

  checks.push({
    id: "order_webhooks",
    label: "Order Webhooks (created & updated)",
    status: whStatus,
    detail: whDetail,
    actions: whActions.length ? whActions : undefined,
  });

  // ── 5. Global attributes parity ─────────────────────────────────────
  let attrStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let attrDetail = blockedByWpHttp500 ? "Blocked by WP HTTP 500" : "Attributes not verified";
  const attrActions: string[] = [];

  if (!blockedByWpHttp500) {
    const attrRes = await fetchFn("/products/attributes?per_page=100");
    const existing = parseAttributes(attrRes.json);
    const bySlug = new Map(existing.map((a) => [a.slug.replace(/^pa_/, ""), a]));
    const byName = new Map(existing.map((a) => [a.name.toLowerCase(), a]));
    const missingAttrs = WOO_REQUIRED_GLOBAL_ATTRIBUTES.filter((name) => {
      const slug = wooAttributeSlug(name);
      return !bySlug.has(slug) && !byName.has(name.toLowerCase());
    });

    if (missingAttrs.length === 0) {
      attrStatus = "ready";
      attrDetail = `All ${WOO_REQUIRED_GLOBAL_ATTRIBUTES.length} global attrs present (Select Size / Select Facing + Build-Dim)`;
    } else {
      attrStatus = "needs_fix";
      attrDetail = `Missing: ${missingAttrs.join(", ")}`;
      if (apply) {
        for (const name of missingAttrs) {
          const created = await fetchFn("/products/attributes", {
            method: "POST",
            body: {
              name,
              slug: wooAttributeSlug(name),
              type: "select",
              order_by: "menu_order",
              has_archives: false,
            },
          });
          if (created.ok) {
            remediations.push(`POST attribute ${name}`);
            attrActions.push(name);
          } else {
            errors.push(`Failed create attribute ${name}: HTTP ${created.status}`);
          }
        }
        if (attrActions.length === missingAttrs.length) {
          attrStatus = "ready";
          attrDetail = "Global attributes registered to match woo-sync / woo-pull-feed";
        }
      }
    }
  }

  checks.push({
    id: "global_attributes",
    label: "Global Variation & Spec Attributes",
    status: attrStatus,
    detail: attrDetail,
    actions: attrActions.length ? attrActions : undefined,
  });

  // ── 6. SKU collision / trash ────────────────────────────────────────
  let skuStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let skuDetail = blockedByWpHttp500 ? "Blocked by WP HTTP 500" : "SKU scan not run";
  const skuActions: string[] = [];

  if (!blockedByWpHttp500) {
    const prodRes = await fetchFn("/products?status=any&per_page=100&sku=FIN-");
    // Woo may ignore sku=FIN- prefix; also pull trash page
    const trashRes = await fetchFn("/products?status=trash&per_page=100");
    const products = [
      ...parseProducts(prodRes.json),
      ...parseProducts(trashRes.json),
    ];
    // Dedupe by id
    const seen = new Set<number>();
    const deduped = products.filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
    const collisions = findFinSkuCollisions(deduped);
    const legacy = input.archiveLegacyNonAluminum
      ? deduped.filter((p) => isLegacyNonAluminum(p) && p.status !== "trash" && p.status !== "draft")
      : [];

    if (collisions.length === 0 && legacy.length === 0) {
      skuStatus = "ready";
      skuDetail = "No trashed/orphan FIN-* collisions";
    } else {
      skuStatus = "needs_fix";
      skuDetail = [
        collisions.length
          ? `${collisions.length} FIN-* trash/orphan collision(s): ${collisions
              .slice(0, 5)
              .map((c) => `${c.sku}#${c.id}`)
              .join(", ")}`
          : null,
        legacy.length ? `${legacy.length} legacy non-aluminum candidate(s)` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      if (apply) {
        for (const c of collisions) {
          // Clear SKU from trash so family sync can claim it; delete trash hard when trash.
          if (c.status === "trash") {
            const del = await fetchFn(`/products/${c.id}?force=true`, { method: "DELETE" });
            if (del.ok) {
              remediations.push(`DELETE force trash product ${c.id} (${c.sku})`);
              skuActions.push(`purge:${c.sku}`);
            } else {
              // Fallback: blank SKU
              const put = await fetchFn(`/products/${c.id}`, {
                method: "PUT",
                body: { sku: "" },
              });
              if (put.ok) {
                remediations.push(`PUT clear SKU on trash ${c.id}`);
                skuActions.push(`clear:${c.sku}`);
              } else {
                errors.push(`Failed clear collision ${c.sku}: HTTP ${del.status}`);
              }
            }
          } else {
            const put = await fetchFn(`/products/${c.id}`, {
              method: "PUT",
              body: { sku: "", status: "draft" },
            });
            if (put.ok) {
              remediations.push(`PUT draft+clear SKU simple orphan ${c.id}`);
              skuActions.push(`orphan:${c.sku}`);
            } else {
              errors.push(`Failed orphan ${c.sku}: HTTP ${put.status}`);
            }
          }
        }
        for (const l of legacy) {
          const put = await fetchFn(`/products/${l.id}`, {
            method: "PUT",
            body: { status: "draft" },
          });
          if (put.ok) {
            remediations.push(`PUT draft legacy ${l.id} (${l.sku || l.name})`);
            skuActions.push(`legacy:${l.id}`);
          }
        }
        if (errors.filter((e) => /collision|orphan|clear/i.test(e)).length === 0) {
          skuStatus = "ready";
          skuDetail = "FIN-* collisions cleared";
        }
      }
    }
  }

  checks.push({
    id: "sku_collision_trash",
    label: "SKU Collision & Trash Check",
    status: skuStatus,
    detail: skuDetail,
    actions: skuActions.length ? skuActions : undefined,
  });

  // ── 7. TaxJar & APF ─────────────────────────────────────────────────
  let taxStatus: ProvisionCheckStatus = blockedByWpHttp500 ? "blocked" : "needs_fix";
  let taxDetail = blockedByWpHttp500 ? "Blocked by WP HTTP 500" : "Plugin roster unread";
  if (!blockedByWpHttp500) {
    if (hasTaxJar && hasApf) {
      taxStatus = "ready";
      taxDetail = "TaxJar + APF/ACF active";
    } else if (hasTaxJar && !hasApf) {
      taxStatus = "needs_fix";
      taxDetail = "TaxJar active — APF/ACF not detected (PrimeView may still use wc-product-fields)";
    } else if (!hasTaxJar && hasApf) {
      taxStatus = "needs_fix";
      taxDetail = "APF/ACF present — TaxJar not active (Connect TaxJar manually)";
    } else {
      taxStatus = "needs_fix";
      taxDetail = "TaxJar and APF/ACF not detected in active_plugins";
    }
  }

  checks.push({
    id: "taxjar_apf_active",
    label: "TaxJar & APF Active Check",
    status: taxStatus,
    detail: taxDetail,
  });

  const anyBlocked = checks.some((c) => c.status === "blocked");
  const ok =
    !anyBlocked &&
    (apply ? errors.length === 0 : true) &&
    checks.every((c) => c.status === "ready" || (!apply && c.status !== "blocked"));

  return {
    ok: apply ? errors.length === 0 && !anyBlocked : !anyBlocked,
    mode,
    applied: apply,
    blockedByWpHttp500,
    checks,
    remediations,
    errors,
    erpLocksIntact: erpLocksSnapshot(env),
  };
}
