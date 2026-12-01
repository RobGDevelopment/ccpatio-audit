/**
 * E-Commerce shipping pickup policy (Master Catalog admin).
 * Persisted in `vendor_credentials` as `ecommerce_shipping_pickup_policy`.
 * Default: Solana Beach showroom pickup is OFF (Arizona + Scottsdale only).
 *
 * Factory Phoenix will-call ($0 at 85043) is always offered at checkout — it is not
 * gated by this policy. Regenerating/deploying the WooCommerce plugin ZIP is required
 * before storefront customers see Hub policy / rate-label changes.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";

export const SHIPPING_PICKUP_POLICY_SERVICE_NAME = "ecommerce_shipping_pickup_policy";

export type ShippingPickupPolicy = {
  allowSolanaBeachPickup: boolean;
  updatedAt: string;
  updatedByEmail: string | null;
};

export const DEFAULT_SHIPPING_PICKUP_POLICY: ShippingPickupPolicy = {
  allowSolanaBeachPickup: false,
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
  gatedBy: "none" | "allowSolanaBeachPickup";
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
    notes: "Factory dock will-call at Phoenix 85043. Tax-exempt shipping line.",
  },
  {
    id: "ccpatio_pickup_scottsdale",
    label: "Showroom Pickup — Scottsdale, AZ (15037 N Scottsdale Rd)",
    costLabel: "$0",
    taxable: false,
    alwaysOn: true,
    gatedBy: "none",
    notes: "Showroom pickup. Tax-exempt shipping line.",
  },
  {
    id: "ccpatio_pickup_solana",
    label: "Showroom Pickup — Solana Beach, CA (312 S. Cedros Ave)",
    costLabel: "$0",
    taxable: false,
    alwaysOn: false,
    gatedBy: "allowSolanaBeachPickup",
    notes: "Default OFF. Excluded from Arizona QBO books when selected.",
  },
] as const;

export function listActiveShippingMethods(
  policy: ShippingPickupPolicy = DEFAULT_SHIPPING_PICKUP_POLICY,
): ShippingMethodCatalogEntry[] {
  return SHIPPING_METHOD_CATALOG.filter((entry) => {
    if (entry.gatedBy === "allowSolanaBeachPickup") {
      return policy.allowSolanaBeachPickup === true;
    }
    return true;
  });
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
  updatedByEmail?: string | null;
}): Promise<{ before: ShippingPickupPolicy; after: ShippingPickupPolicy }> {
  const before = await loadShippingPickupPolicy();
  const after: ShippingPickupPolicy = {
    allowSolanaBeachPickup: input.allowSolanaBeachPickup === true,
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
