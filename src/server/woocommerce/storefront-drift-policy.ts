/**
 * Wave 4 — hourly storefront / agency drift canary policy. PURE: no I/O; env is passed in.
 *
 * Three GET-only probes (see `src/inngest/storefront-drift-canary.ts` for the I/O):
 *   1. Hub order webhooks: every accepted topic has an ACTIVE Woo webhook delivering to
 *      `/api/webhooks/woocommerce` (the pull reconciler covers gaps, but a dead webhook is P0).
 *   2. Category #626 (`/online-product/`) commerce readiness: published products never drop below
 *      the baseline, every product is `ecommerce` mode, every purchasable product / variation is
 *      priced at or above the $25 floor (blank or < $25 is P0, PR #13.1), and
 *      no Weather-Proof Cover (ADD-PRO-COV) renders on a PDP unless explicitly allowlisted (Mia
 *      policy: covers stay disabled until she approves Gray/Tan + QBO prices).
 *   3. WAPF choice alias coverage: every WAPF choice is fed through the SAME `extractWooLineSpecs`
 *      parser the paid-order saga uses; a choice that raises an issue, or whose finish SKU does not
 *      resolve to an active hub SKU, would quarantine a paid order.
 */
import {
  classifyFinishKey,
  FINISH_RULES,
  isUnmappedWapfMaterialKey,
  normalizeFinishKey,
  type FinishSlot,
} from "./finish-keys";
import { WOO_ACCEPTED_TOPICS } from "./ingress";
import type { WooOrderWebhook } from "./ingress.schema";
import { extractWooLineSpecs } from "./line-specs";
import { isPriceFloorExemptSku, moneyToCents, PRICE_FLOOR_ABSOLUTE_MIN_CENTS } from "./price-floor-hold";
import { isHubOrderWebhook } from "./pull-reconciler-policy";

export const STOREFRONT_ONLINE_CATEGORY_ID = 626;
/** Published `/online-product/` products (parents + simple) on www.ccpatio.com at Wave 4 sign-off. */
export const STOREFRONT_626_EXPECTED_LISTINGS_DEFAULT = 54;
export const STOREFRONT_DRIFT_MAX_PRODUCT_PAGES = 5;
/** P1-only findings alert once a day at 08:00 America/Phoenix (UTC-7, no DST). */
export const STOREFRONT_DRIFT_DIGEST_UTC_HOUR = 15;
export const STOREFRONT_COVER_ADDON_SKU = "ADD-PRO-COV";
const MAX_ALERT_LINES = 25;

export type StorefrontDriftMode = "log" | "live";
export type DriftSeverity = "P0" | "P1";
export type DriftCode =
  | "woo_rest_unreachable"
  | "webhook_topic_missing"
  | "webhook_inactive"
  | "cover_on_pdp"
  | "listing_count_drop"
  | "not_ecommerce_mode"
  | "below_price_floor"
  | "wapf_choice_unresolved"
  | "wapf_field_unmapped";

export const DRIFT_SEVERITY: Readonly<Record<DriftCode, DriftSeverity>> = {
  woo_rest_unreachable: "P0",
  webhook_topic_missing: "P0",
  webhook_inactive: "P0",
  cover_on_pdp: "P0",
  // A purchasable < $25 / blank price lets a customer pay for a mis-keyed listing (PR #13.1).
  below_price_floor: "P0",
  listing_count_drop: "P1",
  not_ecommerce_mode: "P1",
  wapf_choice_unresolved: "P1",
  wapf_field_unmapped: "P1",
};

export type DriftFinding = { code: DriftCode; severity: DriftSeverity; subject: string; detail: string };

export function driftFinding(code: DriftCode, subject: string, detail: string): DriftFinding {
  return { code, severity: DRIFT_SEVERITY[code], subject, detail };
}

export type StorefrontDriftConfig = {
  mode: StorefrontDriftMode;
  expectedListings: number;
  coverAllowlist: string[];
  requiredTopics: string[];
};

function parseList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\s,;]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

export function readStorefrontDriftConfig(
  env: Record<string, string | undefined> = process.env,
): StorefrontDriftConfig {
  const expectedRaw = Number((env.WOO_626_EXPECTED_LISTINGS ?? "").trim());
  return {
    mode: (env.STOREFRONT_DRIFT_CANARY_MODE ?? "").trim().toLowerCase() === "live" ? "live" : "log",
    expectedListings:
      Number.isInteger(expectedRaw) && expectedRaw > 0 ? expectedRaw : STOREFRONT_626_EXPECTED_LISTINGS_DEFAULT,
    coverAllowlist: parseList(env.STOREFRONT_COVER_ALLOWED_SKUS),
    requiredTopics: [...WOO_ACCEPTED_TOPICS].sort(),
  };
}

// ---------------------------------------------------------------------------
// 1. Webhook health
// ---------------------------------------------------------------------------

export type WebhookLike = { id: number; status: string; topic: string; delivery_url: string };

/** A topic is healthy when at least one hub webhook for it is `active` (stale duplicates are fine). */
export function evaluateWebhookHealth(webhooks: readonly WebhookLike[], requiredTopics: readonly string[]): DriftFinding[] {
  const hub = webhooks.filter((w) => isHubOrderWebhook(w));
  const findings: DriftFinding[] = [];
  for (const topic of requiredTopics) {
    const forTopic = hub.filter((w) => w.topic === topic);
    if (forTopic.length === 0) {
      findings.push(
        driftFinding("webhook_topic_missing", topic, `No WooCommerce webhook delivers ${topic} to /api/webhooks/woocommerce.`),
      );
      continue;
    }
    if (forTopic.some((w) => w.status === "active")) continue;
    findings.push(
      driftFinding(
        "webhook_inactive",
        topic,
        `No active hub webhook for ${topic}: ${forTopic.map((w) => `#${w.id}=${w.status || "(blank)"}`).join(", ")}.`,
      ),
    );
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 2. #626 commerce readiness
// ---------------------------------------------------------------------------

export type WooRecord = Record<string, unknown>;

export function wooMetaValue(record: WooRecord, key: string): unknown {
  const meta = Array.isArray(record.meta_data) ? record.meta_data : [];
  for (const entry of meta) {
    if (entry && typeof entry === "object" && (entry as { key?: unknown }).key === key) {
      return (entry as { value?: unknown }).value;
    }
  }
  return undefined;
}

/** Mirrors `ccpatio_hub_read_product_addons`: invalid JSON renders no add-ons. */
export function parseAddonsJson(raw: unknown): WooRecord[] {
  let value = raw;
  if (typeof value === "string") {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value.filter((r): r is WooRecord => r !== null && typeof r === "object") : [];
}

function productSubject(record: WooRecord): string {
  const sku = typeof record.sku === "string" && record.sku.trim() ? record.sku.trim() : "(no sku)";
  return `#${String(record.id)} ${sku}`;
}

/** Blank, unparseable or < $25 (same floor + ADD-* / canary exemptions as the saga's price-floor hold). */
function isBelowPriceFloor(record: WooRecord, parentSku = ""): boolean {
  const sku = typeof record.sku === "string" ? record.sku : "";
  if (isPriceFloorExemptSku(sku) || isPriceFloorExemptSku(parentSku)) return false;
  const raw = typeof record.price === "string" || typeof record.price === "number" ? record.price : null;
  const cents = moneyToCents(raw);
  return cents === null || cents < PRICE_FLOOR_ABSOLUTE_MIN_CENTS;
}

const PRICE_FLOOR_LABEL = `$${(PRICE_FLOOR_ABSOLUTE_MIN_CENTS / 100).toFixed(2)}`;

export type CommerceReadiness = { rows: number; products: number; variations: number; findings: DriftFinding[] };

export function evaluateCommerceReadiness(input: {
  products: readonly WooRecord[];
  variationsByParent: Readonly<Record<string, readonly WooRecord[]>>;
  config: Pick<StorefrontDriftConfig, "expectedListings" | "coverAllowlist">;
}): CommerceReadiness {
  const allow = new Set(input.config.coverAllowlist);
  const findings: DriftFinding[] = [];
  let variations = 0;
  for (const product of input.products) {
    const subject = productSubject(product);
    const isVariable = product.type === "variable";
    const children = isVariable ? input.variationsByParent[String(product.id)] ?? [] : [];
    variations += children.length;

    const mode = String(wooMetaValue(product, "_ccpatio_commerce_mode") ?? "").trim();
    if (mode !== "ecommerce") {
      findings.push(driftFinding("not_ecommerce_mode", subject, `_ccpatio_commerce_mode=${mode || "(unset)"} in #626.`));
    } else if (!isVariable && isBelowPriceFloor(product)) {
      findings.push(
        driftFinding(
          "below_price_floor",
          subject,
          `Purchasable product price=${JSON.stringify(product.price ?? null)} is blank or below the ${PRICE_FLOOR_LABEL} floor.`,
        ),
      );
    } else if (isVariable) {
      const parentSku = typeof product.sku === "string" ? product.sku : "";
      const low = children.filter((v) => v.status !== "private" && isBelowPriceFloor(v, parentSku));
      if (low.length > 0) {
        findings.push(
          driftFinding(
            "below_price_floor",
            subject,
            `${low.length} purchasable variation(s) blank or below the ${PRICE_FLOOR_LABEL} floor: ${low
              .map((v) => `#${String(v.id)}=${JSON.stringify(v.price ?? null)}`)
              .join(", ")}.`,
          ),
        );
      }
    }

    const sku = typeof product.sku === "string" ? product.sku.trim().toUpperCase() : "";
    const cover = parseAddonsJson(wooMetaValue(product, "_ccpatio_addons_json")).find(
      (a) => String(a.addonSku ?? "").trim().toUpperCase() === STOREFRONT_COVER_ADDON_SKU,
    );
    if (cover && !allow.has(sku)) {
      findings.push(
        driftFinding(
          "cover_on_pdp",
          subject,
          `${STOREFRONT_COVER_ADDON_SKU} renders on the PDP at $${String(cover.unitPrice ?? cover.priceDelta ?? "?")} (not in STOREFRONT_COVER_ALLOWED_SKUS).`,
        ),
      );
    }
  }
  const rows = input.products.length + variations;
  if (input.products.length < input.config.expectedListings) {
    findings.push(
      driftFinding(
        "listing_count_drop",
        `category #${STOREFRONT_ONLINE_CATEGORY_ID}`,
        `${input.products.length} published products < expected ${input.config.expectedListings} (${rows} rows incl. ${variations} variations).`,
      ),
    );
  }
  return { rows, products: input.products.length, variations, findings };
}

// ---------------------------------------------------------------------------
// 3. WAPF choice alias coverage
// ---------------------------------------------------------------------------

export type WapfField = { label: string; choices: string[] };

function fieldsOf(group: unknown): unknown[] {
  if (!group || typeof group !== "object") return [];
  const direct = (group as { fields?: unknown }).fields;
  if (Array.isArray(direct)) return direct;
  const entries = Array.isArray(group) ? group : Object.values(group as Record<string, unknown>);
  return entries.flatMap((entry) => {
    const nested = entry && typeof entry === "object" ? (entry as { fields?: unknown }).fields : undefined;
    return Array.isArray(nested) ? nested : [];
  });
}

/** `_wapf_fieldgroup` → fields with choices (mirrors `ccpatio_hub_get_wapf_fieldgroup`). */
export function extractWapfFields(raw: unknown): WapfField[] {
  let group = raw;
  if (typeof group === "string") {
    try {
      group = JSON.parse(group) as unknown;
    } catch {
      return [];
    }
  }
  const out: WapfField[] = [];
  for (const field of fieldsOf(group)) {
    if (!field || typeof field !== "object") continue;
    const f = field as { label?: unknown; options?: { choices?: unknown } };
    const label = typeof f.label === "string" ? f.label.trim() : "";
    const choices = Array.isArray(f.options?.choices)
      ? f.options.choices
          .map((c) => (c && typeof c === "object" ? String((c as { label?: unknown }).label ?? "").trim() : ""))
          .filter(Boolean)
      : [];
    if (label && choices.length > 0) out.push({ label, choices });
  }
  return out;
}

const DEFERRED_SLOT_WORDS: ReadonlyArray<[RegExp, FinishSlot]> = [
  [/powder/, "powder_coat"],
  [/dekton|tabletop/, "dekton"],
  [/fabric|cushion|upholster|sunbrella|ultraleather/, "fabric"],
];

function deferredSlotFor(label: string): FinishSlot {
  const key = normalizeFinishKey(label);
  for (const [re, slot] of DEFERRED_SLOT_WORDS) if (re.test(key)) return slot;
  return "fabric";
}

/** One WAPF choice as a paid single-line order, through the saga's own line parser. */
export function simulateWapfChoice(input: { productId: number; sku: string; field: string; choice: string }): {
  issues: string[];
  finishes: Partial<Record<FinishSlot, string>>;
} {
  const order = {
    id: 0,
    status: "processing",
    meta_data: [],
    line_items: [
      {
        name: input.sku,
        product_id: input.productId,
        quantity: 1,
        sku: input.sku,
        meta_data: [{ key: input.field, value: input.choice, display_key: input.field, display_value: input.choice }],
      },
    ],
  } as unknown as WooOrderWebhook;
  const out = extractWooLineSpecs(order);
  return { issues: out.issues.map((i) => i.message), finishes: out.specs[0]?.finishes ?? {} };
}

export type WapfChoiceCandidate = { field: string; choice: string; slot: FinishSlot; sku: string; productIds: number[] };

export type WapfPlan = {
  products: number;
  fields: number;
  choices: number;
  candidates: WapfChoiceCandidate[];
  findings: DriftFinding[];
};

function groupedFinding(
  code: DriftCode,
  bucket: Map<string, { subject: string; detail: string; productIds: Set<number> }>,
): DriftFinding[] {
  return [...bucket.values()].map((b) =>
    driftFinding(code, b.subject, `${b.detail} Products: ${[...b.productIds].sort((a, z) => a - z).map((id) => `#${id}`).join(", ")}.`),
  );
}

export function planWapfChoiceChecks(products: readonly WooRecord[]): WapfPlan {
  const candidates = new Map<string, WapfChoiceCandidate>();
  const unresolved = new Map<string, { subject: string; detail: string; productIds: Set<number> }>();
  const unmapped = new Map<string, { subject: string; detail: string; productIds: Set<number> }>();
  let fieldCount = 0;
  let choiceCount = 0;

  for (const product of products) {
    const productId = Number(product.id);
    const sku = typeof product.sku === "string" && product.sku.trim() ? product.sku.trim() : `WOO-${productId}`;
    const fields = extractWapfFields(wooMetaValue(product, "_wapf_fieldgroup"));
    const filled = new Set<FinishSlot>();
    const unmappedHere: WapfField[] = [];
    for (const field of fields) {
      fieldCount += 1;
      const keyClass = classifyFinishKey(field.label);
      if (keyClass.kind === "slot") filled.add(keyClass.slot);
      if (keyClass.kind === "ignored" && isUnmappedWapfMaterialKey(field.label)) {
        unmappedHere.push(field);
        continue;
      }
      for (const choice of field.choices) {
        choiceCount += 1;
        const sim = simulateWapfChoice({ productId, sku, field: field.label, choice });
        const key = `${field.label}\u0000${choice}`;
        if (sim.issues.length > 0) {
          const b = unresolved.get(key) ?? {
            subject: `WAPF "${field.label}" = "${choice}"`,
            detail: sim.issues[0]!,
            productIds: new Set<number>(),
          };
          b.productIds.add(productId);
          unresolved.set(key, b);
          continue;
        }
        for (const [slot, finishSku] of Object.entries(sim.finishes) as Array<[FinishSlot, string]>) {
          const c = candidates.get(key) ?? { field: field.label, choice, slot, sku: finishSku, productIds: [] };
          if (!c.productIds.includes(productId)) c.productIds.push(productId);
          candidates.set(key, c);
        }
      }
    }
    for (const field of unmappedHere) {
      const slot = deferredSlotFor(field.label);
      if (filled.has(slot)) continue;
      const b = unmapped.get(field.label) ?? {
        subject: `WAPF field "${field.label}"`,
        detail: `Material selector maps to no hub finish slot and no ${slot} field covers it; paid orders quarantine.`,
        productIds: new Set<number>(),
      };
      b.productIds.add(productId);
      unmapped.set(field.label, b);
    }
  }
  return {
    products: products.length,
    fields: fieldCount,
    choices: choiceCount,
    candidates: [...candidates.values()],
    findings: [...groupedFinding("wapf_choice_unresolved", unresolved), ...groupedFinding("wapf_field_unmapped", unmapped)],
  };
}

export type HubFinishResolution = Readonly<Record<string, { canonical: string; active: boolean } | null>>;

/** Prefix check used only when no hub lookup is available. */
export function finishSkuHasSlotShape(sku: string, slot: FinishSlot): boolean {
  return sku.toUpperCase().startsWith(`${FINISH_RULES[slot].requiredPrefix}-`);
}

export function evaluateWapfCoverage(candidates: readonly WapfChoiceCandidate[], hub: HubFinishResolution | null): DriftFinding[] {
  const findings: DriftFinding[] = [];
  for (const c of candidates) {
    const products = `Products: ${[...c.productIds].sort((a, z) => a - z).map((id) => `#${id}`).join(", ")}.`;
    const subject = `WAPF "${c.field}" = "${c.choice}"`;
    if (hub) {
      const hit = hub[c.sku] ?? null;
      if (hit?.active) continue;
      findings.push(
        driftFinding(
          "wapf_choice_unresolved",
          subject,
          hit
            ? `${c.slot} ${c.sku} -> ${hit.canonical} is inactive in the hub. ${products}`
            : `${c.slot} ${c.sku} is not in the hub (sku_mappings / sku_aliases). ${products}`,
        ),
      );
    } else if (!finishSkuHasSlotShape(c.sku, c.slot)) {
      findings.push(
        driftFinding("wapf_choice_unresolved", subject, `${c.slot} resolves to "${c.sku}", not a ${FINISH_RULES[c.slot].requiredPrefix}-* SKU. ${products}`),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Alerting
// ---------------------------------------------------------------------------

export function countBySeverity(findings: readonly DriftFinding[]): Record<DriftSeverity, number> {
  return {
    P0: findings.filter((f) => f.severity === "P0").length,
    P1: findings.filter((f) => f.severity === "P1").length,
  };
}

/** `log` never alerts. `live`: P0 every run; P1-only once a day (digest hour). */
export function shouldAlertStorefrontDrift(input: {
  mode: StorefrontDriftMode;
  findings: readonly DriftFinding[];
  nowMs: number;
}): boolean {
  if (input.mode !== "live") return false;
  const counts = countBySeverity(input.findings);
  if (counts.P0 > 0) return true;
  return counts.P1 > 0 && new Date(input.nowMs).getUTCHours() === STOREFRONT_DRIFT_DIGEST_UTC_HOUR;
}

export function formatStorefrontDriftAlert(input: { host: string; findings: readonly DriftFinding[] }): string {
  const counts = countBySeverity(input.findings);
  const ordered = [...input.findings].sort((a, b) => a.severity.localeCompare(b.severity));
  const lines = ordered.slice(0, MAX_ALERT_LINES).map((f) => `${f.severity} ${f.code} ${f.subject}: ${f.detail}`);
  if (ordered.length > MAX_ALERT_LINES) lines.push(`... and ${ordered.length - MAX_ALERT_LINES} more.`);
  return [`Storefront drift canary (${input.host}): ${counts.P0} P0 / ${counts.P1} P1.`, ...lines].join("\n");
}
