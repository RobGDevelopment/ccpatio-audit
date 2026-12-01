/**
 * Modular operator capability registry (Phase G1).
 * Persisted in `vendor_credentials` as `ecommerce_operator_capabilities`.
 * Fail-closed defaults. Checkboxes never flip ledger / downstream mutation modes.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";

export const OPERATOR_CAPABILITIES_SERVICE_NAME = "ecommerce_operator_capabilities";

export type OperatorCapabilityId =
  | "3d_viewer_studio_controls"
  | "batch_glb_auto_match"
  | "order_desk_operator_fallback"
  | "verbose_health_probe_details"
  | "cad_cut_list_and_build_plan";

export type OperatorCapabilityCategory =
  | "studio"
  | "catalog"
  | "order_desk"
  | "health"
  | "factory";

export type OperatorCapabilityDefinition = {
  id: OperatorCapabilityId;
  label: string;
  category: OperatorCapabilityCategory;
  description: string;
  defaultEnabled: boolean;
  dependencies: readonly OperatorCapabilityId[];
};

export const OPERATOR_CAPABILITY_MANIFEST: readonly OperatorCapabilityDefinition[] = [
  {
    id: "3d_viewer_studio_controls",
    label: "3D Viewer Studio Controls",
    category: "studio",
    description: "Expose photoreal studio lighting / framing controls in the Hub viewer.",
    defaultEnabled: false,
    dependencies: [],
  },
  {
    id: "batch_glb_auto_match",
    label: "Batch GLB Auto-Match",
    category: "catalog",
    description: "Allow multi-file .glb → SKU matching preview before attach.",
    defaultEnabled: false,
    dependencies: [],
  },
  {
    id: "order_desk_operator_fallback",
    label: "Order Desk Showroom Operator Fallback",
    category: "order_desk",
    description:
      "When a GHL iframe userId is missing, allow an explicit Continue as Showroom Operator path (opt-in only).",
    defaultEnabled: false,
    dependencies: [],
  },
  {
    id: "verbose_health_probe_details",
    label: "Verbose Health Probe Details",
    category: "health",
    description: "Show expandable Technical Details (raw env keys / probe dumps) on Sync & Health.",
    defaultEnabled: false,
    dependencies: [],
  },
  {
    id: "cad_cut_list_and_build_plan",
    label: "CAD Cut List & Shop Build Plan",
    category: "factory",
    description:
      "Unlock staged cut-list / shop build-plan generation from CAD meshes (factory review only; default OFF).",
    defaultEnabled: false,
    dependencies: [],
  },
] as const;

export type OperatorCapabilitiesPolicy = {
  enabled: Partial<Record<OperatorCapabilityId, boolean>>;
  updatedAt: string;
  updatedByEmail: string | null;
};

export const DEFAULT_OPERATOR_CAPABILITIES_POLICY: OperatorCapabilitiesPolicy = {
  enabled: {},
  updatedAt: "",
  updatedByEmail: null,
};

let policyOverrideForTest: OperatorCapabilitiesPolicy | null = null;

export function setOperatorCapabilitiesOverrideForTest(
  policy: OperatorCapabilitiesPolicy | null,
): void {
  policyOverrideForTest = policy
    ? {
        enabled: { ...policy.enabled },
        updatedAt: policy.updatedAt,
        updatedByEmail: policy.updatedByEmail,
      }
    : null;
}

function parsePolicyJson(raw: string | null | undefined): OperatorCapabilitiesPolicy {
  if (!raw?.trim()) return { ...DEFAULT_OPERATOR_CAPABILITIES_POLICY, enabled: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<OperatorCapabilitiesPolicy>;
    const enabled: Partial<Record<OperatorCapabilityId, boolean>> = {};
    if (parsed.enabled && typeof parsed.enabled === "object") {
      for (const def of OPERATOR_CAPABILITY_MANIFEST) {
        if (parsed.enabled[def.id] === true) enabled[def.id] = true;
        if (parsed.enabled[def.id] === false) enabled[def.id] = false;
      }
    }
    return {
      enabled,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      updatedByEmail:
        typeof parsed.updatedByEmail === "string" ? parsed.updatedByEmail : null,
    };
  } catch {
    return { ...DEFAULT_OPERATOR_CAPABILITIES_POLICY, enabled: {} };
  }
}

export function isCapabilityEnabled(
  id: OperatorCapabilityId,
  policy: OperatorCapabilitiesPolicy = DEFAULT_OPERATOR_CAPABILITIES_POLICY,
): boolean {
  const def = OPERATOR_CAPABILITY_MANIFEST.find((d) => d.id === id);
  if (!def) return false;
  const override = policy.enabled[id];
  if (override === true) return true;
  if (override === false) return false;
  return def.defaultEnabled === true;
}

/**
 * Fail-closed activation gate. Missing dependency or disabled flag → false.
 * Never reads or writes ledger / DOWNSTREAM_MUTATIONS env modes.
 */
export function canActivate(
  id: OperatorCapabilityId,
  policy: OperatorCapabilitiesPolicy = DEFAULT_OPERATOR_CAPABILITIES_POLICY,
): { ok: true } | { ok: false; reason: string } {
  const def = OPERATOR_CAPABILITY_MANIFEST.find((d) => d.id === id);
  if (!def) return { ok: false, reason: `Unknown capability: ${id}` };
  if (!isCapabilityEnabled(id, policy)) {
    return { ok: false, reason: `${def.label} is turned off.` };
  }
  for (const dep of def.dependencies) {
    if (!isCapabilityEnabled(dep, policy)) {
      return { ok: false, reason: `Requires ${dep} to be enabled first.` };
    }
  }
  return { ok: true };
}

export function healthCheck(
  id: OperatorCapabilityId,
  policy: OperatorCapabilitiesPolicy = DEFAULT_OPERATOR_CAPABILITIES_POLICY,
): { healthy: boolean; detail: string } {
  const gate = canActivate(id, policy);
  if (!gate.ok) return { healthy: false, detail: gate.reason };
  return { healthy: true, detail: "Capability enabled (fail-closed config OK)." };
}

export function listCapabilityCheckboxState(
  policy: OperatorCapabilitiesPolicy = DEFAULT_OPERATOR_CAPABILITIES_POLICY,
): Array<OperatorCapabilityDefinition & { enabled: boolean }> {
  return OPERATOR_CAPABILITY_MANIFEST.map((def) => ({
    ...def,
    enabled: isCapabilityEnabled(def.id, policy),
  }));
}

export async function loadOperatorCapabilities(): Promise<OperatorCapabilitiesPolicy> {
  if (policyOverrideForTest) {
    return {
      enabled: { ...policyOverrideForTest.enabled },
      updatedAt: policyOverrideForTest.updatedAt,
      updatedByEmail: policyOverrideForTest.updatedByEmail,
    };
  }
  const db = getDb();
  const [row] = await db
    .select({ encrypted_token: vendor_credentials.encrypted_token })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, OPERATOR_CAPABILITIES_SERVICE_NAME))
    .limit(1);
  return parsePolicyJson(row?.encrypted_token);
}

export async function saveOperatorCapabilities(input: {
  enabled: Partial<Record<OperatorCapabilityId, boolean>>;
  updatedByEmail?: string | null;
}): Promise<{ before: OperatorCapabilitiesPolicy; after: OperatorCapabilitiesPolicy }> {
  const before = await loadOperatorCapabilities();
  const enabled: Partial<Record<OperatorCapabilityId, boolean>> = {
    ...before.enabled,
  };
  for (const def of OPERATOR_CAPABILITY_MANIFEST) {
    if (input.enabled[def.id] === true) enabled[def.id] = true;
    if (input.enabled[def.id] === false) enabled[def.id] = false;
  }
  const after: OperatorCapabilitiesPolicy = {
    enabled,
    updatedAt: new Date().toISOString(),
    updatedByEmail: input.updatedByEmail?.trim() || null,
  };
  const db = getDb();
  const payload = JSON.stringify(after);
  const existing = await db
    .select({ id: vendor_credentials.id })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, OPERATOR_CAPABILITIES_SERVICE_NAME))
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
      service_name: OPERATOR_CAPABILITIES_SERVICE_NAME,
      encrypted_token: payload,
      updated_by: null,
    });
  }
  if (policyOverrideForTest) {
    policyOverrideForTest = {
      enabled: { ...after.enabled },
      updatedAt: after.updatedAt,
      updatedByEmail: after.updatedByEmail,
    };
  }
  return { before, after };
}
