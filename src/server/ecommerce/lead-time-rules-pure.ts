/**
 * Phase 7 (Workstream 2) — Build & Ship lead-time rules, pure part.
 *
 * No DB, no network, no `next/*` imports: safe for Server Actions, route handlers, the Woo push
 * path, the public feeds and `"use client"` components (Lead-Time Studio).
 *
 * Defaults are active immediately, even before migration 0101 is applied:
 *   - in-house CC Patio manufacturing (factory orders the Hub sends to production):
 *     30–40 business days, "Built to order in 6–8 weeks" — never 20 days.
 *   - third-party items not built by CC Patio: 20 business days, "Ships in 20 business days".
 *
 * Precedence: `global_sku` → `family_sku` → `vendor` (normalised brand, e.g. "Tenjam") →
 * `origin_default` (`third_party` | `in_house`).
 */
import { isThirdPartyBrandProduct } from "@/server/ecommerce/three-way-catalog-truth";
import {
  containsBannedBrandTerm,
  normalizePublicVendorBrandName,
  vendorRuleKey,
} from "@/server/seo/public-vendor-brand";

export const LEAD_TIME_SCOPE_TYPES = ["origin_default", "vendor", "family_sku", "global_sku"] as const;
export type LeadTimeScopeType = (typeof LEAD_TIME_SCOPE_TYPES)[number];

export const LEAD_TIME_ORIGIN_KINDS = ["in_house", "third_party"] as const;
export type LeadTimeOriginKind = (typeof LEAD_TIME_ORIGIN_KINDS)[number];

/** Matches the 0101 CHECK constraints. */
export const LEAD_TIME_MIN_BUSINESS_DAYS = 1;
export const LEAD_TIME_MAX_BUSINESS_DAYS = 180;
export const LEAD_TIME_LABEL_MAX_CHARS = 80;

export interface LeadTimeWindow {
  minBusinessDays: number;
  maxBusinessDays: number;
  customerLabel: string;
}

export const DEFAULT_LEAD_TIMES: Readonly<Record<LeadTimeOriginKind, LeadTimeWindow>> = {
  in_house: { minBusinessDays: 30, maxBusinessDays: 40, customerLabel: "Built to order in 6–8 weeks" },
  third_party: { minBusinessDays: 20, maxBusinessDays: 20, customerLabel: "Ships in 20 business days" },
};

export const LEAD_TIME_ORIGIN_LABELS: Readonly<Record<LeadTimeOriginKind, string>> = {
  in_house: "Built by CC Patio (in-house)",
  third_party: "Third-party brand",
};

export interface LeadTimeRule extends LeadTimeWindow {
  scopeType: LeadTimeScopeType;
  scopeKey: string;
  syncToWoo: boolean;
  updatedByEmail?: string | null;
  updatedAt?: string | null;
}

export interface ResolvedLeadTime extends LeadTimeWindow {
  originKind: LeadTimeOriginKind;
  /** Which rule won: a stored scope, or the built-in default for the origin. */
  source: LeadTimeScopeType | "default";
  syncToWoo: boolean;
}

export function isLeadTimeScopeType(raw: unknown): raw is LeadTimeScopeType {
  return typeof raw === "string" && (LEAD_TIME_SCOPE_TYPES as readonly string[]).includes(raw);
}

/**
 * Third-party vs in-house from the catalog's existing third-party linkage: a `third_party_sources`
 * row (vendor name), `sku_mappings.product_origin = third_party`, a known 3P SKU line (`3P-`,
 * `FIN-TJM-`, …) or a known resale brand in the name.
 */
export function resolveLeadTimeOriginKind(input: {
  globalSku?: string | null;
  vendorName?: string | null;
  productOrigin?: string | null;
  productName?: string | null;
  collectionLabel?: string | null;
}): LeadTimeOriginKind {
  const verdict = isThirdPartyBrandProduct({
    globalSku: input.globalSku,
    productOrigin: input.productOrigin,
    thirdPartyBrand: input.vendorName,
    hasThirdPartySource: Boolean(input.vendorName?.trim()),
    productName: input.productName,
    collectionLabel: input.collectionLabel,
  });
  return verdict.isThirdParty ? "third_party" : "in_house";
}

/** Canonical stored key for a scope (SKUs upper-case, vendors by public brand, origins fixed). */
export function normalizeLeadTimeScopeKey(scopeType: LeadTimeScopeType, raw: string | null | undefined): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (scopeType === "vendor") return vendorRuleKey(text);
  if (scopeType === "origin_default") {
    const key = text.toLowerCase().replace(/[\s-]+/g, "_");
    return key === "third_party" || key === "3p" || key === "3rd_party" ? "third_party" : key === "in_house" ? "in_house" : "";
  }
  // A family rule may be typed against the Woo `ANCHOR-PARENT` container; store the anchor SKU.
  if (scopeType === "family_sku") return text.toUpperCase().replace(/-PARENT$/, "");
  return text.toUpperCase();
}

export type LeadTimeRuleInput = {
  scopeType?: unknown;
  scopeKey?: unknown;
  minBusinessDays?: unknown;
  maxBusinessDays?: unknown;
  customerLabel?: unknown;
  syncToWoo?: unknown;
};

export type LeadTimeValidation =
  | { ok: true; rule: LeadTimeRule }
  | { ok: false; error: string };

function intOrNull(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  return Number.isInteger(n) ? n : null;
}

/** Plain-language customer label check (no internal staff-platform brand words, no markup). */
export function leadTimeLabelProblem(label: string): string | null {
  if (!label) return "Enter the customer message (for example: Built to order in 6–8 weeks).";
  if (label.length > LEAD_TIME_LABEL_MAX_CHARS) return `Keep the customer message under ${LEAD_TIME_LABEL_MAX_CHARS} characters.`;
  if (/[<>]/.test(label)) return "The customer message cannot contain < or >.";
  if (containsBannedBrandTerm(label)) return "The customer message uses an internal brand name. Use CC Patio wording only.";
  return null;
}

/** Validates staff input against the same bounds as the 0101 CHECK constraints. */
export function validateLeadTimeRuleInput(input: LeadTimeRuleInput): LeadTimeValidation {
  if (!isLeadTimeScopeType(input.scopeType)) return { ok: false, error: "Choose what this lead time applies to." };
  const scopeType = input.scopeType;
  const scopeKey = normalizeLeadTimeScopeKey(scopeType, typeof input.scopeKey === "string" ? input.scopeKey : "");
  if (!scopeKey) {
    return {
      ok: false,
      error: scopeType === "origin_default" ? "Choose In-House or Third-Party." : "Enter the brand or product SKU.",
    };
  }
  if ((scopeType === "global_sku" || scopeType === "family_sku") && !/^[A-Z0-9][A-Z0-9-]{1,79}$/.test(scopeKey)) {
    return { ok: false, error: "Enter a valid product SKU (letters, numbers and dashes)." };
  }
  const min = intOrNull(input.minBusinessDays);
  const max = intOrNull(input.maxBusinessDays);
  if (min == null || max == null) return { ok: false, error: "Enter whole business days." };
  if (min < LEAD_TIME_MIN_BUSINESS_DAYS || min > LEAD_TIME_MAX_BUSINESS_DAYS) {
    return { ok: false, error: `Shortest time must be between 1 and ${LEAD_TIME_MAX_BUSINESS_DAYS} business days.` };
  }
  if (max < min || max > LEAD_TIME_MAX_BUSINESS_DAYS) {
    return {
      ok: false,
      error: `Longest time must be at least the shortest time and at most ${LEAD_TIME_MAX_BUSINESS_DAYS} business days.`,
    };
  }
  const customerLabel = String(input.customerLabel ?? "").replace(/\s+/g, " ").trim();
  const labelProblem = leadTimeLabelProblem(customerLabel);
  if (labelProblem) return { ok: false, error: labelProblem };
  return {
    ok: true,
    rule: {
      scopeType,
      scopeKey,
      minBusinessDays: min,
      maxBusinessDays: max,
      customerLabel,
      syncToWoo: input.syncToWoo === false ? false : true,
    },
  };
}

export type LeadTimeRuleIndex = ReadonlyMap<string, LeadTimeRule>;

function ruleIndexKey(scopeType: LeadTimeScopeType, scopeKey: string): string {
  return `${scopeType}:${scopeKey}`;
}

export function indexLeadTimeRules(rules: readonly LeadTimeRule[]): LeadTimeRuleIndex {
  const out = new Map<string, LeadTimeRule>();
  for (const rule of rules) {
    const key = normalizeLeadTimeScopeKey(rule.scopeType, rule.scopeKey);
    if (key) out.set(ruleIndexKey(rule.scopeType, key), { ...rule, scopeKey: key });
  }
  return out;
}

/**
 * Stage 4 QC: the family SKU to resolve against when the caller knows the family members (for
 * example every SKU under one Woo parent in the public feeds) but not which one is the anchor.
 * Returns the first member (sorted, upper-case) that carries a `family_sku` rule, else null.
 */
export function familyRuleSkuAmong(
  memberSkus: readonly (string | null | undefined)[],
  rules: LeadTimeRuleIndex,
): string | null {
  const keys = [
    ...new Set(memberSkus.map((s) => normalizeLeadTimeScopeKey("family_sku", s ?? "")).filter(Boolean)),
  ].sort();
  return keys.find((k) => rules.has(ruleIndexKey("family_sku", k))) ?? null;
}

export type LeadTimeSubject = {
  globalSku: string;
  /** Family / parent SKU (anchor or `*-PARENT` container) when known. */
  familySku?: string | null;
  vendorName?: string | null;
  originKind: LeadTimeOriginKind;
};

/**
 * Precedence: global_sku → family_sku → vendor (normalised) → origin_default → built-in default.
 * A stored row with invalid numbers (should be impossible under the CHECKs) is skipped.
 */
export function resolveLeadTime(
  subject: LeadTimeSubject,
  rules: LeadTimeRuleIndex | readonly LeadTimeRule[] = [],
): ResolvedLeadTime {
  const index: LeadTimeRuleIndex = rules instanceof Map ? rules : indexLeadTimeRules(rules as readonly LeadTimeRule[]);
  const candidates: Array<[LeadTimeScopeType, string]> = [
    ["global_sku", normalizeLeadTimeScopeKey("global_sku", subject.globalSku)],
    ["family_sku", normalizeLeadTimeScopeKey("family_sku", subject.familySku ?? "")],
    ["vendor", normalizeLeadTimeScopeKey("vendor", subject.vendorName ?? "")],
    ["origin_default", subject.originKind],
  ];
  for (const [scopeType, key] of candidates) {
    if (!key) continue;
    const hit = index.get(ruleIndexKey(scopeType, key));
    if (
      hit &&
      Number.isInteger(hit.minBusinessDays) &&
      Number.isInteger(hit.maxBusinessDays) &&
      hit.minBusinessDays >= LEAD_TIME_MIN_BUSINESS_DAYS &&
      hit.maxBusinessDays >= hit.minBusinessDays &&
      hit.maxBusinessDays <= LEAD_TIME_MAX_BUSINESS_DAYS &&
      !leadTimeLabelProblem(hit.customerLabel)
    ) {
      return {
        minBusinessDays: hit.minBusinessDays,
        maxBusinessDays: hit.maxBusinessDays,
        customerLabel: hit.customerLabel,
        originKind: subject.originKind,
        source: scopeType,
        syncToWoo: hit.syncToWoo,
      };
    }
  }
  return { ...DEFAULT_LEAD_TIMES[subject.originKind], originKind: subject.originKind, source: "default", syncToWoo: true };
}

/** "30–40 business days" / "20 business days". */
export function formatBusinessDays(window: Pick<LeadTimeWindow, "minBusinessDays" | "maxBusinessDays">): string {
  return window.minBusinessDays === window.maxBusinessDays
    ? `${window.minBusinessDays} business days`
    : `${window.minBusinessDays}–${window.maxBusinessDays} business days`;
}

/** Woo meta keys written by the surgical push and emitted by the pull feed (plugin v1.8.23 reads them). */
export const WOO_LEAD_TIME_META_KEYS = [
  "_ccpatio_lead_time_label",
  "_ccpatio_min_handling_days",
  "_ccpatio_max_handling_days",
  "_ccpatio_origin_kind",
] as const;

export type WooLeadTimeMeta = {
  _ccpatio_lead_time_label: string;
  _ccpatio_min_handling_days: string;
  _ccpatio_max_handling_days: string;
  _ccpatio_origin_kind: LeadTimeOriginKind;
};

export function wooLeadTimeMeta(resolved: ResolvedLeadTime): WooLeadTimeMeta {
  return {
    _ccpatio_lead_time_label: resolved.customerLabel,
    _ccpatio_min_handling_days: String(resolved.minBusinessDays),
    _ccpatio_max_handling_days: String(resolved.maxBusinessDays),
    _ccpatio_origin_kind: resolved.originKind,
  };
}

/** Plain public display brand for a vendor name (re-exported for UI callers). */
export function publicVendorBrand(raw: string | null | undefined): string {
  return normalizePublicVendorBrandName(raw);
}
