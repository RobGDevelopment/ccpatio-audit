/**
 * WooCommerce store readiness auditor + 1-click auto-provisioner.
 * Audit mode = read-only GETs. Apply mode requires confirmLiveStoreProvision
 * and never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE.
 */

import { PRODUCTION_WOO_WEBHOOK_URL } from "@/lib/primeview-handoff-auth";
import {
  resolveWooConnection,
  WOO_WAF_USER_AGENT,
} from "@/server/woocommerce/woo-catalog-sync";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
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

export type ProvisionCheckStatus = "ready" | "needs_fix" | "blocked" | "install_in_wp_admin";

/** Crisp operator instruction when the WP plugins cannot be installed over REST. */
export const WP_PLUGIN_INSTALL_DETAIL =
  "Upload & activate ccpatio-hub-shipping.zip (v1.6.0 / will-call-phoenix-only) in WP Admin → Plugins → Add New, and enable TaxJar in WooCommerce (keep QBO disconnected in TaxJar).";

/**
 * Pure classifier for Row `TaxJar & APF Bridge Audit`. WordPress `.zip` plugins cannot be
 * installed over REST, so a missing bridge / TaxJar plugin is `install_in_wp_admin` (amber
 * "Install in WP Admin"), never the misleading REST "Needs Auto-Fix".
 */
export function classifyTaxjarApfBridge(input: {
  blockedByWpHttp500: boolean;
  hasBridge: boolean;
  hasTaxJar: boolean;
  hasApf: boolean;
  /** False when `/system_status` could not be read (roster unknown ≠ plugin missing). */
  rosterRead?: boolean;
}): { status: ProvisionCheckStatus; detail: string } {
  if (input.blockedByWpHttp500) return { status: "blocked", detail: "Blocked by WP HTTP 500" };
  if (input.rosterRead === false) return { status: "needs_fix", detail: "Plugin roster unread" };
  if (!input.hasBridge || !input.hasTaxJar) {
    return { status: "install_in_wp_admin", detail: WP_PLUGIN_INSTALL_DETAIL };
  }
  if (input.hasApf) return { status: "ready", detail: "Bridge + TaxJar + APF/ACF active" };
  return {
    status: "needs_fix",
    detail: "Bridge + TaxJar active — APF/ACF not detected (PrimeView may still use wc-product-fields)",
  };
}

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
  /** Canonical FIN-* SKUs that belong as Variable Family child variations (not standalone Simple). */
  childVariationSkus?: Iterable<string>;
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
  httpStatus?: number;
  error?: string;
  checks: ProvisionCheckRow[];
  remediations: string[];
  errors: string[];
  erpLocksIntact: {
    DOWNSTREAM_MUTATIONS: string;
    WOO_LEDGER_MODE: string;
    QBO_LEDGER_MODE: string;
    CLOVER_LEDGER_MODE: string;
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

/** True for localhost / loopback / private-dev hosts that must never receive Woo webhooks. */
export function isEphemeralOrLocalOrigin(origin: string): boolean {
  const raw = origin.trim().toLowerCase();
  if (!raw) return true;
  try {
    const withProto = raw.startsWith("http") ? raw : `https://${raw}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") return true;
    if (host.endsWith(".vercel.app")) return true;
    if (host.endsWith(".local") || host.endsWith(".internal")) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * Canonical Hub webhook delivery URL for live Woo cutover.
 * NEVER uses VERCEL_URL (*.vercel.app) or localhost — those break on redeploy / Deployment Protection.
 * Priority: CCPATIO_HUB_PUBLIC_URL → NEXT_PUBLIC_APP_URL (only if custom HTTPS) → PRODUCTION_WOO_WEBHOOK_URL.
 */
export function resolveHubWebhookDeliveryUrl(
  env: NodeJS.Dict<string> = process.env,
): string {
  const candidates = [
    (env.CCPATIO_HUB_PUBLIC_URL || "").trim(),
    (env.NEXT_PUBLIC_APP_URL || "").trim(),
  ];
  for (const origin of candidates) {
    if (!origin || isEphemeralOrLocalOrigin(origin)) continue;
    const base = origin.startsWith("http") ? origin : `https://${origin}`;
    if (!base.toLowerCase().startsWith("https://")) continue;
    return `${base.replace(/\/$/, "")}/api/webhooks/woocommerce`;
  }
  return PRODUCTION_WOO_WEBHOOK_URL;
}

export function normalizeWebhookDeliveryUrl(url: string): string {
  return url.trim().replace(/\/$/, "").toLowerCase();
}

/** Any delivery URL pointing at Hub's Woo webhook path (any host). */
export function isHubWebhookCandidate(url: string): boolean {
  try {
    const withProto = url.trim().startsWith("http") ? url.trim() : `https://${url.trim()}`;
    const path = new URL(withProto).pathname.replace(/\/$/, "").toLowerCase();
    return path === "/api/webhooks/woocommerce" || path.endsWith("/api/webhooks/woocommerce");
  } catch {
    return /\/api\/webhooks\/woocommerce\/?$/i.test(url.trim());
  }
}

/** Exact match against the canonical Hub delivery URL (host + path). */
export function hasExactCanonicalDeliveryUrl(
  url: string,
  hubWebhookUrl: string,
): boolean {
  return normalizeWebhookDeliveryUrl(url) === normalizeWebhookDeliveryUrl(hubWebhookUrl);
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

/** Soft Woo REST call — never throws; captures HTML 500 fatals. */
export async function createDefaultWooProvisionFetch(): Promise<WooProvisionFetch> {
  await hydrateWooConnectionFromDb();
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
    const baseTarget = `${conn.baseUrl}/wp-json/wc/v3${pathname}`;
    const doFetch = (targetUrl: string, useBasicHeader: boolean) =>
      fetch(targetUrl, {
        method: options.method ?? "GET",
        headers: {
          ...(useBasicHeader ? { Authorization: conn.authHeader } : {}),
          Accept: "application/json",
          "User-Agent": WOO_WAF_USER_AGENT,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    try {
      let response = await doFetch(baseTarget, true);
      if (
        (response.status === 401 || response.status === 403) &&
        conn.baseUrl.toLowerCase().startsWith("https://")
      ) {
        const sep = baseTarget.includes("?") ? "&" : "?";
        const qsUrl = `${baseTarget}${sep}consumer_key=${encodeURIComponent(conn.consumerKey)}&consumer_secret=${encodeURIComponent(conn.consumerSecret)}`;
        response = await doFetch(qsUrl, false);
      }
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
    QBO_LEDGER_MODE: (env.QBO_LEDGER_MODE ?? "log").trim() || "log",
    CLOVER_LEDGER_MODE: (env.CLOVER_LEDGER_MODE ?? "log").trim() || "log",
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

export type ProductHit = {
  id: number;
  sku: string;
  status: string;
  type: string;
  parent_id: number;
  name: string;
  meta_data: Array<{ key: string; value: unknown }>;
  /** Primary Woo photo (images[0].src, or variation image.src). Present only when Woo returns one. */
  primary_image_url?: string;
  /** Long HTML/plain description from Woo REST (products); omitted when absent/blank. */
  description?: string;
  /** Short description from Woo REST; omitted when absent/blank. */
  short_description?: string;
  /** Gallery image srcs (products). Empty/malformed entries dropped. */
  images?: Array<{ src: string }>;
  /** Effective display price (Woo `price`); string form preserved when numeric-ish. */
  price?: string;
  regular_price?: string;
  sale_price?: string;
};

export type Wp3dMeta = {
  glbUrl: string | null;
  usdzUrl: string | null;
  videoUrl: string | null;
};

const WP_3D_GLB_KEYS = [
  "_ccpatio_glb_url",
  "acf_3d_model_glb_url",
  "glb_url",
  "model_3d_url",
  "model_3d_glb_url",
] as const;
const WP_3D_USDZ_KEYS = [
  "_ccpatio_usdz_url",
  "acf_3d_model_usdz_url",
  "usdz_url",
  "model_3d_usdz_url",
] as const;
const WP_3D_VIDEO_KEYS = ["_ccpatio_product_video_url", "product_video_url"] as const;

function metaValueString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && "url" in (value as object)) {
    const u = (value as { url?: unknown }).url;
    if (typeof u === "string" && u.trim()) return u.trim();
  }
  return null;
}

/** Pull non-empty 3D URLs from Woo product/variation meta_data (and ACF .glb string values). */
export function extractWp3dMeta(
  metaData: Array<{ key: string; value: unknown }> | undefined | null,
): Wp3dMeta {
  const rows = Array.isArray(metaData) ? metaData : [];
  let glbUrl: string | null = null;
  let usdzUrl: string | null = null;
  let videoUrl: string | null = null;
  for (const row of rows) {
    const key = String(row.key ?? "");
    const val = metaValueString(row.value);
    if (!val) continue;
    if (!glbUrl && (WP_3D_GLB_KEYS as readonly string[]).includes(key)) glbUrl = val;
    if (!usdzUrl && (WP_3D_USDZ_KEYS as readonly string[]).includes(key)) usdzUrl = val;
    if (!videoUrl && (WP_3D_VIDEO_KEYS as readonly string[]).includes(key)) videoUrl = val;
    if (!glbUrl && /\.glb(\?|$)/i.test(val)) glbUrl = val;
    if (!usdzUrl && /\.usdz(\?|$)/i.test(val)) usdzUrl = val;
  }
  return { glbUrl, usdzUrl, videoUrl };
}

/** Coerce Woo price fields safely — never throw on objects/arrays/NaN. */
export function parseWooPriceField(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed;
  }
  return null;
}

/** Extract http(s) image srcs from Woo `images[]` without crashing on junk rows. */
export function parseWooImageSrcs(images: unknown): Array<{ src: string }> {
  if (!Array.isArray(images)) return [];
  const out: Array<{ src: string }> = [];
  for (const row of images) {
    if (!row || typeof row !== "object") continue;
    const src = (row as Record<string, unknown>).src;
    if (typeof src !== "string") continue;
    const trimmed = src.trim();
    if (/^https?:\/\//i.test(trimmed)) out.push({ src: trimmed });
  }
  return out;
}

function optionalNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function parseProducts(json: unknown): ProductHit[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      const id = typeof r.id === "number" ? r.id : Number(r.id);
      if (!Number.isFinite(id)) return null;
      const metaRaw = Array.isArray(r.meta_data) ? r.meta_data : [];
      const meta_data = metaRaw
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
        .map((m) => ({
          key: String(m.key ?? ""),
          value: m.value,
        }));
      const primaryImage = wooPrimaryImageUrl(r);
      const images = parseWooImageSrcs(r.images);
      const description = optionalNonEmptyString(r.description);
      const short_description = optionalNonEmptyString(r.short_description);
      const price = parseWooPriceField(r.price);
      const regular_price = parseWooPriceField(r.regular_price);
      const sale_price = parseWooPriceField(r.sale_price);
      return {
        id,
        sku: String(r.sku ?? "").trim().toUpperCase(),
        status: String(r.status ?? "").toLowerCase(),
        type: String(r.type ?? "simple").toLowerCase(),
        parent_id:
          typeof r.parent_id === "number" ? r.parent_id : Number(r.parent_id) || 0,
        name: String(r.name ?? ""),
        meta_data,
        ...(primaryImage ? { primary_image_url: primaryImage } : {}),
        ...(description ? { description } : {}),
        ...(short_description ? { short_description } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(price != null ? { price } : {}),
        ...(regular_price != null ? { regular_price } : {}),
        ...(sale_price != null ? { sale_price } : {}),
      };
    })
    .filter((x): x is ProductHit => Boolean(x));
}

/** images[0].src for products; image.src for variations. */
function wooPrimaryImageUrl(r: Record<string, unknown>): string | null {
  const first = Array.isArray(r.images) ? r.images[0] : null;
  const fromGallery =
    first && typeof first === "object"
      ? (first as Record<string, unknown>).src
      : null;
  const single =
    r.image && typeof r.image === "object"
      ? (r.image as Record<string, unknown>).src
      : null;
  for (const v of [fromGallery, single]) {
    if (typeof v === "string" && /^https?:\/\//i.test(v.trim())) return v.trim();
  }
  return null;
}

/**
 * Flag FIN-* collisions that block Variable Family sync (`product_invalid_sku`):
 * (a) any trash holding FIN-*, (b) duplicate FIN-* across top-level posts,
 * (c) standalone simple/non-variable holding a Variable Family child SKU.
 */
export function findFinSkuCollisions(
  products: ProductHit[],
  childVariationSkus: Iterable<string> = [],
): ProductHit[] {
  const childSet = new Set(
    [...childVariationSkus].map((s) => String(s).trim().toUpperCase()).filter(Boolean),
  );
  const bySku = new Map<string, ProductHit[]>();
  for (const p of products) {
    if (!p.sku.startsWith("FIN-")) continue;
    const list = bySku.get(p.sku) ?? [];
    list.push(p);
    bySku.set(p.sku, list);
  }
  const collisions: ProductHit[] = [];
  const seen = new Set<number>();
  const push = (p: ProductHit) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    collisions.push(p);
  };

  for (const list of bySku.values()) {
    for (const p of list) {
      if (p.status === "trash") push(p);
    }
    const topLevel = list.filter(
      (p) => p.parent_id === 0 && p.status !== "trash" && p.type !== "variation",
    );
    if (topLevel.length > 1) {
      for (const p of topLevel) push(p);
    }
    for (const p of list) {
      if (p.status === "trash" || p.parent_id > 0 || p.type === "variation") continue;
      if (p.type === "variable") continue;
      if (
        childSet.has(p.sku) &&
        (p.type === "simple" || p.type === "external" || p.type === "grouped" || !p.type)
      ) {
        push(p);
      }
      if (
        p.type === "simple" &&
        list.some((o) => o.id !== p.id && (o.type === "variation" || o.parent_id > 0))
      ) {
        push(p);
      }
    }
  }
  return collisions;
}

/** Woo REST v3 `?sku=` is exact-match only — paginate full catalog instead. */
export async function paginateWooProducts(
  fetchFn: WooProvisionFetch,
  opts: { status: "any" | "trash"; maxPages?: number; perPage?: number } = {
    status: "any",
  },
): Promise<ProductHit[]> {
  const maxPages = opts.maxPages ?? 10;
  const perPage = opts.perPage ?? 100;
  const out: ProductHit[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= maxPages; page += 1) {
    const path =
      opts.status === "trash"
        ? `/products?status=trash&per_page=${perPage}&page=${page}`
        : `/products?status=any&per_page=${perPage}&page=${page}`;
    const res = await fetchFn(path);
    const rows = parseProducts(res.json);
    for (const p of rows) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    if (rows.length < perPage) break;
  }
  return out;
}

/** Zero-loss clearance body: draft+clear SKU while stamping superseded SKU + preserved 3D meta. */
export function buildCollisionClearBody(product: ProductHit): {
  body: Record<string, unknown>;
  preserved3d: Wp3dMeta;
} {
  const preserved3d = extractWp3dMeta(product.meta_data);
  const meta_data: Array<{ key: string; value: string }> = [
    { key: "_ccpatio_superseded_sku", value: product.sku },
  ];
  if (preserved3d.glbUrl) {
    meta_data.push({ key: "_ccpatio_glb_url", value: preserved3d.glbUrl });
    meta_data.push({ key: "acf_3d_model_glb_url", value: preserved3d.glbUrl });
  }
  if (preserved3d.usdzUrl) {
    meta_data.push({ key: "_ccpatio_usdz_url", value: preserved3d.usdzUrl });
    meta_data.push({ key: "acf_3d_model_usdz_url", value: preserved3d.usdzUrl });
  }
  if (preserved3d.videoUrl) {
    meta_data.push({ key: "_ccpatio_product_video_url", value: preserved3d.videoUrl });
  }
  return {
    preserved3d,
    body: {
      sku: "",
      status: "draft",
      meta_data,
    },
  };
}

function isLegacyNonAluminum(p: ProductHit): boolean {
  const hay = `${p.sku} ${p.name}`.toLowerCase();
  return /\bteak\b|\bwood\b|non-?aluminum|steel.?frame/i.test(hay);
}

export type WooProvisionDeps = {
  fetch?: WooProvisionFetch;
  env?: NodeJS.Dict<string>;
  childVariationSkus?: Iterable<string>;
  /** Captures 3D URLs preserved during collision clearance (for Hub backfill / variation carry). */
  onCollisionCleared?: (hit: {
    sku: string;
    wooProductId: number;
    preserved3d: Wp3dMeta;
  }) => void | Promise<void>;
};

export async function runWooStoreProvision(
  input: WooProvisionInput,
  deps: WooProvisionDeps = {},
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
  const childVariationSkus =
    input.childVariationSkus ?? deps.childVariationSkus ?? [];

  const checks: ProvisionCheckRow[] = [];

  // ── 1. Runtime / plugins ────────────────────────────────────────────
  const sys = await fetchFn("/system_status");
  if (sys.status === 401 || sys.status === 403) {
    const msg =
      sys.status === 401
        ? "WooCommerce REST Key Rejected (HTTP 401) — Paste a Read/Write Consumer Key & Secret in Connect WooCommerce Store."
        : "WooCommerce REST Access Denied / WAF Blocked (HTTP 403) — Check Read/Write REST Key in Connect WooCommerce Store or run WP Admin → CC Patio Hub Sync → Pull & Sync.";
    checks.push({
      id: "wp_rest_runtime",
      label: "WP REST Runtime",
      status: "needs_fix",
      detail: msg,
    });
    return {
      ok: false,
      mode,
      applied: false,
      blockedByWpHttp500: false,
      httpStatus: sys.status,
      error: msg,
      checks,
      remediations,
      errors: [msg],
      erpLocksIntact: erpLocksSnapshot(env),
    };
  }
  let blockedByWpHttp500 = sys.isHtmlFatal || (sys.status >= 500 && !sys.ok);
  let activePlugins: unknown = [];
  let rosterRead = false;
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
    rosterRead = true;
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
      // `.zip` plugins cannot be installed over REST — this is a WP Admin task, not an auto-fix.
      bridgeStatus = rosterRead ? "install_in_wp_admin" : "needs_fix";
      bridgeDetail = rosterRead
        ? WP_PLUGIN_INSTALL_DETAIL
        : "ccpatio-hub-shipping not in active_plugins — install/activate zip first";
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
        type HubMethodRow = {
          instance_id?: number;
          enabled?: boolean | string;
          settings?: Record<string, { value?: unknown } | unknown>;
        };
        const hubMethod = methods.find(
          (m) =>
            m &&
            typeof m === "object" &&
            String((m as { method_id?: unknown }).method_id ?? "") ===
              "ccpatio_hub_shipping",
        ) as HubMethodRow | undefined;

        const readSetting = (key: string): string | null => {
          const settings = hubMethod?.settings;
          if (!settings || typeof settings !== "object") return null;
          const raw = settings[key];
          if (raw && typeof raw === "object" && "value" in (raw as object)) {
            const v = (raw as { value?: unknown }).value;
            return v == null ? null : String(v);
          }
          return raw == null ? null : String(raw);
        };

        const methodSettingsBody = {
          enabled: true,
          settings: {
            hub_url: hubUrl,
            shared_secret: shippingSecret,
          },
        };

        if (!hubMethod) {
          bridgeStatus = "needs_fix";
          bridgeDetail = `Plugin active but ccpatio_hub_shipping not on zone ${zoneId}`;
          if (apply) {
            // WC REST ignores settings on POST — create with method_id only, then PUT settings.
            const attached = await fetchFn(`/shipping/zones/${zoneId}/methods`, {
              method: "POST",
              body: { method_id: "ccpatio_hub_shipping" },
            });
            const instanceId =
              attached.json &&
              typeof attached.json === "object" &&
              typeof (attached.json as { instance_id?: unknown }).instance_id === "number"
                ? (attached.json as { instance_id: number }).instance_id
                : null;
            if (attached.ok && instanceId != null) {
              remediations.push(`POST zone ${zoneId} method ccpatio_hub_shipping`);
              const put = await fetchFn(
                `/shipping/zones/${zoneId}/methods/${instanceId}`,
                { method: "PUT", body: methodSettingsBody },
              );
              if (put.ok) {
                remediations.push(
                  `PUT zone ${zoneId} method ${instanceId} settings hub_url+shared_secret`,
                );
                bridgeActions.push("attach_method", "put_method_settings");
                bridgeStatus = "ready";
                bridgeDetail = `US zone ${zoneId} · ccpatio_hub_shipping attached + settings PUT`;
              } else {
                errors.push(
                  `Failed PUT shipping method settings: HTTP ${put.status}`,
                );
              }
            } else {
              errors.push(`Failed attach shipping method: HTTP ${attached.status}`);
            }
          }
        } else {
          const enabled =
            hubMethod.enabled === true || String(hubMethod.enabled) === "yes";
          const currentHub = readSetting("hub_url");
          const currentSecret = readSetting("shared_secret");
          const hubMismatch =
            currentHub != null &&
            currentHub.replace(/\/$/, "") !== hubUrl.replace(/\/$/, "");
          const secretMismatch =
            currentSecret != null && currentSecret !== shippingSecret;
          const needsFix = !enabled || hubMismatch || secretMismatch;

          if (needsFix && !apply) {
            bridgeStatus = "needs_fix";
            bridgeDetail = [
              !enabled ? "method disabled" : null,
              hubMismatch ? `hub_url drift=${currentHub}` : null,
              secretMismatch ? "shared_secret drift" : null,
            ]
              .filter(Boolean)
              .join(" · ");
          } else if (apply && hubMethod.instance_id != null) {
            // Always PUT on apply so secret rotations + URL updates sync in 1 click.
            const put = await fetchFn(
              `/shipping/zones/${zoneId}/methods/${hubMethod.instance_id}`,
              { method: "PUT", body: methodSettingsBody },
            );
            if (put.ok) {
              remediations.push(
                `PUT sync ccpatio_hub_shipping instance ${hubMethod.instance_id} settings`,
              );
              bridgeActions.push("sync_method_settings");
              bridgeStatus = "ready";
              bridgeDetail = `Plugin active · US zone ${zoneId} · method settings synced`;
            } else {
              errors.push(
                `Failed sync shipping method settings: HTTP ${put.status}`,
              );
              bridgeStatus = "needs_fix";
              bridgeDetail = `PUT settings failed HTTP ${put.status}`;
            }
          } else {
            bridgeStatus = "ready";
            bridgeDetail = `Plugin active · US zone ${zoneId} · method attached`;
          }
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
    const candidateHooks = hooks.filter((h) => isHubWebhookCandidate(h.delivery_url));
    const topicsNeeded = ["order.created", "order.updated"] as const;
    const missing: string[] = [];
    const needsHeal: WebhookRecord[] = [];
    const staleDetails: string[] = [];

    for (const topic of topicsNeeded) {
      const matches = candidateHooks.filter((h) => h.topic === topic);
      if (matches.length === 0) {
        missing.push(topic);
        continue;
      }
      // Prefer exact canonical URL; otherwise heal the first candidate.
      const exact = matches.find((h) =>
        hasExactCanonicalDeliveryUrl(h.delivery_url, hubWebhookUrl),
      );
      const primary = exact ?? matches[0]!;
      const urlOk = hasExactCanonicalDeliveryUrl(primary.delivery_url, hubWebhookUrl);
      const statusOk = primary.status === "active";
      if (!urlOk || !statusOk) {
        needsHeal.push(primary);
        if (!urlOk) {
          staleDetails.push(`${topic} stale_url=${primary.delivery_url}`);
        }
        if (!statusOk) {
          staleDetails.push(`${topic} status=${primary.status}`);
        }
      }
      // Extra Hub candidates for same topic → pause duplicates in apply.
      for (const dup of matches) {
        if (dup.id === primary.id) continue;
        needsHeal.push({ ...dup, status: "duplicate" });
        staleDetails.push(`${topic} duplicate#${dup.id}`);
      }
    }

    if (missing.length === 0 && needsHeal.length === 0) {
      whStatus = "ready";
      whDetail = `Hub webhooks active @ ${hubWebhookUrl}`;
    } else {
      whStatus = "needs_fix";
      whDetail = [
        missing.length ? `missing: ${missing.join(", ")}` : null,
        staleDetails.length ? staleDetails.slice(0, 4).join(" · ") : null,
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
        for (const h of needsHeal) {
          if (h.status === "duplicate") {
            const put = await fetchFn(`/webhooks/${h.id}`, {
              method: "PUT",
              body: { status: "paused" },
            });
            if (put.ok) {
              remediations.push(`PUT pause duplicate webhook ${h.id} (${h.topic})`);
              whActions.push(`pause_dup:${h.topic}:${h.id}`);
            } else {
              errors.push(`Failed pause duplicate webhook ${h.id}: HTTP ${put.status}`);
            }
            continue;
          }
          const put = await fetchFn(`/webhooks/${h.id}`, {
            method: "PUT",
            body: {
              delivery_url: hubWebhookUrl,
              status: "active",
              secret: webhookSecret,
              api_version: "wp_api_v3",
            },
          });
          if (put.ok) {
            remediations.push(
              `PUT webhook ${h.id} → active @ ${hubWebhookUrl} (was ${h.delivery_url})`,
            );
            whActions.push(`heal:${h.topic}`);
          } else {
            errors.push(`Failed heal webhook ${h.id}: HTTP ${put.status}`);
          }
        }
        if (errors.filter((e) => /webhook/i.test(e)).length === 0) {
          whStatus = "ready";
          whDetail = `Webhooks remediated to ${hubWebhookUrl}`;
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
    // Never use ?sku=FIN- (exact match returns []). Paginate status=any + trash.
    const anyProducts = await paginateWooProducts(fetchFn, { status: "any" });
    const trashProducts = await paginateWooProducts(fetchFn, { status: "trash" });
    const seen = new Set<number>();
    const deduped: ProductHit[] = [];
    for (const p of [...anyProducts, ...trashProducts]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      deduped.push(p);
    }
    const collisions = findFinSkuCollisions(deduped, childVariationSkus);
    const legacy = input.archiveLegacyNonAluminum
      ? deduped.filter(
          (p) => isLegacyNonAluminum(p) && p.status !== "trash" && p.status !== "draft",
        )
      : [];

    if (collisions.length === 0 && legacy.length === 0) {
      skuStatus = "ready";
      skuDetail = "No trashed/orphan/simple→variation FIN-* collisions";
    } else {
      skuStatus = "needs_fix";
      skuDetail = [
        collisions.length
          ? `${collisions.length} FIN-* collision(s): ${collisions
              .slice(0, 5)
              .map((c) => `${c.sku}#${c.id}/${c.type}`)
              .join(", ")}`
          : null,
        legacy.length ? `${legacy.length} legacy non-aluminum candidate(s)` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      if (apply) {
        for (const c of collisions) {
          const preserved3d = extractWp3dMeta(c.meta_data);
          if (c.status === "trash") {
            const del = await fetchFn(`/products/${c.id}?force=true`, {
              method: "DELETE",
            });
            if (del.ok) {
              remediations.push(`DELETE force trash product ${c.id} (${c.sku})`);
              skuActions.push(`purge:${c.sku}`);
            } else {
              const { body } = buildCollisionClearBody(c);
              const put = await fetchFn(`/products/${c.id}`, {
                method: "PUT",
                body,
              });
              if (put.ok) {
                remediations.push(`PUT clear SKU on trash ${c.id}`);
                skuActions.push(`clear:${c.sku}`);
              } else {
                errors.push(`Failed clear collision ${c.sku}: HTTP ${del.status}`);
              }
            }
          } else {
            const { body } = buildCollisionClearBody(c);
            const put = await fetchFn(`/products/${c.id}`, {
              method: "PUT",
              body,
            });
            if (put.ok) {
              remediations.push(
                `PUT draft+clear SKU simple orphan ${c.id} (${c.sku})` +
                  (preserved3d.glbUrl ? ` preserved_glb` : ""),
              );
              skuActions.push(`orphan:${c.sku}`);
              if (deps.onCollisionCleared) {
                await deps.onCollisionCleared({
                  sku: c.sku,
                  wooProductId: c.id,
                  preserved3d,
                });
              }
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
          skuDetail = "FIN-* collisions cleared (3D meta preserved when present)";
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
  const taxClass = classifyTaxjarApfBridge({
    blockedByWpHttp500,
    hasBridge,
    hasTaxJar,
    hasApf,
    rosterRead,
  });
  const taxStatus: ProvisionCheckStatus = taxClass.status;
  const taxDetail = taxClass.detail;

  checks.push({
    id: "taxjar_apf_active",
    label: "TaxJar & APF Bridge Audit",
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
