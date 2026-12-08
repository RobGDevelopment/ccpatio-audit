/**
 * Hub-side typed client for Yardi's Advanced Product Fields REST API
 * (`/wp-json/wc-product-fields/v1`).
 *
 * Discovery (2026-12-08, GET-only against ccpatiodev2.primeview.com):
 *
 * Routes:
 * - GET  /wc-product-fields/v1
 * - GET|POST /wc-product-fields/v1/groups
 * - GET|PUT|PATCH|DELETE /wc-product-fields/v1/groups/{id}
 * - GET|PUT|PATCH|DELETE /wc-product-fields/v1/products/{product_id}/group
 * - GET|POST /wc-product-fields/v1/products/{product_id}/group/fields
 * - GET|PUT|PATCH|DELETE /wc-product-fields/v1/products/{product_id}/group/fields/{field_id}
 *
 * Per-product group payload (sample #30401 / #27650):
 * {
 *   product_id: number,
 *   layout: { labels_position, instructions_position, mark_required, ... },
 *   variables: [],
 *   fields: Array<{
 *     id, label, type ('image-swatch'|'radio'|'checkboxes'|'number'|...),
 *     required, choices?: Array<{ id, label, pricing?, image_id? }>,
 *     pricing?, conditions?, ...
 *   }>
 * }
 *
 * Hub SSOT push targets (when live writes are enabled post-call):
 * - Powder-Coated Frames → 6 Hub powders
 * - Premium Sunbrella® Fabrics (+ pillow twin) → 16 curated Sunbrella
 * - Premium Ultraleather® Fabrics (+ pillow twin) → 4 Ultraleather
 * - Dekton image-swatch → 6 stones
 * - FIN-TJM-* / 3P-* molded resin: never receive Fabric* / pillow add-on fields
 *
 * Default mode is dry-run. Live PUT/PATCH requires `dryRun: false` AND
 * `CCPATIO_APF_REST_LIVE=1` so mid-call walkthroughs cannot mutate staging.
 */

import {
  HUB_ECOMMERCE_SUNBRELLA_LABELS,
  HUB_ECOMMERCE_ULTRALEATHER_LABELS,
  normalizeFabricChoiceLabel,
} from "@/server/ecommerce/ecommerce-wapf-fabric-lock";
import {
  ecommerceFinishesByCategory,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isMoldedOrThirdPartyNonUpholsteredSku } from "@/server/ecommerce/non-upholstered-third-party";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";

export const WC_PRODUCT_FIELDS_NAMESPACE = "wc-product-fields/v1" as const;

export type WooApfChoice = {
  id?: string;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  pricing?: { type?: string; amount?: number };
  image_id?: number;
};

export type WooApfField = {
  id: string;
  label: string;
  description?: string | null;
  type: string;
  subtype?: string | null;
  required?: boolean;
  choices?: WooApfChoice[];
  pricing?: { type?: string; amount?: number };
  conditions?: unknown;
  css_class?: string | null;
  [key: string]: unknown;
};

export type WooApfProductGroup = {
  product_id: number;
  layout?: Record<string, unknown>;
  variables?: unknown[];
  fields: WooApfField[];
};

export type WooApfHubSsotSnapshot = {
  powders: readonly string[];
  sunbrella: readonly string[];
  ultraleather: readonly string[];
  dektons: readonly string[];
};

export type WooApfFieldPatchPlan = {
  fieldId: string;
  label: string;
  slot:
    | "powder"
    | "sunbrella"
    | "ultraleather"
    | "dekton"
    | "sunbrella_pillow"
    | "ultraleather_pillow";
  beforeLabels: string[];
  afterLabels: string[];
  changed: boolean;
};

export type WooApfSyncPlan = {
  productId: number;
  globalSku: string | null;
  skippedReason: string | null;
  patches: WooApfFieldPatchPlan[];
};

export type WooApfSyncResult = {
  ok: true;
  dryRun: boolean;
  plan: WooApfSyncPlan;
  applied: boolean;
} | {
  ok: false;
  error: string;
  dryRun: boolean;
};

const POWDER_LABELS: readonly string[] = ecommerceFinishesByCategory("powder").map(
  (f) => f.displayName,
);
const DEKTON_LABELS: readonly string[] = ecommerceFinishesByCategory("dekton").map(
  (f) => f.displayName,
);

export function hubApfSsotSnapshot(): WooApfHubSsotSnapshot {
  return {
    powders: POWDER_LABELS,
    sunbrella: HUB_ECOMMERCE_SUNBRELLA_LABELS,
    ultraleather: HUB_ECOMMERCE_ULTRALEATHER_LABELS,
    dektons: DEKTON_LABELS,
  };
}

function fieldLabelNorm(label: string): string {
  return String(label ?? "")
    .replace(/&amp;/gi, "&")
    .replace(/®/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyApfFieldSlot(
  field: Pick<WooApfField, "label" | "type">,
): WooApfFieldPatchPlan["slot"] | null {
  const l = fieldLabelNorm(field.label);
  if (/powder|frame/.test(l) && /coat|frame|powder/.test(l)) return "powder";
  if (/dekton/.test(l) && !/quantity|sidearm|add-?on/.test(l)) return "dekton";
  if (/ultraleather/.test(l) && /pillow|accent/.test(l)) return "ultraleather_pillow";
  if (/sunbrella/.test(l) && /pillow|accent/.test(l)) return "sunbrella_pillow";
  if (/ultraleather/.test(l) && /fabric/.test(l)) return "ultraleather";
  if (/sunbrella/.test(l) && /fabric/.test(l)) return "sunbrella";
  return null;
}

function labelsForSlot(slot: WooApfFieldPatchPlan["slot"]): readonly string[] {
  switch (slot) {
    case "powder":
      return POWDER_LABELS;
    case "dekton":
      return DEKTON_LABELS;
    case "sunbrella":
    case "sunbrella_pillow":
      return HUB_ECOMMERCE_SUNBRELLA_LABELS;
    case "ultraleather":
    case "ultraleather_pillow":
      return HUB_ECOMMERCE_ULTRALEATHER_LABELS;
  }
}

function choiceLabels(field: WooApfField): string[] {
  return (field.choices ?? [])
    .map((c) => String(c.label ?? "").trim())
    .filter(Boolean);
}

function remapChoicesToHubLabels(
  field: WooApfField,
  hubLabels: readonly string[],
): { choices: WooApfChoice[]; changed: boolean; before: string[]; after: string[] } {
  const before = choiceLabels(field);
  const byNorm = new Map<string, WooApfChoice>();
  for (const choice of field.choices ?? []) {
    byNorm.set(normalizeFabricChoiceLabel(String(choice.label ?? "")), choice);
  }
  const afterChoices: WooApfChoice[] = hubLabels.map((label, idx) => {
    const existing = byNorm.get(normalizeFabricChoiceLabel(label));
    if (existing) {
      return { ...existing, label, selected: false, disabled: false };
    }
    const fallback = (field.choices ?? [])[idx];
    return {
      id: fallback?.id ?? `hub-${idx}`,
      label,
      selected: false,
      disabled: false,
      pricing: fallback?.pricing ?? { type: "none", amount: 0 },
      ...(typeof fallback?.image_id === "number" ? { image_id: fallback.image_id } : {}),
    };
  });
  const after = afterChoices.map((c) => c.label);
  const changed =
    before.length !== after.length ||
    before.some((label, i) => normalizeFabricChoiceLabel(label) !== normalizeFabricChoiceLabel(after[i] ?? ""));
  return { choices: afterChoices, changed, before, after };
}

/**
 * Build a Hub SSOT patch plan for one product's APF group.
 * FIN-TJM-* / 3P-* molded resin SKUs are skipped (Finish/Hardware Only).
 */
export function planHubApfSsotPush(input: {
  productId: number;
  group: WooApfProductGroup;
  globalSku?: string | null;
}): WooApfSyncPlan {
  const sku = String(input.globalSku ?? "").trim().toUpperCase() || null;
  if (sku && isMoldedOrThirdPartyNonUpholsteredSku(sku)) {
    return {
      productId: input.productId,
      globalSku: sku,
      skippedReason:
        "FIN-TJM-* / 3P-* molded resin stays Finish/Hardware Only — never push Fabric* or pillow APF fields.",
      patches: [],
    };
  }

  const patches: WooApfFieldPatchPlan[] = [];
  for (const field of input.group.fields ?? []) {
    const slot = classifyApfFieldSlot(field);
    if (!slot) continue;
    // Powder / Dekton always; fabric/pillow slots skipped for molded resin (already returned).
    const hubLabels = labelsForSlot(slot);
    const remapped = remapChoicesToHubLabels(field, hubLabels);
    patches.push({
      fieldId: field.id,
      label: field.label,
      slot,
      beforeLabels: remapped.before,
      afterLabels: remapped.after,
      changed: remapped.changed,
    });
  }

  return {
    productId: input.productId,
    globalSku: sku,
    skippedReason: null,
    patches,
  };
}

function apfLiveWritesEnabled(): boolean {
  return String(process.env.CCPATIO_APF_REST_LIVE ?? "").trim() === "1";
}

async function wooApfFetch<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; data: T }> {
  const conn = resolveWooConnection();
  if (!conn.configured) {
    throw new Error(conn.reason || "WooCommerce connection is not configured.");
  }
  const url = `${conn.baseUrl.replace(/\/$/, "")}/wp-json/${WC_PRODUCT_FIELDS_NAMESPACE}${path}`;
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: conn.authHeader,
      Accept: "application/json",
      ...(init?.body != null ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as T;
  return { status: res.status, data };
}

/** Read-only: fetch the APF group attached to a Woo product. */
export async function getWooApfProductGroup(
  productId: number,
): Promise<WooApfProductGroup> {
  const id = Math.floor(Number(productId));
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("productId must be a positive integer");
  }
  const { status, data } = await wooApfFetch<WooApfProductGroup>(
    `/products/${id}/group`,
  );
  if (status >= 400 || !data || !Array.isArray(data.fields)) {
    throw new Error(`APF GET /products/${id}/group failed (${status})`);
  }
  return data;
}

/**
 * Plan (and optionally apply) Hub SSOT Frame / Fabric / Dekton / Add-On choices
 * onto a product's APF group. Defaults to dry-run; live writes require
 * `dryRun: false` and `CCPATIO_APF_REST_LIVE=1`.
 */
export async function syncHubApfSsotToProduct(input: {
  productId: number;
  globalSku?: string | null;
  /** Default true — never mutates staging unless explicitly disabled + env-gated. */
  dryRun?: boolean;
}): Promise<WooApfSyncResult> {
  const dryRun = input.dryRun !== false;
  try {
    const group = await getWooApfProductGroup(input.productId);
    const plan = planHubApfSsotPush({
      productId: input.productId,
      group,
      globalSku: input.globalSku,
    });

    if (plan.skippedReason || plan.patches.every((p) => !p.changed)) {
      return { ok: true, dryRun, plan, applied: false };
    }

    if (dryRun || !apfLiveWritesEnabled()) {
      return { ok: true, dryRun: true, plan, applied: false };
    }

    const nextFields = (group.fields ?? []).map((field) => {
      const patch = plan.patches.find((p) => p.fieldId === field.id && p.changed);
      if (!patch) return field;
      const remapped = remapChoicesToHubLabels(field, labelsForSlot(patch.slot));
      return { ...field, choices: remapped.choices };
    });

    const { status } = await wooApfFetch(`/products/${input.productId}/group`, {
      method: "PUT",
      body: {
        layout: group.layout ?? {},
        variables: group.variables ?? [],
        fields: nextFields,
      },
    });
    if (status >= 400) {
      return {
        ok: false,
        dryRun: false,
        error: `APF PUT /products/${input.productId}/group failed (${status})`,
      };
    }
    return { ok: true, dryRun: false, plan, applied: true };
  } catch (error: unknown) {
    return {
      ok: false,
      dryRun,
      error: error instanceof Error ? error.message : "APF sync failed",
    };
  }
}
