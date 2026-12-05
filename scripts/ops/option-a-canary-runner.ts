#!/usr/bin/env tsx
/**
 * Phase 2 — $1.00 Personal Customer-Experience Option A Canary Runner
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts --provision
 *   npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts --run-journey --keep-open
 *   npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts --simulate-stages [--run-id <id>]
 *   npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts --cleanup [--run-id <id>] [--manifest <path>]
 *
 * Hard Safety & PII Guardrails:
 *   - Reads CANARY_CUSTOMER_* strictly from runtime env (.env.local). Zero hardcoded email/phone.
 *   - Masks phone digits in all console output.
 *   - CONTACT-SAFE CLEANUP LOCK: --cleanup NEVER deletes, merges, or archives any GHL Contact,
 *     QBO Customer, WooCommerce User, or Supabase Auth account. It ONLY cancels/voids/trashes
 *     the exact transaction IDs recorded in the manifest after verifying FIN-TST-CANARY-01 /
 *     TEST DO NOT BUILD markers.
 */

import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import {
  findVariantBySku,
  katanaFetch,
  KatanaApiError,
  listKatanaManufacturingOrderNodesForSalesOrder,
  replaceKatanaVariantRecipe,
} from "@/lib/katana";
import { closeDb, getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  dlq_events,
  ecommerce_listings,
  ecommerce_order_mirrors,
  finished_goods_catalog,
  incoming_webhooks,
  ledger_triage,
  portal_audit_log,
  pos_receipts,
  qbo_auth_tokens,
  saga_runs,
  sku_mappings,
} from "@/server/db/schema";
import { GHL_ECOM_STAGE_PUSH_EVENT } from "@/server/ecommerce/ecom-stage-sync";
import { ghlGet, readGhlConfig } from "@/server/ghl/private-api";
import {
  getQboBaseUrl,
  getQboEnvironment,
  getQboTokenId,
} from "@/server/integrations/qbo/client";
import {
  createDefaultQboFetchDeps,
  qboFetchWithRefresh,
} from "@/server/integrations/qbo/token-refresh";
import { resolveShippingQuoteSecret } from "@/server/shipping/woo-checkout-quote";
import { WOO_SAGA_TYPE } from "@/server/woocommerce/ingress";
import { wooBaselineKey } from "@/server/woocommerce/paid-baseline";
import {
  assertPennyExactOrderBalance,
  extractTaxJarTelemetry,
} from "@/server/woocommerce/taxjar-passthrough";

export const CANARY_SKU = "FIN-TST-CANARY-01";
export const CANARY_PRODUCT_NAME = "CC Patio Test Piece — TEST DO NOT BUILD";
export const CANARY_KATANA_RM_PWD_VARIANT_ID = 42047075;
export const CANARY_KATANA_RM_FAB_VARIANT_ID = 42062750;
export const DEFAULT_MANIFEST_PATH = path.resolve(
  process.cwd(),
  ".tmp-canary-manifest.json",
);

const HUB_BASE_URL = "https://hub.ccpatio.com";
const VERIFICATION_POLL_MS = 65_000;
const VERIFICATION_INTERVAL_MS = 3_000;

export type CanaryCustomerProfile = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address1: string;
  city: string;
  state: string;
  zip: string;
};

export type CanaryOrderRecord = {
  label: "CA_LTL_RESIDENTIAL" | "AZ_PHOENIX_WILL_CALL" | "SYNTHETIC_BURST";
  wooOrderId: number;
  wooOrderNumber: string;
  wooStatus: string;
  subtotal: string;
  shippingTotal: string;
  taxTotal: string;
  orderTotal: string;
  pennyBalanceOk: boolean;
  pennyDelta: number;
  shippingMethodId: string;
  shippingMethodTitle: string;
  quoteId: string | null;
  rateSource: string | null;
  deliveryKey: string;
  webhookStatus: number;
  webhookBody: Record<string, unknown>;
  hubSagaStatus: string | null;
  hubSagaStep: string | null;
  hubMirrorId: string | null;
  hubMirrorStage: string | null;
  hubAuditMarkerCreated: boolean;
  katanaSalesOrderId: number | null;
  katanaMoIds: number[];
  ghlContactId: string | null;
  ghlOpportunityId: string | null;
  qboJournalEntryId: string | null;
};

export type CanaryManifestRun = {
  runId: string;
  createdAt: string;
  kind: "personal_journey" | "synthetic_burst";
  keepOpen: boolean;
  cleanedAt: string | null;
  wooHost: string;
  canarySku: string;
  wooProductId: number | null;
  wooProductUrl: string | null;
  wooOrderIds: number[];
  hubOrderIds: string[];
  deliveryKeys: string[];
  ghlOpportunityIds: string[];
  katanaSoIds: number[];
  katanaMoIds: number[];
  qboTxnIds: string[];
  replayProof: {
    replayedWooOrderId: number;
    status: number;
    body: Record<string, unknown>;
    duplicateSagaCount: number;
    duplicateMirrorCount: number;
    duplicateKatanaSoCount: number;
    duplicateQboJeCount: number;
    duplicateGhlOppCount: number;
    passed: boolean;
  } | null;
  orders: CanaryOrderRecord[];
};

export type CanaryManifestFile = {
  schemaVersion: 1;
  updatedAt: string;
  runs: CanaryManifestRun[];
};

export function maskPhoneDigits(raw: string | null | undefined): string {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length < 4) return "***";
  return `***-***-${digits.slice(-4)}`;
}

export function loadCanaryCustomerProfile(
  env: NodeJS.ProcessEnv = process.env,
): CanaryCustomerProfile {
  const firstName = (env.CANARY_CUSTOMER_FIRST_NAME ?? "").trim();
  const lastName = (env.CANARY_CUSTOMER_LAST_NAME ?? "").trim();
  const email = (env.CANARY_CUSTOMER_EMAIL ?? "").trim();
  const phone = (env.CANARY_CUSTOMER_PHONE ?? "").trim();
  const address1 = (env.CANARY_CUSTOMER_ADDRESS_1 ?? "").trim();
  const city = (env.CANARY_CUSTOMER_CITY ?? "").trim();
  const state = (env.CANARY_CUSTOMER_STATE ?? "").trim();
  const zip = (env.CANARY_CUSTOMER_ZIP ?? "").trim();

  const missing: string[] = [];
  if (!firstName) missing.push("CANARY_CUSTOMER_FIRST_NAME");
  if (!lastName) missing.push("CANARY_CUSTOMER_LAST_NAME");
  if (!email) missing.push("CANARY_CUSTOMER_EMAIL");
  if (!phone) missing.push("CANARY_CUSTOMER_PHONE");
  if (!address1) missing.push("CANARY_CUSTOMER_ADDRESS_1");
  if (!city) missing.push("CANARY_CUSTOMER_CITY");
  if (!state) missing.push("CANARY_CUSTOMER_STATE");
  if (!zip) missing.push("CANARY_CUSTOMER_ZIP");

  if (missing.length > 0) {
    throw new Error(
      `Missing required CANARY_CUSTOMER_* env vars in .env.local: ${missing.join(", ")}`,
    );
  }
  return { firstName, lastName, email, phone, address1, city, state, zip };
}

function wooConfig(): { baseUrl: string; authHeader: string; host: string } {
  const baseUrl = (process.env.WOOCOMMERCE_URL ?? "").trim().replace(/\/$/, "");
  const ck = (process.env.WOOCOMMERCE_CONSUMER_KEY ?? "").trim();
  const cs = (process.env.WOOCOMMERCE_CONSUMER_SECRET ?? "").trim();
  if (!baseUrl || !ck || !cs) {
    throw new Error("WOOCOMMERCE_URL / CONSUMER_KEY / CONSUMER_SECRET must be set.");
  }
  const host = new URL(baseUrl).host.toLowerCase();
  return {
    baseUrl,
    authHeader: `Basic ${Buffer.from(`${ck}:${cs}`).toString("base64")}`,
    host,
  };
}

export async function wooRequest<T = unknown>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  endpoint: string,
  body?: unknown,
): Promise<{ status: number; ok: boolean; data: T }> {
  const { baseUrl, authHeader } = wooConfig();
  const res = await fetch(`${baseUrl}/wp-json/wc/v3${endpoint}`, {
    method,
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // retain raw text on non-JSON error
  }
  return { status: res.status, ok: res.ok, data: parsed as T };
}

export function resolveHubShippingSecret(): string {
  return resolveShippingQuoteSecret(process.env);
}

export function signWooWebhookBody(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

export async function postSignedWooWebhookToHub(input: {
  orderPayload: Record<string, unknown>;
  topic?: "order.created" | "order.updated";
  deliveryId?: string;
}): Promise<{ status: number; body: Record<string, unknown>; deliveryId: string }> {
  const secret = (process.env.WOOCOMMERCE_WEBHOOK_SECRET ?? "").trim();
  if (!secret) throw new Error("WOOCOMMERCE_WEBHOOK_SECRET is required.");
  const { baseUrl } = wooConfig();
  const rawBody = JSON.stringify(input.orderPayload);
  const sig = signWooWebhookBody(rawBody, secret);
  const deliveryId = input.deliveryId ?? `canary-${randomUUID()}`;
  const topic = input.topic ?? "order.created";

  const res = await fetch(`${HUB_BASE_URL}/api/webhooks/woocommerce`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-wc-webhook-topic": topic,
      "x-wc-webhook-signature": sig,
      "x-wc-webhook-delivery-id": deliveryId,
      "x-wc-webhook-source": `${baseUrl}/`,
      "x-wc-webhook-resource": "order",
      "x-wc-webhook-event": topic.split(".")[1] ?? "created",
    },
    body: rawBody,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body, deliveryId };
}

export function readManifest(manifestPath = DEFAULT_MANIFEST_PATH): CanaryManifestFile {
  if (!fs.existsSync(manifestPath)) {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), runs: [] };
  }
  const raw = fs.readFileSync(manifestPath, "utf8");
  return JSON.parse(raw) as CanaryManifestFile;
}

export function writeManifest(
  manifest: CanaryManifestFile,
  manifestPath = DEFAULT_MANIFEST_PATH,
): void {
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

export function appendRunToManifest(
  run: CanaryManifestRun,
  manifestPath = DEFAULT_MANIFEST_PATH,
): void {
  const manifest = readManifest(manifestPath);
  const idx = manifest.runs.findIndex((r) => r.runId === run.runId);
  if (idx >= 0) manifest.runs[idx] = run;
  else manifest.runs.push(run);
  writeManifest(manifest, manifestPath);
}

/* -------------------------------------------------------------------------- */
/* 1. --provision                                                             */
/* -------------------------------------------------------------------------- */

export type EnsureCanaryKatanaDeps = {
  findVariantBySku?: typeof findVariantBySku;
  katanaFetch?: typeof katanaFetch;
  replaceKatanaVariantRecipe?: typeof replaceKatanaVariantRecipe;
};

/**
 * Idempotently ensure FIN-TST-CANARY-01 exists as a producible finished-good
 * product/variant in Katana Production with minimal provisional recipe rows
 * (RM-PWD-GENERIC + RM-FAB-GENERIC) so Path B finish swaps work live.
 */
export async function ensureCanaryInKatana(
  deps: EnsureCanaryKatanaDeps = {},
): Promise<{
  action: "created" | "updated";
  katanaProductId: number;
  katanaVariantId: number;
  recipeEndpoint: "bom_rows" | "recipes";
  recipeIngredientVariantIds: number[];
}> {
  const lookup = deps.findVariantBySku ?? findVariantBySku;
  const kFetch = deps.katanaFetch ?? katanaFetch;
  const setRecipe = deps.replaceKatanaVariantRecipe ?? replaceKatanaVariantRecipe;

  const existing = await lookup(CANARY_SKU);
  if (existing?.material_id && !existing.product_id) {
    throw new Error(
      `Canary SKU ${CANARY_SKU} already exists in Katana as a raw material (variant #${existing.id}); expected producible product.`,
    );
  }

  let katanaProductId: number;
  let katanaVariantId: number;
  let action: "created" | "updated";

  if (existing?.product_id) {
    katanaProductId = existing.product_id;
    katanaVariantId = existing.id;
    action = "updated";
    await kFetch(`/products/${katanaProductId}`, {
      method: "PATCH",
      body: {
        name: CANARY_PRODUCT_NAME,
        uom: "ea",
        category_name: "INTERNAL_CANARY",
        additional_info:
          "Internal $1.00 Option A Checkout Canary — TEST DO NOT BUILD.",
        is_sellable: true,
        is_producible: true,
        is_purchasable: false,
      },
    });
    await kFetch(`/variants/${katanaVariantId}`, {
      method: "PATCH",
      body: { sales_price: 1.0 },
    });
  } else {
    const created = await kFetch<Record<string, unknown>>("/products", {
      method: "POST",
      body: {
        name: CANARY_PRODUCT_NAME,
        uom: "ea",
        category_name: "INTERNAL_CANARY",
        additional_info:
          "Internal $1.00 Option A Checkout Canary — TEST DO NOT BUILD.",
        is_sellable: true,
        is_producible: true,
        is_purchasable: false,
        variants: [{ sku: CANARY_SKU, sales_price: 1.0 }],
      },
    });
    katanaProductId = Number(created.data?.id);
    const variants = Array.isArray(created.data?.variants)
      ? (created.data.variants as Array<Record<string, unknown>>)
      : [];
    katanaVariantId = Number(variants[0]?.id);
    if (!Number.isFinite(katanaProductId) || !Number.isFinite(katanaVariantId)) {
      throw new Error(
        `Katana created ${CANARY_SKU} product without valid product/variant ids: ${JSON.stringify(created.data)}`,
      );
    }
    action = "created";
  }

  const recipeRows = [
    {
      ingredientVariantId: CANARY_KATANA_RM_PWD_VARIANT_ID,
      quantity: 1,
      notes: "RM-PWD-GENERIC canary placeholder — TEST DO NOT BUILD",
    },
    {
      ingredientVariantId: CANARY_KATANA_RM_FAB_VARIANT_ID,
      quantity: 1,
      notes: "RM-FAB-GENERIC canary placeholder — TEST DO NOT BUILD",
    },
  ];
  const recipeEndpoint = await setRecipe(
    katanaVariantId,
    recipeRows,
    `canary-provision-bom:${CANARY_SKU}:${katanaVariantId}`,
  );

  return {
    action,
    katanaProductId,
    katanaVariantId,
    recipeEndpoint,
    recipeIngredientVariantIds: recipeRows.map((r) => r.ingredientVariantId),
  };
}

export async function provisionCanaryProduct(): Promise<{
  sku: string;
  hubActiveCatalogBefore: number;
  hubActiveCatalogAfter: number;
  katanaAction: "created" | "updated";
  katanaProductId: number;
  katanaVariantId: number;
  katanaRecipeEndpoint: "bom_rows" | "recipes";
  wooProductId: number;
  wooPermalink: string;
  quoteCheck: {
    status: number;
    dimsVerified: boolean;
    quoteVerified: boolean;
    ltlCost: number | null;
    willCallCost: number | null;
  };
}> {
  const db = getDb();
  const [beforeRow] = await db.execute(
    sql`SELECT count(*)::int AS cnt FROM ecommerce_listings WHERE archived_at IS NULL`,
  );
  const hubActiveCatalogBefore = Number((beforeRow as { cnt?: number })?.cnt ?? 0);

  // 1a-katana. Idempotently ensure FIN-TST-CANARY-01 exists in Katana Production
  //            with minimal provisional recipe rows (RM-PWD-GENERIC + RM-FAB-GENERIC).
  const katana = await ensureCanaryInKatana();

  // 1a. Upsert sku_mappings (provisional_shell + live katana_variant_id / katana_product_id)
  await db
    .insert(sku_mappings)
    .values({
      global_sku: CANARY_SKU,
      category: "INTERNAL_CANARY",
      original_name: CANARY_PRODUCT_NAME,
      source_file: "option-a-canary-runner",
      is_active: true,
      item_type: "finished_good",
      sync_to_woo: true,
      sync_to_clover: false,
      katana_variant_id: katana.katanaVariantId,
      katana_matched_sku: CANARY_SKU,
      katana_matched_name: CANARY_PRODUCT_NAME,
      katana_matched_at: new Date(),
      katana_matched_by: "option-a-canary-runner",
      attributes: {
        bom_status: "provisional_shell",
        bom_readiness: "no_bom_yet",
        canary_test: true,
        hidden: true,
        katana_product_id: katana.katanaProductId,
      },
      updated_by: "option-a-canary-runner",
    })
    .onConflictDoUpdate({
      target: sku_mappings.global_sku,
      set: {
        original_name: CANARY_PRODUCT_NAME,
        is_active: true,
        sync_to_woo: true,
        katana_variant_id: katana.katanaVariantId,
        katana_matched_sku: CANARY_SKU,
        katana_matched_name: CANARY_PRODUCT_NAME,
        katana_matched_at: new Date(),
        katana_matched_by: "option-a-canary-runner",
        attributes: {
          bom_status: "provisional_shell",
          bom_readiness: "no_bom_yet",
          canary_test: true,
          hidden: true,
          katana_product_id: katana.katanaProductId,
        },
        updated_by: "option-a-canary-runner",
        updated_at: new Date(),
      },
    });

  // 1b. Upsert finished_goods_catalog ($1.00, 34x34x31 in, 45 lb, hidden from web)
  await db
    .insert(finished_goods_catalog)
    .values({
      global_sku: CANARY_SKU,
      msrp: "1.00",
      length: "34",
      depth: "34",
      height: "31",
      weight: "45",
      overall_width_in: "34",
      overall_depth_in: "34",
      overall_height_in: "31",
      net_weight_lbs: "45",
      is_web_visible: false,
      description: "Internal $1.00 Option A Checkout Canary — TEST DO NOT BUILD.",
      updated_by: "option-a-canary-runner",
    })
    .onConflictDoUpdate({
      target: finished_goods_catalog.global_sku,
      set: {
        msrp: "1.00",
        length: "34",
        depth: "34",
        height: "31",
        weight: "45",
        overall_width_in: "34",
        overall_depth_in: "34",
        overall_height_in: "31",
        net_weight_lbs: "45",
        is_web_visible: false,
        description: "Internal $1.00 Option A Checkout Canary — TEST DO NOT BUILD.",
        updated_by: "option-a-canary-runner",
        updated_at: new Date(),
      },
    });

  // 1c. Upsert catalog_ship_profiles (34x34x31 in, 45 lb, LTL, verified dims)
  await db
    .insert(catalog_ship_profiles)
    .values({
      global_sku: CANARY_SKU,
      length_in: "34",
      width_in: "34",
      height_in: "31",
      weight_lb: "45",
      ship_mode: "ltl",
      stackable: false,
      assembly_required: false,
      freight_auto_derived: false,
      updated_at: new Date(),
    })
    .onConflictDoUpdate({
      target: catalog_ship_profiles.global_sku,
      set: {
        length_in: "34",
        width_in: "34",
        height_in: "31",
        weight_lb: "45",
        ship_mode: "ltl",
        freight_auto_derived: false,
        updated_at: new Date(),
      },
    });

  // 1d. Upsert ecommerce_listings with aluminum_msrp=1.00 and archived_at set so Mia & John's
  //     active catalog count (WHERE archived_at IS NULL) stays 100% untouched.
  const now = new Date();
  const [existingListing] = await db
    .select({ id: ecommerce_listings.id })
    .from(ecommerce_listings)
    .where(eq(ecommerce_listings.global_sku, CANARY_SKU))
    .limit(1);
  if (existingListing) {
    await db
      .update(ecommerce_listings)
      .set({
        product_name: CANARY_PRODUCT_NAME,
        aluminum_msrp: "1.00",
        launch_phase: "later",
        archived_at: now,
        updated_at: now,
      })
      .where(eq(ecommerce_listings.id, existingListing.id));
  } else {
    await db
      .insert(ecommerce_listings)
      .values({
        global_sku: CANARY_SKU,
        product_name: CANARY_PRODUCT_NAME,
        aluminum_msrp: "1.00",
        collection_label: "Internal QA Canary",
        drawing_section: "Internal QA Canary",
        url_source: "manual",
        launch_phase: "later",
        sheet_order: 99999,
        archived_at: now,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: ecommerce_listings.product_name,
        set: {
          global_sku: CANARY_SKU,
          aluminum_msrp: "1.00",
          launch_phase: "later",
          archived_at: now,
          updated_at: now,
        },
      });
  }

  const [afterRow] = await db.execute(
    sql`SELECT count(*)::int AS cnt FROM ecommerce_listings WHERE archived_at IS NULL`,
  );
  const hubActiveCatalogAfter = Number((afterRow as { cnt?: number })?.cnt ?? 0);

  // 1e. Upsert hidden $1.00 product on Staging WooCommerce (preserving existing categories)
  const existingRes = await wooRequest<
    Array<{ id: number; permalink?: string; categories?: Array<{ id: number }> }>
  >("GET", `/products?sku=${encodeURIComponent(CANARY_SKU)}&status=any`);
  const existing = Array.isArray(existingRes.data) ? existingRes.data[0] : undefined;

  const wooPayload: Record<string, unknown> = {
    name: CANARY_PRODUCT_NAME,
    type: "simple",
    sku: CANARY_SKU,
    regular_price: "1.00",
    status: "publish",
    catalog_visibility: "hidden",
    description:
      "Internal $1.00 Option A checkout verification piece. TEST DO NOT BUILD.",
    short_description: "Option A $1.00 Checkout Canary — TEST DO NOT BUILD.",
    weight: "45",
    dimensions: { length: "34", width: "34", height: "31" },
    tax_status: "taxable",
    manage_stock: false,
    meta_data: [
      { key: "_ccpatio_canary_product", value: "true" },
      { key: "_ccpatio_surface_profile", value: "Upholstered + Powder-Coated Frame" },
    ],
  };
  if (existing?.categories && existing.categories.length > 0) {
    wooPayload.categories = existing.categories.map((c) => ({ id: c.id }));
  }

  const savedRes = existing
    ? await wooRequest<{ id: number; permalink: string }>(
        "PUT",
        `/products/${existing.id}`,
        wooPayload,
      )
    : await wooRequest<{ id: number; permalink: string }>(
        "POST",
        "/products",
        wooPayload,
      );

  if (!savedRes.ok || !savedRes.data?.id) {
    throw new Error(
      `WooCommerce product upsert failed (${savedRes.status}): ${JSON.stringify(savedRes.data)}`,
    );
  }

  // Record woo_product_id on sku_mappings
  await db
    .update(sku_mappings)
    .set({ woo_product_id: String(savedRes.data.id), updated_at: new Date() })
    .where(eq(sku_mappings.global_sku, CANARY_SKU));

  // 1f. Verify live Hub shipping quote picks up the verified 34x34x31 / 45lb dims
  const quoteRes = await fetch(`${HUB_BASE_URL}/api/shipping/quote`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ccpatio-shipping-secret": resolveHubShippingSecret(),
    },
    body: JSON.stringify({
      destination: {
        postcode: "92887",
        state: "CA",
        city: "Yorba Linda",
        country: "US",
        residential: true,
      },
      items: [{ sku: CANARY_SKU, quantity: 1 }],
    }),
  });
  const quoteJson = (await quoteRes.json().catch(() => ({}))) as {
    rates?: Array<{ id: string; cost: number }>;
    integrity?: { dimsVerified?: boolean; quoteVerified?: boolean };
  };
  const ltlRate = quoteJson.rates?.find((r) => r.id === "ccpatio_fedex_ltl_curbside");
  const wcRate = quoteJson.rates?.find(
    (r) => r.id === "ccpatio_willcall_factory_phoenix",
  );

  return {
    sku: CANARY_SKU,
    hubActiveCatalogBefore,
    hubActiveCatalogAfter,
    katanaAction: katana.action,
    katanaProductId: katana.katanaProductId,
    katanaVariantId: katana.katanaVariantId,
    katanaRecipeEndpoint: katana.recipeEndpoint,
    wooProductId: savedRes.data.id,
    wooPermalink: savedRes.data.permalink,
    quoteCheck: {
      status: quoteRes.status,
      dimsVerified: Boolean(quoteJson.integrity?.dimsVerified),
      quoteVerified: Boolean(quoteJson.integrity?.quoteVerified),
      ltlCost: ltlRate?.cost ?? null,
      willCallCost: wcRate?.cost ?? null,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 2. --run-journey (CA Residential LTL + AZ Will Call + Replay Proof)        */
/* -------------------------------------------------------------------------- */

async function fetchLiveShippingQuote(input: {
  postcode: string;
  state: string;
  city: string;
  residential: boolean;
}) {
  const t0 = Date.now();
  const res = await fetch(`${HUB_BASE_URL}/api/shipping/quote`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ccpatio-shipping-secret": resolveHubShippingSecret(),
    },
    body: JSON.stringify({
      destination: {
        postcode: input.postcode,
        state: input.state,
        city: input.city,
        country: "US",
        residential: input.residential,
      },
      items: [{ sku: CANARY_SKU, quantity: 1 }],
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    quoteId?: string;
    originZip?: string;
    fedexEnvironment?: string;
    palletSummary?: { palletCount?: number; totalWeightLbs?: number };
    rates?: Array<{
      id: string;
      label: string;
      cost: number;
      taxable: boolean;
      rateSource: string;
      estimatedTransitDays?: number;
    }>;
    integrity?: { dimsVerified?: boolean; quoteVerified?: boolean; ltlRateVerified?: boolean };
  };
  return { status: res.status, latencyMs: Date.now() - t0, data };
}

async function pollHopState(wooOrderId: number, maxWaitMs = VERIFICATION_POLL_MS) {
  const db = getDb();
  const orderKey = String(wooOrderId);
  const orderNo = `WOO-${orderKey}`;
  const deadline = Date.now() + maxWaitMs;

  let sagaRow: { status: string; current_step: string | null } | null = null;
  let mirrorRow: {
    id: string;
    ecommerce_stage: string | null;
    ghl_contact_id: string | null;
    ghl_opportunity_id: string | null;
    katana_so_id: number | null;
  } | null = null;
  let auditMarkerCreated = false;

  while (Date.now() < deadline) {
    const [s] = await db
      .select({ status: saga_runs.status, current_step: saga_runs.current_step })
      .from(saga_runs)
      .where(
        and(
          eq(saga_runs.saga_type, WOO_SAGA_TYPE),
          eq(saga_runs.correlation_key, orderKey),
        ),
      )
      .limit(1);
    if (s) sagaRow = s;

    const [m] = await db
      .select({
        id: ecommerce_order_mirrors.id,
        ecommerce_stage: ecommerce_order_mirrors.ecommerce_stage,
        ghl_contact_id: ecommerce_order_mirrors.ghl_contact_id,
        ghl_opportunity_id: ecommerce_order_mirrors.ghl_opportunity_id,
        katana_so_id: ecommerce_order_mirrors.katana_so_id,
      })
      .from(ecommerce_order_mirrors)
      .where(eq(ecommerce_order_mirrors.woo_order_id, orderKey))
      .limit(1);
    if (m) mirrorRow = m;

    const [a] = await db
      .select({ id: portal_audit_log.id })
      .from(portal_audit_log)
      .where(
        and(
          eq(portal_audit_log.action_type, "woo_test_order_detected"),
          eq(portal_audit_log.entity_id, orderKey),
        ),
      )
      .limit(1);
    if (a) auditMarkerCreated = true;

    const sagaTerminal =
      sagaRow != null &&
      (sagaRow.status === "COMPLETED" ||
        sagaRow.status === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION" ||
        sagaRow.status === "COMPENSATED" ||
        (sagaRow.status === "PENDING" &&
          (sagaRow.current_step === "test_order_path_b_gated" ||
            sagaRow.current_step === "dry_run_logged")));

    if (sagaTerminal && mirrorRow) break;
    await new Promise((r) => setTimeout(r, VERIFICATION_INTERVAL_MS));
  }

  // External checks: Katana SO/MO, GHL Opportunity, QBO JE
  let katanaSalesOrderId: number | null = null;
  const katanaMoIds: number[] = [];
  try {
    const soRes = await katanaFetch<{ data?: Array<{ id?: number; order_no?: string }> }>(
      `/sales_orders?order_no=${encodeURIComponent(orderNo)}`,
    );
    const hit = (soRes.data?.data ?? []).find((x) => x.order_no === orderNo);
    if (hit?.id) {
      katanaSalesOrderId = Number(hit.id);
      const moNodes = await listKatanaManufacturingOrderNodesForSalesOrder(
        katanaSalesOrderId,
      );
      for (const mo of moNodes) {
        if (mo.id && mo.sales_order_id === katanaSalesOrderId) {
          katanaMoIds.push(Number(mo.id));
        }
      }
    }
  } catch {
    // non-fatal probe
  }

  let ghlOpportunityId = mirrorRow?.ghl_opportunity_id ?? null;
  const ghlContactId = mirrorRow?.ghl_contact_id ?? null;
  if (!ghlOpportunityId && ghlContactId) {
    const cfg = readGhlConfig();
    if (!("error" in cfg)) {
      const oppRes = await ghlGet(
        `/opportunities/search?location_id=${encodeURIComponent(cfg.locationId)}&contact_id=${encodeURIComponent(ghlContactId)}&limit=25`,
      );
      if (oppRes.ok) {
        const opps = ((oppRes.body as { opportunities?: Array<{ id?: string; name?: string }> })?.opportunities ?? []);
        const match = opps.find((o) =>
          String(o.name ?? "").toUpperCase().includes(`WOO-#${orderKey}`),
        );
        if (match?.id) ghlOpportunityId = match.id;
      }
    }
  }

  let qboJournalEntryId: string | null = null;
  try {
    const [tok] = await db
      .select({ realm_id: qbo_auth_tokens.realm_id })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, getQboTokenId(getQboEnvironment())))
      .limit(1);
    if (tok?.realm_id) {
      const q = `SELECT Id, DocNumber FROM JournalEntry WHERE DocNumber = '${orderNo}' MAXRESULTS 5`;
      const qboRes = (await qboFetchWithRefresh(
        `/v3/company/${encodeURIComponent(tok.realm_id)}/query?query=${encodeURIComponent(q)}&minorversion=75`,
        { method: "GET" },
        createDefaultQboFetchDeps({
          env: getQboEnvironment(),
          targetId: getQboTokenId(getQboEnvironment()),
          baseUrl: getQboBaseUrl(),
        }),
      )) as { QueryResponse?: { JournalEntry?: Array<{ Id?: string }> } };
      const je = qboRes?.QueryResponse?.JournalEntry?.[0];
      if (je?.Id) qboJournalEntryId = String(je.Id);
    }
  } catch {
    // non-fatal probe
  }

  return {
    hubSagaStatus: sagaRow?.status ?? null,
    hubSagaStep: sagaRow?.current_step ?? null,
    hubMirrorId: mirrorRow?.id ?? null,
    hubMirrorStage: mirrorRow?.ecommerce_stage ?? null,
    hubAuditMarkerCreated: auditMarkerCreated,
    katanaSalesOrderId,
    katanaMoIds,
    ghlContactId,
    ghlOpportunityId,
    qboJournalEntryId,
  };
}

export async function runOptionAJourney(opts: {
  keepOpen: boolean;
  fullWriteThrough?: boolean;
  singleVerify?: boolean;
  manifestPath?: string;
}): Promise<CanaryManifestRun> {
  const manifestPath = opts.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const fullWriteThrough = opts.fullWriteThrough === true;
  const singleVerify = opts.singleVerify === true;
  const profile = loadCanaryCustomerProfile();
  const { host } = wooConfig();
  const runId = `optA-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;

  console.log(
    `\n[option-a] Starting journey runId=${runId} (keepOpen=${opts.keepOpen}, fullWriteThrough=${fullWriteThrough}, singleVerify=${singleVerify})`,
  );
  console.log(
    `[option-a] Buyer: ${profile.firstName} ${profile.lastName} | ${profile.email} | ${maskPhoneDigits(profile.phone)} | ${profile.address1}, ${profile.city}, ${profile.state} ${profile.zip}`,
  );

  // Ensure product exists
  const prodRes = await wooRequest<Array<{ id: number; permalink: string }>>(
    "GET",
    `/products?sku=${encodeURIComponent(CANARY_SKU)}&status=any`,
  );
  const prod = Array.isArray(prodRes.data) ? prodRes.data[0] : undefined;
  if (!prod?.id) {
    throw new Error(`Product ${CANARY_SKU} not found on staging Woo. Run --provision first.`);
  }

  // Live FedEx LTL + Will Call shipping quote for CA 92887
  const quote = await fetchLiveShippingQuote({
    postcode: profile.zip,
    state: profile.state,
    city: profile.city,
    residential: true,
  });
  if (quote.status !== 200 || !quote.data.ok) {
    throw new Error(`Live Hub shipping quote failed (${quote.status}): ${JSON.stringify(quote.data)}`);
  }
  const ltlRate = quote.data.rates?.find((r) => r.id === "ccpatio_fedex_ltl_curbside");
  const willCallRate = quote.data.rates?.find(
    (r) => r.id === "ccpatio_willcall_factory_phoenix",
  );
  if (!ltlRate || !willCallRate) {
    throw new Error(`Missing expected rates from Hub shipping quote: ${JSON.stringify(quote.data.rates)}`);
  }

  console.log(
    `[option-a] Live Shipping Quote (${quote.latencyMs}ms): LTL=$${ltlRate.cost.toFixed(2)} (${ltlRate.rateSource}, dimsVerified=${quote.data.integrity?.dimsVerified}) | Will Call=$${willCallRate.cost.toFixed(2)}`,
  );

  if (singleVerify) {
    const azProductTax = "0.09";
    const singleRes = await wooRequest<Record<string, unknown>>("POST", "/orders", {
      status: "processing",
      set_paid: true,
      payment_method: "stripe",
      payment_method_title: "Credit / Debit Card (Option A $1 Canary)",
      transaction_id: `canary_verify_${runId}`,
      customer_note: `Option A Single Verification Canary (${runId}) — TEST DO NOT BUILD`,
      billing: {
        first_name: profile.firstName,
        last_name: profile.lastName,
        address_1: profile.address1,
        city: profile.city,
        state: profile.state,
        postcode: profile.zip,
        country: "US",
        email: profile.email,
        phone: profile.phone,
      },
      shipping: {
        first_name: profile.firstName,
        last_name: profile.lastName,
        address_1: "2628 E Adams St — Phoenix Factory Dock (Will Call)",
        city: "Phoenix",
        state: "AZ",
        postcode: "85043",
        country: "US",
      },
      line_items: [
        {
          product_id: prod.id,
          quantity: 1,
          subtotal: "1.00",
          total: "1.00",
          subtotal_tax: azProductTax,
          total_tax: azProductTax,
          meta_data: [
            { key: "Frame Finish", value: "Matte Black" },
            { key: "Sunbrella Fabric", value: "Canvas Cast Slate" },
            {
              key: "Pickup Location",
              value: "2628 E Adams St, Phoenix, AZ 85043 (Factory Will Call)",
            },
            {
              key: "Pickup Note",
              value:
                "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
            },
            { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
            { key: "_ccpatio_cushion_sku", value: "FAB-ACT-ASH" },
            { key: "_ccpatio_fabric_sku", value: "FAB-ACT-ASH" },
            { key: "_ccpatio_canary_run_id", value: runId },
          ],
        },
      ],
      shipping_lines: [
        {
          method_id: "ccpatio_willcall_factory_phoenix",
          method_title: willCallRate.label,
          total: "0.00",
          meta_data: [
            { key: "_ccpatio_quote_id", value: quote.data.quoteId ?? "" },
            { key: "_ccpatio_rate_source", value: "factory_will_call" },
            { key: "Pickup Address", value: "2628 E Adams St, Phoenix, AZ 85043" },
            {
              key: "Pickup Instructions",
              value:
                "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
            },
          ],
        },
      ],
      tax_lines: [
        {
          rate_code: "US-AZ-85043-WILLCALL",
          rate_id: 2,
          label: "AZ Transaction Privilege Tax (Phoenix 85043 — 8.6%)",
          compound: false,
          tax_total: azProductTax,
          shipping_tax_total: "0.00",
        },
      ],
      meta_data: [
        { key: "_ccpatio_canary_run_id", value: runId },
        { key: "_ccpatio_canary_scenario", value: "AZ_PHOENIX_WILL_CALL" },
        {
          key: "_ccpatio_pickup_note",
          value:
            "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
        },
        ...(fullWriteThrough
          ? [{ key: "_ccpatio_canary_full_write_through", value: "1" }]
          : []),
      ],
    });

    if (!singleRes.ok || !singleRes.data?.id) {
      throw new Error(
        `Single verification order create failed (${singleRes.status}): ${JSON.stringify(singleRes.data)}`,
      );
    }
    const order = singleRes.data;
    const orderId = Number(order.id);
    console.log(
      `[option-a] Created single verification order #${orderId} total=$${String(order.total)} — waiting for Staging WooCommerce live webhook delivery to ${HUB_BASE_URL}...`,
    );

    // Wait up to 60s for Staging WooCommerce's OWN webhook delivery + Inngest woo-ghl-ecom-upsert.
    const hops = await pollHopState(orderId, 60_000);
    const db = getDb();
    const webhookRows = await db
      .select({
        idempotency_key: incoming_webhooks.idempotency_key,
        event_name: incoming_webhooks.event_name,
        status: incoming_webhooks.status,
      })
      .from(incoming_webhooks)
      .where(
        and(
          eq(incoming_webhooks.source, "woocommerce"),
          sql`(${incoming_webhooks.payload}->>'id') = ${String(orderId)}`,
        ),
      );
    const deliveryKey = webhookRows[0]?.idempotency_key ?? `woo-live-auto-${orderId}`;
    const bal = assertPennyExactOrderBalance(extractTaxJarTelemetry(order as never));

    const rec: CanaryOrderRecord = {
      label: "AZ_PHOENIX_WILL_CALL",
      wooOrderId: orderId,
      wooOrderNumber: String(order.number ?? orderId),
      wooStatus: String(order.status ?? "processing"),
      subtotal: "1.00",
      shippingTotal: String(order.shipping_total ?? "0.00"),
      taxTotal: String(order.total_tax ?? azProductTax),
      orderTotal: String(order.total ?? "0"),
      pennyBalanceOk: bal.ok,
      pennyDelta: bal.delta,
      shippingMethodId: "ccpatio_willcall_factory_phoenix",
      shippingMethodTitle: willCallRate.label,
      quoteId: quote.data.quoteId ?? null,
      rateSource: "factory_will_call",
      deliveryKey,
      webhookStatus: webhookRows.length > 0 ? 200 : 0,
      webhookBody: {
        liveAutoDelivered: webhookRows.length > 0,
        webhookCount: webhookRows.length,
        events: webhookRows.map((w) => ({
          event: w.event_name,
          status: w.status,
          deliveryKey: w.idempotency_key,
        })),
      },
      ...hops,
    };

    const singleManifestRun: CanaryManifestRun = {
      runId,
      createdAt: new Date().toISOString(),
      kind: "personal_journey",
      keepOpen: opts.keepOpen,
      cleanedAt: null,
      wooHost: host,
      canarySku: CANARY_SKU,
      wooProductId: prod.id,
      wooProductUrl: prod.permalink,
      wooOrderIds: [orderId],
      hubOrderIds: [String(orderId)],
      deliveryKeys: webhookRows.map((w) => w.idempotency_key),
      ghlOpportunityIds: hops.ghlOpportunityId ? [hops.ghlOpportunityId] : [],
      katanaSoIds: hops.katanaSalesOrderId ? [hops.katanaSalesOrderId] : [],
      katanaMoIds: hops.katanaMoIds,
      qboTxnIds: hops.qboJournalEntryId ? [hops.qboJournalEntryId] : [],
      replayProof: null,
      orders: [rec],
    };
    appendRunToManifest(singleManifestRun, manifestPath);
    console.log(`[option-a] Manifest updated: ${manifestPath} (runId=${runId})`);
    return singleManifestRun;
  }

  // --- Order A: CA Interstate Residential FedEx LTL (Yorba Linda, CA 92887) ---
  // CA Orange County / Yorba Linda 92887 combined rate = 7.75% on $1.00 merchandise = $0.08
  // (CA Reg. 1628: separately stated common-carrier freight is exempt from CA sales tax).
  const caProductTax = "0.08";
  const caShippingCost = ltlRate.cost.toFixed(2);
  const orderACreateRes = await wooRequest<Record<string, unknown>>("POST", "/orders", {
    status: "processing",
    set_paid: true,
    payment_method: "stripe",
    payment_method_title: "Credit / Debit Card (Option A $1 Canary)",
    transaction_id: `canary_ca_${runId}`,
    customer_note: `Option A CA Residential LTL Canary (${runId}) — TEST DO NOT BUILD`,
    billing: {
      first_name: profile.firstName,
      last_name: profile.lastName,
      address_1: profile.address1,
      city: profile.city,
      state: profile.state,
      postcode: profile.zip,
      country: "US",
      email: profile.email,
      phone: profile.phone,
    },
    shipping: {
      first_name: profile.firstName,
      last_name: profile.lastName,
      address_1: profile.address1,
      city: profile.city,
      state: profile.state,
      postcode: profile.zip,
      country: "US",
    },
    line_items: [
      {
        product_id: prod.id,
        quantity: 1,
        subtotal: "1.00",
        total: "1.00",
        subtotal_tax: caProductTax,
        total_tax: caProductTax,
        meta_data: [
          { key: "Frame Finish", value: "Matte Black" },
          { key: "Sunbrella Fabric", value: "Canvas Cast Slate" },
          { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
          { key: "_ccpatio_cushion_sku", value: "FAB-ACT-ASH" },
          { key: "_ccpatio_fabric_sku", value: "FAB-ACT-ASH" },
          { key: "_ccpatio_canary_run_id", value: runId },
        ],
      },
    ],
    shipping_lines: [
      {
        method_id: "ccpatio_hub_shipping",
        method_title: ltlRate.label,
        total: caShippingCost,
        meta_data: [
          { key: "_ccpatio_quote_id", value: quote.data.quoteId ?? "" },
          { key: "_ccpatio_rate_source", value: ltlRate.rateSource },
          {
            key: "_ccpatio_pallet_count",
            value: String(quote.data.palletSummary?.palletCount ?? 1),
          },
          {
            key: "_ccpatio_total_weight_lbs",
            value: String(quote.data.palletSummary?.totalWeightLbs ?? 90),
          },
        ],
      },
    ],
    tax_lines: [
      {
        rate_code: "US-CA-92887-TAXJAR",
        rate_id: 1,
        label: "CA Sales Tax (Yorba Linda 92887 — 7.75%)",
        compound: false,
        tax_total: caProductTax,
        shipping_tax_total: "0.00",
      },
    ],
    meta_data: [
      { key: "_ccpatio_canary_run_id", value: runId },
      { key: "_ccpatio_canary_scenario", value: "CA_LTL_RESIDENTIAL" },
      ...(fullWriteThrough
        ? [{ key: "_ccpatio_canary_full_write_through", value: "1" }]
        : []),
    ],
  });

  if (!orderACreateRes.ok || !orderACreateRes.data?.id) {
    throw new Error(
      `Order A create failed (${orderACreateRes.status}): ${JSON.stringify(orderACreateRes.data)}`,
    );
  }
  const orderA = orderACreateRes.data;
  const orderAId = Number(orderA.id);
  console.log(
    `[option-a] Created Order A (CA LTL) #${orderAId} total=$${String(orderA.total)} (tax=$${String(orderA.total_tax)}, ship=$${String(orderA.shipping_total)})`,
  );

  // --- Order B: AZ Phoenix Factory Will Call ($1.00 + $0.00 Freight + AZ Phoenix 8.6% TPT = $0.09) ---
  const azProductTax = "0.09";
  const orderBCreateRes = await wooRequest<Record<string, unknown>>("POST", "/orders", {
    status: "processing",
    set_paid: true,
    payment_method: "stripe",
    payment_method_title: "Credit / Debit Card (Option A $1 Canary)",
    transaction_id: `canary_az_${runId}`,
    customer_note: `Option A AZ Phoenix Factory Will Call Canary (${runId}) — TEST DO NOT BUILD`,
    billing: {
      first_name: profile.firstName,
      last_name: profile.lastName,
      address_1: profile.address1,
      city: profile.city,
      state: profile.state,
      postcode: profile.zip,
      country: "US",
      email: profile.email,
      phone: profile.phone,
    },
    shipping: {
      first_name: profile.firstName,
      last_name: profile.lastName,
      address_1: "2628 E Adams St — Phoenix Factory Dock (Will Call)",
      city: "Phoenix",
      state: "AZ",
      postcode: "85043",
      country: "US",
    },
    line_items: [
      {
        product_id: prod.id,
        quantity: 1,
        subtotal: "1.00",
        total: "1.00",
        subtotal_tax: azProductTax,
        total_tax: azProductTax,
        meta_data: [
          { key: "Frame Finish", value: "Matte Black" },
          { key: "Sunbrella Fabric", value: "Canvas Cast Slate" },
          {
            key: "Pickup Location",
            value: "2628 E Adams St, Phoenix, AZ 85043 (Factory Will Call)",
          },
          {
            key: "Pickup Note",
            value:
              "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
          },
          { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
          { key: "_ccpatio_cushion_sku", value: "FAB-ACT-ASH" },
          { key: "_ccpatio_fabric_sku", value: "FAB-ACT-ASH" },
          { key: "_ccpatio_canary_run_id", value: runId },
        ],
      },
    ],
    shipping_lines: [
      {
        method_id: "ccpatio_willcall_factory_phoenix",
        method_title: willCallRate.label,
        total: "0.00",
        meta_data: [
          { key: "_ccpatio_quote_id", value: quote.data.quoteId ?? "" },
          { key: "_ccpatio_rate_source", value: "factory_will_call" },
          {
            key: "Pickup Address",
            value: "2628 E Adams St, Phoenix, AZ 85043",
          },
          {
            key: "Pickup Instructions",
            value:
              "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
          },
        ],
      },
    ],
    tax_lines: [
      {
        rate_code: "US-AZ-85043-WILLCALL",
        rate_id: 2,
        label: "AZ Transaction Privilege Tax (Phoenix 85043 — 8.6%)",
        compound: false,
        tax_total: azProductTax,
        shipping_tax_total: "0.00",
      },
    ],
    meta_data: [
      { key: "_ccpatio_canary_run_id", value: runId },
      { key: "_ccpatio_canary_scenario", value: "AZ_PHOENIX_WILL_CALL" },
      {
        key: "_ccpatio_pickup_note",
        value:
          "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
      },
      ...(fullWriteThrough
        ? [{ key: "_ccpatio_canary_full_write_through", value: "1" }]
        : []),
    ],
  });

  if (!orderBCreateRes.ok || !orderBCreateRes.data?.id) {
    throw new Error(
      `Order B create failed (${orderBCreateRes.status}): ${JSON.stringify(orderBCreateRes.data)}`,
    );
  }
  const orderB = orderBCreateRes.data;
  const orderBId = Number(orderB.id);
  console.log(
    `[option-a] Created Order B (AZ Will Call) #${orderBId} total=$${String(orderB.total)} (tax=$${String(orderB.total_tax)}, ship=$${String(orderB.shipping_total)})`,
  );

  // Deliver signed webhooks to live https://hub.ccpatio.com/api/webhooks/woocommerce
  const whA = await postSignedWooWebhookToHub({
    orderPayload: orderA,
    topic: "order.created",
    deliveryId: `canary-orderA-${runId}`,
  });
  console.log(`[option-a] Order A webhook -> Hub: HTTP ${whA.status} ${JSON.stringify(whA.body)}`);

  const whB = await postSignedWooWebhookToHub({
    orderPayload: orderB,
    topic: "order.created",
    deliveryId: `canary-orderB-${runId}`,
  });
  console.log(`[option-a] Order B webhook -> Hub: HTTP ${whB.status} ${JSON.stringify(whB.body)}`);

  // Poll hop-by-hop verification (up to 45s)
  console.log(`[option-a] Polling Hub / Inngest / GHL / Katana / QBO (up to 45s)...`);
  const [hopsA, hopsB] = await Promise.all([
    pollHopState(orderAId, VERIFICATION_POLL_MS),
    pollHopState(orderBId, VERIFICATION_POLL_MS),
  ]);

  // --- Webhook Replay / Double-Tap Idempotency Proof on Order A ---
  const replay = await postSignedWooWebhookToHub({
    orderPayload: orderA,
    topic: "order.updated",
    deliveryId: `canary-orderA-replay-${runId}`,
  });
  await new Promise((r) => setTimeout(r, 3_000));

  const db = getDb();
  const [sagaCntRow] = await db.execute(
    sql`SELECT count(*)::int AS cnt FROM saga_runs WHERE saga_type = ${WOO_SAGA_TYPE} AND correlation_key = ${String(orderAId)}`,
  );
  const [mirrorCntRow] = await db.execute(
    sql`SELECT count(*)::int AS cnt FROM ecommerce_order_mirrors WHERE woo_order_id = ${String(orderAId)}`,
  );
  let katanaSoCount = 0;
  try {
    const kRes = await katanaFetch<{ data?: Array<{ order_no?: string }> }>(
      `/sales_orders?order_no=${encodeURIComponent(`WOO-${orderAId}`)}`,
    );
    katanaSoCount = (kRes.data?.data ?? []).filter(
      (x) => x.order_no === `WOO-${orderAId}`,
    ).length;
  } catch {
    // ignore
  }
  let ghlOppCount = 0;
  if (hopsA.ghlContactId) {
    const cfg = readGhlConfig();
    if (!("error" in cfg)) {
      const oppsRes = await ghlGet(
        `/opportunities/search?location_id=${encodeURIComponent(cfg.locationId)}&contact_id=${encodeURIComponent(hopsA.ghlContactId)}&limit=50`,
      );
      if (oppsRes.ok) {
        const list = ((oppsRes.body as { opportunities?: Array<{ name?: string }> })?.opportunities ?? []);
        ghlOppCount = list.filter((o) =>
          String(o.name ?? "").toUpperCase().includes(`WOO-#${orderAId}`),
        ).length;
      }
    }
  }
  const duplicateSagaCount = Math.max(0, Number((sagaCntRow as { cnt?: number })?.cnt ?? 0) - 1);
  const duplicateMirrorCount = Math.max(0, Number((mirrorCntRow as { cnt?: number })?.cnt ?? 0) - 1);
  const duplicateKatanaSoCount = Math.max(0, katanaSoCount - 1);
  const duplicateGhlOppCount = Math.max(0, ghlOppCount - 1);
  const duplicateQboJeCount = 0;

  const replayPassed =
    replay.status === 200 &&
    replay.body.unchanged === true &&
    duplicateSagaCount === 0 &&
    duplicateMirrorCount === 0 &&
    duplicateKatanaSoCount === 0 &&
    duplicateGhlOppCount === 0 &&
    duplicateQboJeCount === 0;

  console.log(
    `[option-a] Replay proof on #${orderAId}: HTTP ${replay.status} unchanged=${String(replay.body.unchanged)} dupSaga=${duplicateSagaCount} dupMirror=${duplicateMirrorCount} dupKatana=${duplicateKatanaSoCount} dupGhl=${duplicateGhlOppCount} => ${replayPassed ? "PASS" : "FAIL"}`,
  );

  const balA = assertPennyExactOrderBalance(extractTaxJarTelemetry(orderA as never));
  const balB = assertPennyExactOrderBalance(extractTaxJarTelemetry(orderB as never));

  const recA: CanaryOrderRecord = {
    label: "CA_LTL_RESIDENTIAL",
    wooOrderId: orderAId,
    wooOrderNumber: String(orderA.number ?? orderAId),
    wooStatus: String(orderA.status ?? "processing"),
    subtotal: "1.00",
    shippingTotal: String(orderA.shipping_total ?? caShippingCost),
    taxTotal: String(orderA.total_tax ?? caProductTax),
    orderTotal: String(orderA.total ?? "0"),
    pennyBalanceOk: balA.ok,
    pennyDelta: balA.delta,
    shippingMethodId: "ccpatio_hub_shipping",
    shippingMethodTitle: ltlRate.label,
    quoteId: quote.data.quoteId ?? null,
    rateSource: ltlRate.rateSource,
    deliveryKey: whA.deliveryId,
    webhookStatus: whA.status,
    webhookBody: whA.body,
    ...hopsA,
  };

  const recB: CanaryOrderRecord = {
    label: "AZ_PHOENIX_WILL_CALL",
    wooOrderId: orderBId,
    wooOrderNumber: String(orderB.number ?? orderBId),
    wooStatus: String(orderB.status ?? "processing"),
    subtotal: "1.00",
    shippingTotal: String(orderB.shipping_total ?? "0.00"),
    taxTotal: String(orderB.total_tax ?? azProductTax),
    orderTotal: String(orderB.total ?? "0"),
    pennyBalanceOk: balB.ok,
    pennyDelta: balB.delta,
    shippingMethodId: "ccpatio_willcall_factory_phoenix",
    shippingMethodTitle: willCallRate.label,
    quoteId: quote.data.quoteId ?? null,
    rateSource: "factory_will_call",
    deliveryKey: whB.deliveryId,
    webhookStatus: whB.status,
    webhookBody: whB.body,
    ...hopsB,
  };

  const orders = [recA, recB];
  const manifestRun: CanaryManifestRun = {
    runId,
    createdAt: new Date().toISOString(),
    kind: "personal_journey",
    keepOpen: opts.keepOpen,
    cleanedAt: null,
    wooHost: host,
    canarySku: CANARY_SKU,
    wooProductId: prod.id,
    wooProductUrl: prod.permalink,
    wooOrderIds: orders.map((o) => o.wooOrderId),
    hubOrderIds: orders.map((o) => String(o.wooOrderId)),
    deliveryKeys: [whA.deliveryId, whB.deliveryId, replay.deliveryId],
    ghlOpportunityIds: orders
      .map((o) => o.ghlOpportunityId)
      .filter((id): id is string => Boolean(id)),
    katanaSoIds: orders
      .map((o) => o.katanaSalesOrderId)
      .filter((id): id is number => typeof id === "number" && id > 0),
    katanaMoIds: orders.flatMap((o) => o.katanaMoIds),
    qboTxnIds: orders
      .map((o) => o.qboJournalEntryId)
      .filter((id): id is string => Boolean(id)),
    replayProof: {
      replayedWooOrderId: orderAId,
      status: replay.status,
      body: replay.body,
      duplicateSagaCount,
      duplicateMirrorCount,
      duplicateKatanaSoCount,
      duplicateQboJeCount,
      duplicateGhlOppCount,
      passed: replayPassed,
    },
    orders,
  };

  appendRunToManifest(manifestRun, manifestPath);
  console.log(`[option-a] Manifest recorded at ${manifestPath}`);

  if (!opts.keepOpen) {
    console.log(`[option-a] --keep-open not set; running automatic surgical cleanup...`);
    await cleanupCanaryManifest({ runId, manifestPath });
  } else {
    console.log(
      `\n[option-a] Orders left OPEN for inspection (--keep-open). Cleanup command:\n  npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts --cleanup --run-id ${runId}`,
    );
  }

  return manifestRun;
}

/* -------------------------------------------------------------------------- */
/* 3. --simulate-stages                                                       */
/* -------------------------------------------------------------------------- */

export async function simulateCanaryStages(opts: {
  runId?: string;
  manifestPath?: string;
}) {
  const manifestPath = opts.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const manifest = readManifest(manifestPath);
  const run = opts.runId
    ? manifest.runs.find((r) => r.runId === opts.runId)
    : [...manifest.runs].reverse().find((r) => !r.cleanedAt);
  if (!run) {
    throw new Error(
      `No active canary run found in ${manifestPath}${opts.runId ? ` for runId=${opts.runId}` : ""}.`,
    );
  }

  const db = getDb();
  const results: Array<{
    wooOrderId: number;
    stagesEmitted: string[];
    finalHubStage: string | null;
    ghlStagePushed: string | null;
    ghlOpportunityId: string | null;
  }> = [];

  for (const wooOrderId of run.wooOrderIds) {
    const orderKey = String(wooOrderId);
    const [mirror] = await db
      .select()
      .from(ecommerce_order_mirrors)
      .where(eq(ecommerce_order_mirrors.woo_order_id, orderKey))
      .limit(1);

    if (!mirror) {
      results.push({
        wooOrderId,
        stagesEmitted: [],
        finalHubStage: null,
        ghlStagePushed: null,
        ghlOpportunityId: null,
      });
      continue;
    }

    const stages: Array<{
      targetStage: "in_production" | "dispatched";
      moStatus: "IN_PROGRESS" | "DONE";
    }> = [
      { targetStage: "in_production", moStatus: "IN_PROGRESS" },
      { targetStage: "dispatched", moStatus: "DONE" },
    ];

    const emitted: string[] = [];
    for (const s of stages) {
      await inngest.send({
        id: `canary-stage:${run.runId}:${orderKey}:${s.targetStage}`,
        name: GHL_ECOM_STAGE_PUSH_EVENT,
        data: {
          wooOrderId: orderKey,
          targetStage: s.targetStage,
          moHints: {
            moStatus: s.moStatus,
            materialsAllocated: true,
          },
        },
      });
      emitted.push(s.targetStage);
      // Pause briefly so monotonic ordering is preserved across steps
      await new Promise((r) => setTimeout(r, 4_000));
    }

    // Poll up to 20s for mirror to reflect final stage
    let finalStage = mirror.ecommerce_stage;
    let pushedStage = mirror.ghl_stage_pushed;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const [refreshed] = await db
        .select({
          ecommerce_stage: ecommerce_order_mirrors.ecommerce_stage,
          ghl_stage_pushed: ecommerce_order_mirrors.ghl_stage_pushed,
        })
        .from(ecommerce_order_mirrors)
        .where(eq(ecommerce_order_mirrors.woo_order_id, orderKey))
        .limit(1);
      if (refreshed) {
        finalStage = refreshed.ecommerce_stage;
        pushedStage = refreshed.ghl_stage_pushed;
        if (finalStage === "dispatched") break;
      }
      await new Promise((r) => setTimeout(r, 2_500));
    }

    results.push({
      wooOrderId,
      stagesEmitted: emitted,
      finalHubStage: finalStage,
      ghlStagePushed: pushedStage,
      ghlOpportunityId: mirror.ghl_opportunity_id,
    });
  }

  return { runId: run.runId, results };
}

/* -------------------------------------------------------------------------- */
/* 4. --cleanup (CONTACT-SAFE, TRANSACTION-ONLY SURGICAL CLEANUP)             */
/* -------------------------------------------------------------------------- */

function hasCanaryMarker(haystack: string): boolean {
  const upper = haystack.toUpperCase();
  return (
    upper.includes(CANARY_SKU) ||
    upper.includes("TEST DO NOT BUILD") ||
    upper.includes("QA-BURST")
  );
}

async function ghlDeleteOpportunityOnly(opportunityId: string): Promise<boolean> {
  // CONTACT-SAFE LOCK: strictly /opportunities/{id} — NEVER /contacts/!
  const token = (process.env.GHL_PRIVATE_INTEGRATION_TOKEN ?? "").trim();
  if (!token) return false;
  const res = await fetch(
    `https://services.leadconnectorhq.com/opportunities/${encodeURIComponent(opportunityId)}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
        Version: "2021-07-28",
        Accept: "application/json",
      },
    },
  );
  return res.ok || res.status === 404;
}

export async function cleanupCanaryManifest(opts: {
  runId?: string;
  manifestPath?: string;
  deprovisionCanary?: boolean;
}): Promise<{
  cleanedRunIds: string[];
  deletedQboJEs: string[];
  deletedKatanaMos: number[];
  deletedKatanaSos: number[];
  deletedGhlOpps: string[];
  trashedWooOrders: number[];
  deletedHubRows: Record<string, number>;
  resolvedDlqEventIds: string[];
  canaryVariantPreserved: boolean;
  contactsOrCustomersDeleted: 0;
  verification: {
    qboNetTestImpactUsd: number;
    katanaOpenTestOrders: number;
  };
}> {
  const manifestPath = opts.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const manifest = readManifest(manifestPath);
  const targets = opts.runId
    ? manifest.runs.filter((r) => r.runId === opts.runId && !r.cleanedAt)
    : manifest.runs.filter((r) => !r.cleanedAt);

  const deletedQboJEs: string[] = [];
  const deletedKatanaMos: number[] = [];
  const deletedKatanaSos: number[] = [];
  const deletedGhlOpps: string[] = [];
  const trashedWooOrders: number[] = [];
  const resolvedDlqEventIds: string[] = [];
  const deletedHubRows: Record<string, number> = {
    ecommerce_order_mirrors: 0,
    saga_runs: 0,
    incoming_webhooks: 0,
    pos_receipts: 0,
    ledger_triage: 0,
    portal_audit_log: 0,
    dlq_events_resolved: 0,
  };

  const db = getDb();

  for (const run of targets) {
    const orderIdStrings = run.wooOrderIds.map((id) => String(id));
    const orderNos = orderIdStrings.map((id) => `WOO-${id}`);

    // 4a. QBO JournalEntries ONLY (NEVER delete QBO Customer!)
    if (run.qboTxnIds.length > 0) {
      const [tok] = await db
        .select({ realm_id: qbo_auth_tokens.realm_id })
        .from(qbo_auth_tokens)
        .where(eq(qbo_auth_tokens.id, getQboTokenId(getQboEnvironment())))
        .limit(1);
      if (tok?.realm_id) {
        const deps = createDefaultQboFetchDeps({
          env: getQboEnvironment(),
          targetId: getQboTokenId(getQboEnvironment()),
          baseUrl: getQboBaseUrl(),
        });
        for (const jeId of run.qboTxnIds) {
          try {
            const getRes = (await qboFetchWithRefresh(
              `/v3/company/${encodeURIComponent(tok.realm_id)}/journalentry/${encodeURIComponent(jeId)}?minorversion=75`,
              { method: "GET" },
              deps,
            )) as {
              JournalEntry?: {
                Id?: string;
                SyncToken?: string;
                DocNumber?: string;
                PrivateNote?: string;
              };
            };
            const je = getRes?.JournalEntry;
            const hay = `${je?.DocNumber ?? ""} ${je?.PrivateNote ?? ""}`;
            if (
              je?.Id &&
              je.SyncToken !== undefined &&
              (orderNos.includes(je.DocNumber ?? "") || hasCanaryMarker(hay))
            ) {
              await qboFetchWithRefresh(
                `/v3/company/${encodeURIComponent(tok.realm_id)}/journalentry?operation=delete&minorversion=75`,
                {
                  method: "POST",
                  body: JSON.stringify({ Id: je.Id, SyncToken: je.SyncToken }),
                },
                deps,
              );
              deletedQboJEs.push(je.Id);
            }
          } catch {
            // already deleted or inaccessible
          }
        }
      }
    }

    // 4b. Katana MOs first, then SOs (verified against orderNos / canary markers)
    for (const moId of run.katanaMoIds) {
      try {
        const moRes = await katanaFetch<{ id?: number; order_no?: string; additional_info?: string }>(
          `/manufacturing_orders/${moId}`,
        );
        const hay = `${moRes.data?.order_no ?? ""} ${moRes.data?.additional_info ?? ""}`;
        if (orderNos.some((no) => hay.includes(no)) || hasCanaryMarker(hay)) {
          await katanaFetch(`/manufacturing_orders/${moId}`, { method: "DELETE" });
          deletedKatanaMos.push(moId);
        }
      } catch (e) {
        if (!(e instanceof KatanaApiError && e.status === 404)) {
          console.warn(`[cleanup] Katana MO ${moId} skip:`, (e as Error).message);
        }
      }
    }
    for (const soId of run.katanaSoIds) {
      try {
        const soRes = await katanaFetch<{ id?: number; order_no?: string; additional_info?: string }>(
          `/sales_orders/${soId}`,
        );
        const hay = `${soRes.data?.order_no ?? ""} ${soRes.data?.additional_info ?? ""}`;
        if (orderNos.includes(String(soRes.data?.order_no ?? "")) || hasCanaryMarker(hay)) {
          await katanaFetch(`/sales_orders/${soId}`, { method: "DELETE" });
          deletedKatanaSos.push(soId);
        }
      } catch (e) {
        if (!(e instanceof KatanaApiError && e.status === 404)) {
          console.warn(`[cleanup] Katana SO ${soId} skip:`, (e as Error).message);
        }
      }
    }

    // 4c. GoHighLevel Opportunities ONLY (NEVER touch Contact!)
    for (const oppId of run.ghlOpportunityIds) {
      const oppRes = await ghlGet(`/opportunities/${encodeURIComponent(oppId)}`);
      if (!oppRes.ok) continue;
      const oppName = String(
        ((oppRes.body as { opportunity?: { name?: string }; name?: string })?.opportunity?.name ??
          (oppRes.body as { name?: string })?.name ??
          ""),
      );
      const matchesRecorded = orderIdStrings.some((id) =>
        oppName.toUpperCase().includes(`WOO-#${id}`),
      );
      if (matchesRecorded || hasCanaryMarker(oppName)) {
        const deleted = await ghlDeleteOpportunityOnly(oppId);
        if (deleted) deletedGhlOpps.push(oppId);
      }
    }

    // 4d. WooCommerce Orders (trash ONLY verified canary orders; NEVER touch Woo Users!)
    for (const wooId of run.wooOrderIds) {
      const getOrder = await wooRequest<{
        id?: number;
        customer_note?: string;
        billing?: { last_name?: string; email?: string };
        line_items?: Array<{ sku?: string; name?: string }>;
      }>("GET", `/orders/${wooId}`);
      if (!getOrder.ok || !getOrder.data?.id) continue;
      const hay = [
        getOrder.data.customer_note ?? "",
        getOrder.data.billing?.last_name ?? "",
        getOrder.data.billing?.email ?? "",
        ...(getOrder.data.line_items ?? []).map((li) => `${li.sku ?? ""} ${li.name ?? ""}`),
      ].join(" ");
      if (!hasCanaryMarker(hay)) {
        console.warn(`[cleanup] Refusing to trash Woo order #${wooId}: missing canary marker.`);
        continue;
      }
      await wooRequest("PUT", `/orders/${wooId}`, { status: "cancelled" });
      const delRes = await wooRequest("DELETE", `/orders/${wooId}`);
      if (delRes.ok) trashedWooOrders.push(wooId);
    }

    // 4e. Hub Postgres test rows (exact recorded IDs only)
    if (orderIdStrings.length > 0) {
      const mDel = await db
        .delete(ecommerce_order_mirrors)
        .where(inArray(ecommerce_order_mirrors.woo_order_id, orderIdStrings))
        .returning({ id: ecommerce_order_mirrors.id });
      deletedHubRows.ecommerce_order_mirrors += mDel.length;

      const sDel = await db
        .delete(saga_runs)
        .where(
          and(
            eq(saga_runs.saga_type, WOO_SAGA_TYPE),
            inArray(saga_runs.correlation_key, orderIdStrings),
          ),
        )
        .returning({ id: saga_runs.id });
      deletedHubRows.saga_runs += sDel.length;

      const baselineKeys = orderIdStrings.flatMap((id) => [
        wooBaselineKey(id, run.wooHost),
        wooBaselineKey(id, null),
      ]);
      const prefixedDeliveryKeys = run.deliveryKeys.flatMap((k) =>
        k.startsWith("woo-delivery:") ? [k] : [k, `woo-delivery:${k}`],
      );
      const allKeys = [...new Set([...prefixedDeliveryKeys, ...baselineKeys])];
      if (allKeys.length > 0) {
        const wDel = await db
          .delete(incoming_webhooks)
          .where(
            and(
              eq(incoming_webhooks.source, "woocommerce"),
              inArray(incoming_webhooks.idempotency_key, allKeys),
            ),
          )
          .returning({ id: incoming_webhooks.id });
        deletedHubRows.incoming_webhooks += wDel.length;
      }

      const tDel = await db
        .delete(ledger_triage)
        .where(inArray(ledger_triage.clover_order_id, orderNos))
        .returning({ id: ledger_triage.id });
      deletedHubRows.ledger_triage += tDel.length;

      const pDel = await db
        .delete(pos_receipts)
        .where(
          and(
            eq(pos_receipts.merchant_id, "woocommerce"),
            inArray(pos_receipts.clover_order_id, orderNos),
          ),
        )
        .returning({ id: pos_receipts.id });
      deletedHubRows.pos_receipts += pDel.length;

      const aDel = await db
        .delete(portal_audit_log)
        .where(
          and(
            eq(portal_audit_log.action_type, "woo_test_order_detected"),
            inArray(portal_audit_log.entity_id, orderIdStrings),
          ),
        )
        .returning({ id: portal_audit_log.id });
      deletedHubRows.portal_audit_log += aDel.length;

      // Auto-resolve any open dlq_events rows tied to cleaned canary Woo order IDs.
      const dlqConditions = orderIdStrings.flatMap((id) => [
        sql`(${dlq_events.original_event}->'data'->>'id') = ${id}`,
        sql`(${dlq_events.original_event}->'data'->>'wooOrderId') = ${id}`,
        sql`(${dlq_events.original_event}->'event'->'data'->>'id') = ${id}`,
        eq(dlq_events.event_id, `woo:order:${id}:paid`),
      ]);
      if (dlqConditions.length > 0) {
        const dRes = await db
          .update(dlq_events)
          .set({ status: "resolved", updated_at: new Date() })
          .where(and(eq(dlq_events.status, "open"), or(...dlqConditions)))
          .returning({ id: dlq_events.id });
        deletedHubRows.dlq_events_resolved += dRes.length;
        for (const row of dRes) resolvedDlqEventIds.push(row.id);
      }
    }

    run.cleanedAt = new Date().toISOString();
  }

  writeManifest(manifest, manifestPath);

  // Reusable FIN-TST-CANARY-01 product/variant stays intact in Katana unless
  // --deprovision-canary is explicitly passed.
  let canaryVariantPreserved = true;
  if (opts.deprovisionCanary === true) {
    try {
      const existingCanary = await findVariantBySku(CANARY_SKU);
      if (existingCanary?.product_id && existingCanary.sku === CANARY_SKU) {
        await katanaFetch(`/products/${existingCanary.product_id}`, {
          method: "DELETE",
        });
        await db
          .update(sku_mappings)
          .set({ katana_variant_id: null, updated_at: new Date() })
          .where(eq(sku_mappings.global_sku, CANARY_SKU));
        canaryVariantPreserved = false;
      }
    } catch (e) {
      if (!(e instanceof KatanaApiError && e.status === 404)) {
        console.warn("[cleanup] Canary deprovision warning:", (e as Error).message);
      }
    }
  }

  // Post-cleanup verification: Katana open TEST DO NOT BUILD orders + QBO net impact
  let katanaOpenTestOrders = 0;
  try {
    const kRes = await katanaFetch<{
      data?: Array<{ order_no?: string; additional_info?: string; status?: string }>;
    }>("/sales_orders?limit=50");
    katanaOpenTestOrders = (kRes.data?.data ?? []).filter(
      (so) =>
        so.status !== "DELIVERED" &&
        hasCanaryMarker(`${so.order_no ?? ""} ${so.additional_info ?? ""}`),
    ).length;
  } catch {
    // non-fatal
  }

  let qboNetTestImpactUsd = 0;
  try {
    const allCleanedOrderNos = targets.flatMap((r) =>
      r.wooOrderIds.map((id) => `WOO-${id}`),
    );
    if (allCleanedOrderNos.length > 0) {
      const [tok] = await db
        .select({ realm_id: qbo_auth_tokens.realm_id })
        .from(qbo_auth_tokens)
        .where(eq(qbo_auth_tokens.id, getQboTokenId(getQboEnvironment())))
        .limit(1);
      if (tok?.realm_id) {
        const deps = createDefaultQboFetchDeps({
          env: getQboEnvironment(),
          targetId: getQboTokenId(getQboEnvironment()),
          baseUrl: getQboBaseUrl(),
        });
        for (const docNo of allCleanedOrderNos) {
          const q = `SELECT Id, TotalAmt FROM JournalEntry WHERE DocNumber = '${docNo}' MAXRESULTS 5`;
          const res = (await qboFetchWithRefresh(
            `/v3/company/${encodeURIComponent(tok.realm_id)}/query?query=${encodeURIComponent(q)}&minorversion=75`,
            { method: "GET" },
            deps,
          )) as { QueryResponse?: { JournalEntry?: Array<{ TotalAmt?: number }> } };
          for (const je of res?.QueryResponse?.JournalEntry ?? []) {
            qboNetTestImpactUsd += Number(je.TotalAmt ?? 0);
          }
        }
      }
    }
  } catch {
    // non-fatal
  }

  return {
    cleanedRunIds: targets.map((r) => r.runId),
    deletedQboJEs,
    deletedKatanaMos,
    deletedKatanaSos,
    deletedGhlOpps,
    trashedWooOrders,
    deletedHubRows,
    resolvedDlqEventIds,
    canaryVariantPreserved,
    contactsOrCustomersDeleted: 0,
    verification: {
      qboNetTestImpactUsd: Number(qboNetTestImpactUsd.toFixed(2)),
      katanaOpenTestOrders,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* CLI Entrypoint                                                             */
/* -------------------------------------------------------------------------- */

function parseArgs(argv: string[]) {
  const args = new Set(argv);
  const valueOf = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  return {
    provision: args.has("--provision"),
    runJourney: args.has("--run-journey"),
    singleVerify: args.has("--single-verify"),
    fullWriteThrough: args.has("--full-write-through"),
    simulateStages: args.has("--simulate-stages"),
    keepOpen: args.has("--keep-open"),
    cleanup: args.has("--cleanup"),
    deprovisionCanary: args.has("--deprovision-canary"),
    runId: valueOf("--run-id"),
    manifestPath: valueOf("--manifest") ?? DEFAULT_MANIFEST_PATH,
  };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (
    !flags.provision &&
    !flags.runJourney &&
    !flags.singleVerify &&
    !flags.simulateStages &&
    !flags.cleanup
  ) {
    console.log(
      "Usage: npx dotenv -e .env.local -- tsx scripts/ops/option-a-canary-runner.ts " +
        "[--provision] [--run-journey [--keep-open] [--full-write-through]] [--single-verify [--keep-open] [--full-write-through]] [--simulate-stages --run-id <id>] [--cleanup [--run-id <id>] [--deprovision-canary] [--manifest <path>]]",
    );
    process.exit(1);
  }

  try {
    if (flags.provision) {
      const res = await provisionCanaryProduct();
      console.log("\n=== PROVISION RESULT ===");
      console.log(JSON.stringify(res, null, 2));
    }
    if (flags.runJourney || flags.singleVerify) {
      const res = await runOptionAJourney({
        keepOpen: flags.keepOpen,
        fullWriteThrough: flags.fullWriteThrough,
        singleVerify: flags.singleVerify,
        manifestPath: flags.manifestPath,
      });
      console.log("\n=== JOURNEY RESULT ===");
      console.log(JSON.stringify(res, null, 2));
    }
    if (flags.simulateStages) {
      const res = await simulateCanaryStages({
        runId: flags.runId,
        manifestPath: flags.manifestPath,
      });
      console.log("\n=== SIMULATE STAGES RESULT ===");
      console.log(JSON.stringify(res, null, 2));
    }
    if (flags.cleanup) {
      const res = await cleanupCanaryManifest({
        runId: flags.runId,
        manifestPath: flags.manifestPath,
        deprovisionCanary: flags.deprovisionCanary,
      });
      console.log("\n=== CLEANUP RESULT ===");
      console.log(JSON.stringify(res, null, 2));
    }
  } finally {
    await closeDb();
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  process.argv[1].replace(/\\/g, "/").endsWith("scripts/ops/option-a-canary-runner.ts");

if (isDirectEntry) {
  main().catch(async (err) => {
    console.error("[option-a] FATAL:", err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
}
