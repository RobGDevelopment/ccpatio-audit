/**
 * E-Commerce shipping pickup policy (Master Catalog admin).
 * Persisted in `vendor_credentials` as `ecommerce_shipping_pickup_policy`.
 * Default: Solana Beach showroom pickup is OFF (Arizona + Scottsdale only).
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
