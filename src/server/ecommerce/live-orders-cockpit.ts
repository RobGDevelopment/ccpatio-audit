/**
 * Packet ghl-ecom-5 — pure Live Orders cockpit projections.
 *
 * Human CPQ finish labels (roster / line-specs display names), 4-step MO
 * stepper view-model, fulfillment + SLA badges. Zero Katana UI URLs.
 */

import { ecommerceFinishBySku } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  canonicalizeFinishSkuForDedupe,
  CANONICAL_DEKTON_DISPLAY_NAMES,
  PHASE1_FABRIC_DISPLAY_NAMES,
  PHASE1_POWDER_DISPLAY_NAMES,
} from "@/server/woocommerce/finish-keys";
import {
  MO_STEPPER_KEYS,
  MO_STEPPER_LABELS,
  type EcomCrmContext,
  type EcomFulfillmentMode,
  type EcomLineSnapshot,
  type EcomMoProgressSnapshot,
  type MoStepperKey,
  type MoStepperStepStatus,
  isEcomFulfillmentMode,
} from "@/server/ecommerce/ecom-order-stage";
import {
  canAdvanceEcommerceStage,
  isEcommerceStage,
} from "@/server/ecommerce/ecom-order-stage";
import {
  fulfillmentModeLabel,
  projectHumanLines,
  type LiveOrderDetail,
} from "@/server/ecommerce/live-orders-lookup";
import type { FulfillmentCarrierMode } from "@/types/freight";

/** Pure cockpit action flags (client-safe — no QBO/GHL I/O). */
export function cockpitFulfillmentActions(input: {
  fulfillmentMode: string | null | undefined;
  ecommerceStage: string | null | undefined;
}): {
  canMarkPickedUp: boolean;
  canFlipCarrierMode: boolean;
  canRecognizeDispatch: boolean;
  nextCarrierMode: FulfillmentCarrierMode | null;
  isSolanaPickup: boolean;
} {
  const mode = isEcomFulfillmentMode(input.fulfillmentMode)
    ? input.fulfillmentMode
    : null;
  const stage = isEcommerceStage(input.ecommerceStage) ? input.ecommerceStage : null;
  const canMarkPickedUp =
    (mode === "SCOTTSDALE_PICKUP" ||
      mode === "SOLANA_BEACH_PICKUP" ||
      mode === "FACTORY_WILL_CALL_PHOENIX") &&
    stage != null &&
    stage !== "delivered";
  const canFlipCarrierMode =
    (mode === "FEDEX_LTL" || mode === "FACTORY_DELIVERY_TEAM") &&
    stage != null &&
    (stage === "order_paid" ||
      stage === "queued_factory" ||
      stage === "in_production" ||
      stage === "qc_ready");
  const canRecognizeDispatch =
    (mode === "FEDEX_LTL" || mode === "FACTORY_DELIVERY_TEAM") &&
    stage != null &&
    canAdvanceEcommerceStage(stage, "dispatched");
  const nextCarrierMode: FulfillmentCarrierMode | null = canFlipCarrierMode
    ? mode === "FEDEX_LTL"
      ? "FACTORY_DELIVERY_TEAM"
      : "FEDEX_LTL"
    : null;
  return {
    canMarkPickedUp,
    canFlipCarrierMode,
    canRecognizeDispatch,
    nextCarrierMode,
    isSolanaPickup: mode === "SOLANA_BEACH_PICKUP",
  };
}

export type CockpitFinishSpec = {
  slot: string;
  slotLabel: string;
  displayName: string;
};

export type CockpitLineCard = {
  name: string;
  sku: string | null;
  qty: number | null;
  finishes: CockpitFinishSpec[];
};

export type CockpitStepperStep = {
  key: MoStepperKey;
  label: string;
  status: MoStepperStepStatus;
  index: number;
};

export type CockpitMoStepper = {
  steps: CockpitStepperStep[];
  percent: number;
  currentKey: MoStepperKey | null;
  currentLabel: string | null;
};

export type CockpitFulfillmentBadge = {
  mode: EcomFulfillmentMode;
  label: string;
  kind:
    | "fedex_ltl"
    | "factory_delivery"
    | "scottsdale_pickup"
    | "solana_beach_pickup"
    | "factory_will_call_phoenix";
  dispatchHint: string;
};

export type CockpitCrmBadge = {
  key: "vip" | "trade" | "repeat" | "swatch";
  label: string;
};

export type CockpitFulfillmentActions = {
  canMarkPickedUp: boolean;
  canFlipCarrierMode: boolean;
  canRecognizeDispatch: boolean;
  nextCarrierMode: FulfillmentCarrierMode | null;
  isSolanaPickup: boolean;
  ecommerceStage: string;
  fulfillmentMode: EcomFulfillmentMode;
};

export type CockpitViewModel = {
  wooOrderId: string;
  title: string;
  needsAttention: boolean;
  needsAttentionLabel: "Needs Attention" | null;
  fulfillment: CockpitFulfillmentBadge;
  actions: CockpitFulfillmentActions;
  stepper: CockpitMoStepper;
  lines: CockpitLineCard[];
  crmBadges: CockpitCrmBadge[];
  assignedToName: string | null;
  trackingOrBol: string | null;
  katanaSoId: number | null;
  katanaMoIds: number[];
  /** Explicitly never emit Katana staff UI hrefs. */
  katanaStaffUiHref: null;
};

const SLOT_LABELS: Record<string, string> = {
  powder: "Powder coat",
  powder_coat: "Powder coat",
  fabric: "Fabric",
  fabric_sku: "Fabric",
  cushion: "Cushion",
  dekton: "Dekton",
  frame: "Frame",
};

function humanSlotLabel(slot: string): string {
  const key = slot.trim().toLowerCase();
  if (SLOT_LABELS[key]) return SLOT_LABELS[key];
  return slot
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Explicit human display-name overrides for legacy/showroom finish SKUs that
 * appear on Woo order snapshots (keeps ECOMMERCE_32_FINISHES strictly 32).
 */
export const ORDER_FINISH_DISPLAY_NAME_OVERRIDES: Readonly<Record<string, string>> = {
  "FAB-ACT-ASH": "Canvas Cast Slate",
};

/**
 * Resolve any finish SKU (32-finish roster, explicit override, or Phase 1
 * showroom legacy lookup) to a clean human display name so raw SKU codes never
 * appear in `ecommerce_order_mirrors.line_snapshot` or the Order Cockpit.
 */
export function resolveOrderFinishDisplayName(raw: string): string {
  const value = raw.trim();
  if (!value) return value;
  const canonical = canonicalizeFinishSkuForDedupe(value);
  const fromRoster = ecommerceFinishBySku(value) ?? ecommerceFinishBySku(canonical);
  if (fromRoster?.displayName) return fromRoster.displayName;
  const upper = value.toUpperCase();
  return (
    ORDER_FINISH_DISPLAY_NAME_OVERRIDES[upper] ??
    ORDER_FINISH_DISPLAY_NAME_OVERRIDES[canonical] ??
    PHASE1_FABRIC_DISPLAY_NAMES[upper] ??
    PHASE1_FABRIC_DISPLAY_NAMES[canonical] ??
    PHASE1_POWDER_DISPLAY_NAMES[upper] ??
    PHASE1_POWDER_DISPLAY_NAMES[canonical] ??
    CANONICAL_DEKTON_DISPLAY_NAMES[upper] ??
    CANONICAL_DEKTON_DISPLAY_NAMES[canonical] ??
    value
  );
}

/**
 * Resolve a finish value to a human display name.
 * Prefers roster displayName when the value (or alias) is a known SKU;
 * otherwise resolves legacy finish SKUs or keeps an already-human label;
 * drops opaque hashes.
 */
export function humanizeFinishLabel(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^[a-f0-9]{24,}$/i.test(value) || /^[A-Za-z0-9+/]{40,}={0,2}$/.test(value)) {
    return null;
  }
  if (/katana|katanamrp|\/mrp\//i.test(value)) {
    return null;
  }
  return resolveOrderFinishDisplayName(value);
}

export function buildCockpitLineCards(
  snapshot: EcomLineSnapshot | null | undefined,
): CockpitLineCard[] {
  const projected = projectHumanLines(snapshot);
  return projected.map((line) => {
    const finishes: CockpitFinishSpec[] = [];
    if (line.finishes) {
      for (const [slot, raw] of Object.entries(line.finishes)) {
        const displayName = humanizeFinishLabel(raw);
        if (!displayName) continue;
        finishes.push({
          slot,
          slotLabel: humanSlotLabel(slot),
          displayName,
        });
      }
    }
    return {
      name: line.name,
      sku: line.sku,
      qty: line.qty,
      finishes,
    };
  });
}

export function buildCockpitMoStepper(
  progress: EcomMoProgressSnapshot | null | undefined,
): CockpitMoStepper {
  if (progress?.steps?.length === MO_STEPPER_KEYS.length) {
    const steps: CockpitStepperStep[] = MO_STEPPER_KEYS.map((key, index) => {
      const found = progress.steps.find((s) => s.key === key);
      return {
        key,
        label: MO_STEPPER_LABELS[key],
        status: found?.status ?? "pending",
        index: index + 1,
      };
    });
    const current = steps.find((s) => s.status === "active") ?? null;
    return {
      steps,
      percent: Math.max(0, Math.min(100, Math.round(progress.percent))),
      currentKey: progress.currentKey ?? current?.key ?? null,
      currentLabel: current ? current.label : null,
    };
  }

  // Fallback empty stepper (order paid / no MO yet).
  const steps: CockpitStepperStep[] = MO_STEPPER_KEYS.map((key, index) => ({
    key,
    label: MO_STEPPER_LABELS[key],
    status: index === 0 ? "active" : "pending",
    index: index + 1,
  }));
  return {
    steps,
    percent: 0,
    currentKey: "materials_allocated",
    currentLabel: MO_STEPPER_LABELS.materials_allocated,
  };
}

export function buildCockpitFulfillmentBadge(
  mode: string | null | undefined,
): CockpitFulfillmentBadge {
  const resolved: EcomFulfillmentMode = isEcomFulfillmentMode(mode)
    ? mode
    : "FEDEX_LTL";
  switch (resolved) {
    case "FEDEX_LTL":
      return {
        mode: resolved,
        label: fulfillmentModeLabel(resolved),
        kind: "fedex_ltl",
        dispatchHint: "Carrier dispatch — FedEx Freight LTL",
      };
    case "FACTORY_DELIVERY_TEAM":
      return {
        mode: resolved,
        label: fulfillmentModeLabel(resolved),
        kind: "factory_delivery",
        dispatchHint: "Factory Delivery Team dispatch",
      };
    case "SCOTTSDALE_PICKUP":
      return {
        mode: resolved,
        label: fulfillmentModeLabel(resolved),
        kind: "scottsdale_pickup",
        dispatchHint: "Customer pickup — Scottsdale showroom",
      };
    case "SOLANA_BEACH_PICKUP":
      return {
        mode: resolved,
        label: fulfillmentModeLabel(resolved),
        kind: "solana_beach_pickup",
        dispatchHint: "Customer pickup — Solana Beach (separate books)",
      };
    case "FACTORY_WILL_CALL_PHOENIX":
      return {
        mode: resolved,
        label: fulfillmentModeLabel(resolved),
        kind: "factory_will_call_phoenix",
        dispatchHint: "Customer will-call — Phoenix factory dock (85043)",
      };
  }
}

export function buildCockpitCrmBadges(
  crm: Pick<
    EcomCrmContext,
    "isVip" | "isTradeOrDesigner" | "isRepeatBuyer" | "swatchTags"
  > | null | undefined,
): CockpitCrmBadge[] {
  const badges: CockpitCrmBadge[] = [];
  if (crm?.isVip) badges.push({ key: "vip", label: "VIP" });
  if (crm?.isTradeOrDesigner) badges.push({ key: "trade", label: "Trade / Designer" });
  if (crm?.isRepeatBuyer) badges.push({ key: "repeat", label: "Repeat Buyer" });
  if ((crm?.swatchTags?.length ?? 0) > 0) {
    badges.push({ key: "swatch", label: "Swatch / Sample" });
  }
  return badges;
}

/** Compose the right-pane cockpit view-model from a LiveOrderDetail DTO. */
export function buildCockpitViewModel(detail: LiveOrderDetail): CockpitViewModel {
  const name = detail.customerName?.trim() || "Customer";
  const lines = buildCockpitLineCards({
    lines: detail.lines.map((line) => ({
      name: line.name,
      sku: line.sku,
      qty: line.qty,
      finishes: line.finishes,
    })),
  });
  const fulfillmentMode: EcomFulfillmentMode = isEcomFulfillmentMode(
    detail.fulfillmentMode,
  )
    ? detail.fulfillmentMode
    : "FEDEX_LTL";
  const actionFlags = cockpitFulfillmentActions({
    fulfillmentMode: detail.fulfillmentMode,
    ecommerceStage: detail.ecommerceStage,
  });
  return {
    wooOrderId: detail.wooOrderId,
    title: `WOO-#${detail.wooOrderId} — ${name}`,
    needsAttention: detail.needsAttention,
    needsAttentionLabel: detail.needsAttention ? "Needs Attention" : null,
    fulfillment: buildCockpitFulfillmentBadge(detail.fulfillmentMode),
    actions: {
      ...actionFlags,
      ecommerceStage: detail.ecommerceStage,
      fulfillmentMode,
    },
    stepper: buildCockpitMoStepper(detail.moProgress),
    lines,
    crmBadges: buildCockpitCrmBadges({
      isVip: detail.crmBadges.isVip,
      isTradeOrDesigner: detail.crmBadges.isTradeOrDesigner,
      isRepeatBuyer: detail.crmBadges.isRepeatBuyer,
      swatchTags: detail.crmBadges.swatchTags,
    }),
    assignedToName: detail.crmBadges.assignedToName,
    trackingOrBol: detail.trackingOrBol,
    katanaSoId: detail.katanaSoId,
    katanaMoIds: detail.katanaMoIds,
    katanaStaffUiHref: null,
  };
}
