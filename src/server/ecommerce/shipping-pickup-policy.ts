/**
 * E-Commerce shipping pickup policy (Master Catalog admin).
 * Persisted in `vendor_credentials` as `ecommerce_shipping_pickup_policy`.
 *
 * v1.6.0+: Woo checkout offers FedEx LTL + Phoenix Factory Will Call ($0) only.
 * Scottsdale / Solana Beach showroom pickups are retired from storefront rates
 * (rate IDs remain for ASC606 / historical order detection). Regenerating/deploying
 * the WooCommerce plugin ZIP is required before storefront customers see Hub
 * rate-label / emergency-fallback changes.
 *
 * White Glove / Inside Placement is a desk/dispatch capability only — never a silent
 * Woo $0 freight rate.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";

export const SHIPPING_PICKUP_POLICY_SERVICE_NAME = "ecommerce_shipping_pickup_policy";

export const SOLANA_BEACH_SHOWROOM_ADDRESS = "312 S. Cedros Ave";

export type ShippingPickupPolicy = {
  /**
   * @deprecated Showroom pickups retired from Woo checkout (v1.6.0).
   * Persisted for backward compat; no longer affects `/api/shipping/quote` rates.
   */
  allowSolanaBeachPickup: boolean;
  /**
   * Desk/dispatch UX only — never invents a Woo checkout $0 freight rate.
   * Optional for backward-compatible callers; treated as false when omitted.
   */
  allowWhiteGloveDeskDispatch?: boolean;
  updatedAt: string;
  updatedByEmail: string | null;
};

export const DEFAULT_SHIPPING_PICKUP_POLICY: ShippingPickupPolicy = {
  allowSolanaBeachPickup: false,
  allowWhiteGloveDeskDispatch: false,
  updatedAt: "",
  updatedByEmail: null,
};

/** Operator-facing method catalog for the shipping console (Hub SSOT). */
export type ShippingMethodCatalogEntry = {
  id: string;
  label: string;
  costLabel: string;
  taxable: boolean;
  alwaysOn: boolean;
  gatedBy: "none" | "allowSolanaBeachPickup" | "allowWhiteGloveDeskDispatch";
  /** Woo checkout rates require plugin ZIP regen when toggled; desk_only never does. */
  surface: "woo_checkout" | "desk_only" | "retired_historical";
  requiresPluginZipOnToggle: boolean;
  notes: string;
};

/**
 * Keep IDs/labels aligned with `woo-checkout-quote` rate constants.
 * Defined here (not imported) to avoid a circular module edge with the quote engine.
 */
export const SHIPPING_METHOD_CATALOG: readonly ShippingMethodCatalogEntry[] = [
  {
    id: "ccpatio_fedex_ltl_curbside",
    label: "FedEx LTL Curbside Freight (Residential & Liftgate Included)",
    costLabel: "Live FedEx LTL (never silent $0)",
    taxable: true,
    alwaysOn: true,
    gatedBy: "none",
    surface: "woo_checkout",
    requiresPluginZipOnToggle: false,
    notes:
      "Ship-from Phoenix factory 85043. Missing freight dims surface as usedFallbackDims — not a free freight quote.",
  },
  {
    id: "ccpatio_willcall_factory_phoenix",
    label: "Will Call — Factory Phoenix, Arizona (85043)",
    costLabel: "$0",
    taxable: false,
    alwaysOn: true,
    gatedBy: "none",
    surface: "woo_checkout",
    requiresPluginZipOnToggle: false,
    notes: "Factory dock will-call at Phoenix 85043. Tax-exempt shipping line. Sole pickup option at Woo checkout (v1.6.0+).",
  },
  {
    id: "ccpatio_pickup_scottsdale",
    label: "Showroom Pickup — Scottsdale, AZ (15037 N Scottsdale Rd)",
    costLabel: "$0 (retired)",
    taxable: false,
    alwaysOn: false,
    gatedBy: "none",
    surface: "retired_historical",
    requiresPluginZipOnToggle: false,
    notes:
      "Retired from Woo checkout in plugin v1.6.0. Rate ID retained for historical order / ASC606 detection only.",
  },
  {
    id: "ccpatio_pickup_solana",
    label: `Showroom Pickup — Solana Beach, CA (${SOLANA_BEACH_SHOWROOM_ADDRESS})`,
    costLabel: "$0 (retired)",
    taxable: false,
    alwaysOn: false,
    gatedBy: "allowSolanaBeachPickup",
    surface: "retired_historical",
    requiresPluginZipOnToggle: false,
    notes:
      "Retired from Woo checkout in plugin v1.6.0. Historical Solana Beach orders remain excluded from Arizona QBO books.",
  },
  {
    id: "ccpatio_white_glove_inside_placement",
    label: "White Glove / Inside Placement (Desk & Dispatch)",
    costLabel: "Quoted at Order Desk — not Woo $0 freight",
    taxable: false,
    alwaysOn: false,
    gatedBy: "allowWhiteGloveDeskDispatch",
    surface: "desk_only",
    requiresPluginZipOnToggle: false,
    notes:
      "Enables Order Desk / dispatch UX only. Never posts a silent Woo checkout $0 freight rate.",
  },
] as const;

function methodAllowedByPolicy(
  entry: ShippingMethodCatalogEntry,
  policy: ShippingPickupPolicy,
): boolean {
  if (entry.gatedBy === "allowSolanaBeachPickup") {
    return policy.allowSolanaBeachPickup === true;
  }
  if (entry.gatedBy === "allowWhiteGloveDeskDispatch") {
    return policy.allowWhiteGloveDeskDispatch === true; // fail-closed when omitted
  }
  return true;
}

/** Woo checkout rates only (excludes desk-only White Glove and retired showroom pickups). */
export function listActiveShippingMethods(
  policy: ShippingPickupPolicy = DEFAULT_SHIPPING_PICKUP_POLICY,
): ShippingMethodCatalogEntry[] {
  void policy; // showroom gating retired — catalog filter is surface-based
  return SHIPPING_METHOD_CATALOG.filter((entry) => entry.surface === "woo_checkout");
}

/** Desk/dispatch capabilities (White Glove, etc.) — never Woo checkout rates. */
export function listActiveDeskDispatchMethods(
  policy: ShippingPickupPolicy = DEFAULT_SHIPPING_PICKUP_POLICY,
): ShippingMethodCatalogEntry[] {
  return SHIPPING_METHOD_CATALOG.filter(
    (entry) =>
      entry.surface === "desk_only" && methodAllowedByPolicy(entry, policy),
  );
}

/**
 * Plain-English notice when a policy toggle requires regenerating/deploying the
 * WooCommerce Hub shipping plugin ZIP before storefront customers see the change.
 */
export function pluginZipDeployRequiredForPolicyChange(
  before: ShippingPickupPolicy,
  after: ShippingPickupPolicy,
): { required: boolean; reason: string } {
  if (before.allowSolanaBeachPickup !== after.allowSolanaBeachPickup) {
    return {
      required: false,
      reason:
        "Solana Beach showroom pickup is retired from Woo checkout (v1.6.0) — toggle no longer changes storefront rates; no plugin ZIP deploy required.",
    };
  }
  if (before.allowWhiteGloveDeskDispatch !== after.allowWhiteGloveDeskDispatch) {
    return {
      required: false,
      reason:
        "White Glove / Inside Placement is desk/dispatch only — no Woo plugin ZIP deploy required (and no silent $0 freight rate).",
    };
  }
  return { required: false, reason: "No storefront shipping rate change." };
}

let policyOverrideForTest: ShippingPickupPolicy | null = null;

export function setShippingPickupPolicyOverrideForTest(
  policy: ShippingPickupPolicy | null,
): void {
  policyOverrideForTest = policy ? { ...policy } : null;
}

function parsePolicyJson(raw: string | null | undefined): ShippingPickupPolicy {
  if (!raw?.trim()) return { ...DEFAULT_SHIPPING_PICKUP_POLICY };
  try {
    const parsed = JSON.parse(raw) as Partial<ShippingPickupPolicy>;
    return {
      allowSolanaBeachPickup: parsed.allowSolanaBeachPickup === true,
      allowWhiteGloveDeskDispatch: parsed.allowWhiteGloveDeskDispatch === true,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      updatedByEmail:
        typeof parsed.updatedByEmail === "string" ? parsed.updatedByEmail : null,
    };
  } catch {
    return { ...DEFAULT_SHIPPING_PICKUP_POLICY };
  }
}

export async function loadShippingPickupPolicy(): Promise<ShippingPickupPolicy> {
  if (policyOverrideForTest) return { ...policyOverrideForTest };
  const db = getDb();
  const [row] = await db
    .select({ encrypted_token: vendor_credentials.encrypted_token })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, SHIPPING_PICKUP_POLICY_SERVICE_NAME))
    .limit(1);
  return parsePolicyJson(row?.encrypted_token);
}

export async function saveShippingPickupPolicy(input: {
  allowSolanaBeachPickup: boolean;
  allowWhiteGloveDeskDispatch?: boolean;
  updatedByEmail?: string | null;
}): Promise<{ before: ShippingPickupPolicy; after: ShippingPickupPolicy }> {
  const before = await loadShippingPickupPolicy();
  const after: ShippingPickupPolicy = {
    allowSolanaBeachPickup: input.allowSolanaBeachPickup === true,
    allowWhiteGloveDeskDispatch:
      input.allowWhiteGloveDeskDispatch === undefined
        ? before.allowWhiteGloveDeskDispatch === true
        : input.allowWhiteGloveDeskDispatch === true,
    updatedAt: new Date().toISOString(),
    updatedByEmail: input.updatedByEmail?.trim() || null,
  };
  const db = getDb();
  const payload = JSON.stringify(after);
  const existing = await db
    .select({ id: vendor_credentials.id })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, SHIPPING_PICKUP_POLICY_SERVICE_NAME))
    .limit(1);
  if (existing[0]?.id) {
    await db
      .update(vendor_credentials)
      .set({
        encrypted_token: payload,
        updated_at: new Date(),
        updated_by: null,
      })
      .where(eq(vendor_credentials.id, existing[0].id));
  } else {
    await db.insert(vendor_credentials).values({
      service_name: SHIPPING_PICKUP_POLICY_SERVICE_NAME,
      encrypted_token: payload,
      updated_by: null,
    });
  }
  if (policyOverrideForTest) {
    policyOverrideForTest = { ...after };
  }
  return { before, after };
}
