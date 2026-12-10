/**
 * PR #13.1 Day-1 attribution stamps (PURE: no I/O, no env, no clock; zero-DDL).
 *
 *   1. `extractWooOrderAttribution` — every `_wc_order_attribution_*` order meta key plus the
 *      `coupon_lines[].code`s, preserved onto `ecommerce_order_mirrors.crm_context` (JSONB) and the
 *      GHL E-Commerce Opportunity custom fields / contact note.
 *   2. `planOmnichannelShowroomAssist` — READ-ONLY 90-day tagger: when the buyer had a showroom
 *      (non-E-Commerce pipeline) Opportunity active within 90 days before the web order, the
 *      E-Commerce side is tagged `omnichannel_showroom_assisted` + `assisted_by_rep:<id>`.
 *      Showroom Opportunities are only ever read — never updated, moved, re-assigned or tagged.
 */
import { wooAttributionFromMeta, wooCouponCodes } from "@/server/ledger/cc-lineage";

export const WOO_ORDER_ATTRIBUTION_META_PREFIX = "_wc_order_attribution_" as const;
export const OMNICHANNEL_SHOWROOM_ASSISTED_TAG = "omnichannel_showroom_assisted" as const;
export const ASSISTED_BY_REP_TAG_PREFIX = "assisted_by_rep:" as const;
export const OMNICHANNEL_ASSIST_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION_VALUE_MAX = 500;

export type WooOrderAttribution = {
  /** `source_type:utm_source` (same summary as the CC-LINEAGE `attr=`), or null. */
  summary: string | null;
  /** Every `_wc_order_attribution_*` key with the prefix stripped (e.g. `utm_campaign`). */
  fields: Record<string, string>;
  /** Woo `coupon_lines[].code`, in order. */
  coupons: string[];
};

export function extractWooOrderAttribution(order: { meta_data?: unknown; coupon_lines?: unknown }): WooOrderAttribution {
  const fields: Record<string, string> = {};
  const meta = Array.isArray(order.meta_data) ? order.meta_data : [];
  for (const row of meta) {
    if (!row || typeof row !== "object") continue;
    const { key, value } = row as { key?: unknown; value?: unknown };
    if (typeof key !== "string" || !key.startsWith(WOO_ORDER_ATTRIBUTION_META_PREFIX)) continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const text = String(value).trim();
    if (!text) continue;
    fields[key.slice(WOO_ORDER_ATTRIBUTION_META_PREFIX.length)] = text.slice(0, ATTRIBUTION_VALUE_MAX);
  }
  return {
    summary: wooAttributionFromMeta(meta),
    fields,
    coupons: wooCouponCodes(order.coupon_lines),
  };
}

export function hasWooOrderAttribution(attribution: WooOrderAttribution): boolean {
  return attribution.coupons.length > 0 || Object.keys(attribution.fields).length > 0;
}

export type ShowroomOpportunitySnapshot = {
  id: string;
  pipelineId: string | null;
  assignedTo: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type OmnichannelShowroomAssist =
  | {
      assisted: false;
      reason: "no_showroom_opportunity" | "outside_window" | "order_time_unknown";
      tags: [];
    }
  | {
      assisted: true;
      showroomOpportunityId: string;
      repId: string | null;
      lastTouchAt: string;
      daysBeforeOrder: number;
      tags: string[];
    };

function parseMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** Order instant: `date_paid_gmt` / `date_created_gmt` (UTC, no suffix), else the site-local fields. */
export function wooOrderAtMs(order: Record<string, unknown>): number | null {
  for (const key of ["date_paid_gmt", "date_created_gmt"]) {
    const raw = order[key];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const text = raw.trim();
    const ms = parseMs(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);
    if (ms !== null) return ms;
  }
  for (const key of ["date_paid", "date_created"]) {
    const raw = order[key];
    const ms = typeof raw === "string" ? parseMs(raw.trim()) : null;
    if (ms !== null) return ms;
  }
  return null;
}

export function assistedByRepTag(repId: string): string {
  return `${ASSISTED_BY_REP_TAG_PREFIX}${repId.trim().replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/**
 * A showroom Opportunity (any status; any pipeline except the E-Commerce one) qualifies when it
 * was created on or before the order and last touched within `windowDays` before it. The most
 * recently touched qualifying Opportunity names the assisting rep (its `assignedTo`).
 */
export function planOmnichannelShowroomAssist(input: {
  opportunities: readonly ShowroomOpportunitySnapshot[];
  ecomPipelineId: string;
  orderAtMs: number | null;
  windowDays?: number;
}): OmnichannelShowroomAssist {
  const ecom = input.ecomPipelineId.trim();
  const showroom = input.opportunities.filter((o) => o.id && (!ecom || o.pipelineId !== ecom));
  if (showroom.length === 0) return { assisted: false, reason: "no_showroom_opportunity", tags: [] };
  if (input.orderAtMs === null || !Number.isFinite(input.orderAtMs)) {
    return { assisted: false, reason: "order_time_unknown", tags: [] };
  }
  const orderAt = input.orderAtMs;
  const windowStart = orderAt - (input.windowDays ?? OMNICHANNEL_ASSIST_WINDOW_DAYS) * DAY_MS;
  let best: { opp: ShowroomOpportunitySnapshot; touch: number } | null = null;
  for (const opp of showroom) {
    const created = parseMs(opp.createdAt);
    const updated = parseMs(opp.updatedAt);
    if (created !== null && created > orderAt) continue;
    const touch = Math.max(created ?? Number.NEGATIVE_INFINITY, updated ?? Number.NEGATIVE_INFINITY);
    if (!Number.isFinite(touch) || touch < windowStart) continue;
    const effective = Math.min(touch, orderAt);
    if (!best || effective > best.touch || (effective === best.touch && !best.opp.assignedTo && opp.assignedTo)) {
      best = { opp, touch: effective };
    }
  }
  if (!best) return { assisted: false, reason: "outside_window", tags: [] };
  const repId = best.opp.assignedTo?.trim() || null;
  return {
    assisted: true,
    showroomOpportunityId: best.opp.id,
    repId,
    lastTouchAt: new Date(best.touch).toISOString(),
    daysBeforeOrder: Math.floor((orderAt - best.touch) / DAY_MS),
    tags: [OMNICHANNEL_SHOWROOM_ASSISTED_TAG, ...(repId ? [assistedByRepTag(repId)] : [])],
  };
}

/** Plain-text GHL contact note for the E-Commerce order (never posted on a showroom Opportunity). */
export function buildEcomAttributionNote(input: {
  wooOrderId: string | number;
  attribution: WooOrderAttribution;
  assist: OmnichannelShowroomAssist;
}): string | null {
  const { attribution, assist } = input;
  if (!hasWooOrderAttribution(attribution) && !assist.assisted) return null;
  const parts: string[] = [];
  if (attribution.summary) parts.push(`Source: ${attribution.summary}`);
  const campaign = attribution.fields.utm_campaign;
  if (campaign) parts.push(`Campaign: ${campaign}`);
  if (attribution.coupons.length > 0) parts.push(`Coupons: ${attribution.coupons.join(", ")}`);
  if (assist.assisted) {
    parts.push(
      `${OMNICHANNEL_SHOWROOM_ASSISTED_TAG}${assist.repId ? ` by ${assistedByRepTag(assist.repId)}` : ""} ` +
        `(showroom opportunity ${assist.showroomOpportunityId}, last touch ${assist.daysBeforeOrder}d before order; read-only)`,
    );
  }
  return `E-Commerce Attribution (WOO-#${input.wooOrderId}): ${parts.join(" | ")}`;
}
