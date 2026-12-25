/**
 * Phase 8 — visual Lead-Time Studio helpers (pure, client-safe).
 *
 * Four scope cards (Factory Default → Partner Brand → Product Family → Single Product) fill a
 * searchable picker from the catalog that is already loaded, so staff never type raw keys like
 * `in_house`. The server keeps validating every save (`validateLeadTimeRuleInput`), so these
 * helpers only shape choices and previews.
 */
import {
  DEFAULT_LEAD_TIMES,
  formatBusinessDays,
  LEAD_TIME_MAX_BUSINESS_DAYS,
  LEAD_TIME_MIN_BUSINESS_DAYS,
  normalizeLeadTimeScopeKey,
  publicVendorBrand,
  resolveLeadTimeOriginKind,
  type LeadTimeOriginKind,
  type LeadTimeScopeType,
} from "@/server/ecommerce/lead-time-rules-pure";

export type LeadTimeScopeCard = {
  scopeType: LeadTimeScopeType;
  title: string;
  hint: string;
};

/** Broadest first; a narrower setting always wins over a broader one. */
export const LEAD_TIME_SCOPE_CARDS: readonly LeadTimeScopeCard[] = [
  { scopeType: "origin_default", title: "Factory Default", hint: "Everything built in-house, or every partner brand" },
  { scopeType: "vendor", title: "Partner Brand", hint: "Every product from one partner brand" },
  { scopeType: "family_sku", title: "Product Family", hint: "Every size of one product family" },
  { scopeType: "global_sku", title: "Single Product", hint: "One product SKU only" },
];

export type LeadTimePreset = {
  id: string;
  label: string;
  minBusinessDays: number;
  maxBusinessDays: number;
  customerLabel: string;
};

export const LEAD_TIME_PRESETS: readonly LeadTimePreset[] = [
  { id: "six-eight-weeks", label: "6–8 weeks (30–40 days)", minBusinessDays: 30, maxBusinessDays: 40, customerLabel: "Built to order in 6–8 weeks" },
  { id: "four-six-weeks", label: "4–6 weeks (20–30 days)", minBusinessDays: 20, maxBusinessDays: 30, customerLabel: "Built to order in 4–6 weeks" },
  { id: "twenty-business-days", label: "20 business days", minBusinessDays: 20, maxBusinessDays: 20, customerLabel: "Ships in 20 business days" },
];

export const ORIGIN_PICKER_LABELS: Readonly<Record<LeadTimeOriginKind, string>> = {
  in_house: "Built by CC Patio (In-House 6–8 wks)",
  third_party: "Partner Brands (20 business days)",
};

export type LeadTimeCatalogItem = {
  globalSku: string;
  productName: string;
  collectionLabel?: string | null;
  vendorName?: string | null;
  /** Family title + member SKUs, when the caller grouped the catalog into website families. */
  familyTitle?: string | null;
  familySkus?: readonly string[] | null;
};

export type LeadTimePickerOption = {
  /** Value sent as `scopeKey` (server re-normalizes it). */
  value: string;
  label: string;
  group: string;
  detail: string;
  originKind: LeadTimeOriginKind;
};

function originOf(item: LeadTimeCatalogItem): LeadTimeOriginKind {
  return resolveLeadTimeOriginKind({
    globalSku: item.globalSku,
    vendorName: item.vendorName ?? null,
    productName: item.productName,
    collectionLabel: item.collectionLabel ?? null,
  });
}

/** The family key a `family_sku` rule is stored under: the first member SKU, sorted. */
export function familyScopeKeyFor(memberSkus: readonly string[]): string {
  const keys = [...new Set(memberSkus.map((s) => normalizeLeadTimeScopeKey("family_sku", s)).filter(Boolean))].sort();
  return keys[0] ?? "";
}

/** Choices for one scope card, built from the loaded catalog. */
export function buildLeadTimePickerOptions(
  scopeType: LeadTimeScopeType,
  catalog: readonly LeadTimeCatalogItem[],
): LeadTimePickerOption[] {
  if (scopeType === "origin_default") {
    return (["in_house", "third_party"] as const).map((originKind) => ({
      value: originKind,
      label: ORIGIN_PICKER_LABELS[originKind],
      group: "Factory defaults",
      detail: `${formatBusinessDays(DEFAULT_LEAD_TIMES[originKind])} · “${DEFAULT_LEAD_TIMES[originKind].customerLabel}”`,
      originKind,
    }));
  }
  if (scopeType === "vendor") {
    const byBrand = new Map<string, number>();
    for (const item of catalog) {
      if (originOf(item) !== "third_party") continue;
      const raw = item.vendorName?.trim() || item.collectionLabel?.trim() || "";
      const brand = publicVendorBrand(raw);
      if (!brand) continue;
      byBrand.set(brand, (byBrand.get(brand) ?? 0) + 1);
    }
    return [...byBrand.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([brand, n]) => ({
        value: brand,
        label: brand,
        group: "Partner Brands (20 business days)",
        detail: `${n} product${n === 1 ? "" : "s"}`,
        originKind: "third_party" as const,
      }));
  }
  if (scopeType === "family_sku") {
    const seen = new Map<string, LeadTimePickerOption>();
    for (const item of catalog) {
      const members = item.familySkus && item.familySkus.length > 0 ? item.familySkus : [item.globalSku];
      if (members.length < 2 && !item.familyTitle) continue;
      const key = familyScopeKeyFor(members);
      if (!key || seen.has(key)) continue;
      const originKind = originOf(item);
      seen.set(key, {
        value: key,
        label: item.familyTitle?.trim() || item.productName,
        group: originKind === "third_party" ? "Partner Brands (20 business days)" : "Built by CC Patio (In-House 6–8 wks)",
        detail: `${members.length} size${members.length === 1 ? "" : "s"} · ${key}`,
        originKind,
      });
    }
    return [...seen.values()].sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  }
  const seen = new Set<string>();
  const out: LeadTimePickerOption[] = [];
  for (const item of catalog) {
    const key = normalizeLeadTimeScopeKey("global_sku", item.globalSku);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const originKind = originOf(item);
    out.push({
      value: key,
      label: item.productName,
      group: originKind === "third_party" ? "Partner Brands (20 business days)" : "Built by CC Patio (In-House 6–8 wks)",
      detail: key,
      originKind,
    });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
}

/** Case-insensitive search over label, detail (SKU) and group; empty query keeps everything. */
export function filterLeadTimePickerOptions(options: readonly LeadTimePickerOption[], query: string, limit = 60): LeadTimePickerOption[] {
  const q = query.trim().toLowerCase();
  const hits = q
    ? options.filter((o) => `${o.label} ${o.detail} ${o.group} ${o.value}`.toLowerCase().includes(q))
    : [...options];
  return hits.slice(0, limit);
}

export type ShopperBadgePreview = {
  /** Text under the WooCommerce price, exactly as the plugin prints it. */
  text: string;
  businessDays: string;
  problem: string | null;
};

/** Live Shopper Badge Preview; the plugin prints the customer label under the price. */
export function shopperBadgePreview(input: { minBusinessDays: number; maxBusinessDays: number; customerLabel: string }): ShopperBadgePreview {
  const min = Math.trunc(Number(input.minBusinessDays));
  const max = Math.trunc(Number(input.maxBusinessDays));
  const label = String(input.customerLabel ?? "").trim();
  let problem: string | null = null;
  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min < LEAD_TIME_MIN_BUSINESS_DAYS ||
    max < min ||
    max > LEAD_TIME_MAX_BUSINESS_DAYS
  ) {
    // Same bounds the server enforces on save (validateLeadTimeRuleInput).
    problem = `Fastest must be ${LEAD_TIME_MIN_BUSINESS_DAYS} or more and no more than slowest (up to ${LEAD_TIME_MAX_BUSINESS_DAYS} business days).`;
  } else if (!label) {
    problem = "Add the message shoppers will read.";
  }
  return {
    text: label || "Built to order in 6–8 weeks",
    businessDays: Number.isFinite(min) && Number.isFinite(max) ? formatBusinessDays({ minBusinessDays: min, maxBusinessDays: max }) : "—",
    problem,
  };
}

/** Pill on a catalog card: "6–8 weeks in-house" / "20 business days partner". */
export function buildShipPillLabel(input: { minBusinessDays: number; maxBusinessDays: number; customerLabel: string; originKind: LeadTimeOriginKind }): string {
  const weeks = input.customerLabel.match(/(\d+\s*[–-]\s*\d+\s*weeks)/i)?.[1]?.replace(/\s*-\s*/, "–");
  const span = weeks ?? formatBusinessDays(input);
  return `${span} ${input.originKind === "third_party" ? "partner" : "in-house"}`;
}
