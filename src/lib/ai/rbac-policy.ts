/**
 * Decoupled Corporate AI RBAC — hard-deny externals, CBAC context resolution,
 * root_owner vs ai_super_admin mutation guards. DB I/O is injectable for tests.
 */

import {
  type AiCapability,
  type SignoffGate,
  DEFAULT_SIGNOFF_GATES,
  isHardDeniedAiEmail,
  isRootOnlyCapability,
  normalizeEmail,
  resolveCapabilityImplications,
  isKnownSignoffGate,
} from "@/lib/ai/capabilities";

export type AiActorPolicyRow = {
  email: string;
  userId: string | null;
  displayName: string | null;
  isEnabled: boolean;
  isAiSuperAdmin: boolean;
  isRootOwner: boolean;
  capabilities: string[];
  dailyUsdCap: number;
  monthlyUsdCap: number;
  allowHaiku: boolean;
  allowSonnet: boolean;
  allowExtendedThinkingVision: boolean;
  canApproveSupervisedWork: boolean;
  supervisorEmail: string | null;
  fallbackSupervisorEmail: string | null;
  signoffGates: string[];
};

export type AiActorContext = {
  userId: string | null;
  email: string;
  isEnabled: boolean;
  isAiSuperAdmin: boolean;
  isRootOwner: boolean;
  capabilities: AiCapability[];
  dailyUsdCap: number;
  monthlyUsdCap: number;
  allowHaiku: boolean;
  allowSonnet: boolean;
  allowExtendedThinkingVision: boolean;
  canApproveSupervisedWork: boolean;
  supervisorEmail: string | null;
  fallbackSupervisorEmail: string | null;
  signoffGates: SignoffGate[];
  denialCode?:
    | "AI_FORBIDDEN_EXTERNAL"
    | "AI_DISABLED"
    | "AI_NOT_ALLOWLISTED"
    | "AI_NO_SESSION";
};

export type AiPolicyStore = {
  findByEmail(email: string): Promise<AiActorPolicyRow | null>;
  /** CAS bind user_id where null. */
  bindUserIdIfNull(email: string, userId: string): Promise<boolean>;
};

function emptyDenied(
  email: string,
  code: AiActorContext["denialCode"],
): AiActorContext {
  return {
    userId: null,
    email,
    isEnabled: false,
    isAiSuperAdmin: false,
    isRootOwner: false,
    capabilities: [],
    dailyUsdCap: 0,
    monthlyUsdCap: 0,
    allowHaiku: false,
    allowSonnet: false,
    allowExtendedThinkingVision: false,
    canApproveSupervisedWork: false,
    supervisorEmail: null,
    fallbackSupervisorEmail: null,
    signoffGates: [...DEFAULT_SIGNOFF_GATES],
    denialCode: code,
  };
}

export async function resolveAiActorContext(
  session: { id: string; email: string | null } | null,
  store: AiPolicyStore,
): Promise<AiActorContext> {
  if (!session?.email) {
    return emptyDenied("", "AI_NO_SESSION");
  }
  const email = normalizeEmail(session.email);
  if (isHardDeniedAiEmail(email)) {
    return emptyDenied(email, "AI_FORBIDDEN_EXTERNAL");
  }

  const row = await store.findByEmail(email);
  if (!row) {
    // Non-ccpatio without policy row: deny. @ccpatio.com without row: disabled default.
    if (!email.endsWith("@ccpatio.com") && email !== "rjg.cal@gmail.com") {
      return emptyDenied(email, "AI_NOT_ALLOWLISTED");
    }
    return emptyDenied(email, "AI_DISABLED");
  }

  if (row.userId == null && session.id) {
    await store.bindUserIdIfNull(email, session.id);
  }

  if (!row.isEnabled) {
    return {
      ...emptyDenied(email, "AI_DISABLED"),
      userId: row.userId ?? session.id,
      isAiSuperAdmin: row.isAiSuperAdmin,
      isRootOwner: row.isRootOwner,
    };
  }

  const allowRoot = row.isRootOwner === true;
  const capabilities = resolveCapabilityImplications(row.capabilities, {
    allowRootCaps: allowRoot,
  });

  const canApprove =
    row.canApproveSupervisedWork ||
    row.isAiSuperAdmin ||
    row.isRootOwner ||
    capabilities.includes("ai_admin.approve_supervised_work");

  const gates = (row.signoffGates ?? [])
    .filter(isKnownSignoffGate) as SignoffGate[];

  return {
    userId: row.userId ?? session.id,
    email,
    isEnabled: true,
    isAiSuperAdmin: row.isAiSuperAdmin,
    isRootOwner: row.isRootOwner,
    capabilities,
    dailyUsdCap: Number(row.dailyUsdCap),
    monthlyUsdCap: Number(row.monthlyUsdCap),
    allowHaiku: row.allowHaiku,
    allowSonnet: row.allowSonnet,
    allowExtendedThinkingVision: row.allowExtendedThinkingVision,
    canApproveSupervisedWork: canApprove,
    supervisorEmail: row.supervisorEmail
      ? normalizeEmail(row.supervisorEmail)
      : null,
    fallbackSupervisorEmail: row.fallbackSupervisorEmail
      ? normalizeEmail(row.fallbackSupervisorEmail)
      : null,
    signoffGates: row.isRootOwner ? [] : gates.length ? gates : [...DEFAULT_SIGNOFF_GATES],
  };
}

export type PolicyPatch = {
  isEnabled?: boolean;
  isAiSuperAdmin?: boolean;
  isRootOwner?: boolean;
  capabilities?: string[];
  dailyUsdCap?: number;
  monthlyUsdCap?: number;
  allowHaiku?: boolean;
  allowSonnet?: boolean;
  allowExtendedThinkingVision?: boolean;
  canApproveSupervisedWork?: boolean;
  supervisorEmail?: string | null;
  fallbackSupervisorEmail?: string | null;
  signoffGates?: string[];
  lastPreset?: string | null;
};

/**
 * Validate a policy mutation. Mia (ai_super_admin, not root) cannot grant
 * root-only caps or is_root_owner. Externals cannot be written.
 */
export function validatePolicyMutation(input: {
  actor: AiActorContext;
  targetEmail: string;
  patch: PolicyPatch;
  existing?: AiActorPolicyRow | null;
}):
  | { ok: true; normalized: PolicyPatch & { email: string; capabilities: AiCapability[] } }
  | {
      ok: false;
      code:
        | "FORBIDDEN"
        | "AI_FORBIDDEN_EXTERNAL"
        | "ROOT_CAPABILITY_LOCKED"
        | "INVALID_SUPERVISOR"
        | "INVALID_SIGNOFF_GATES";
      detail: string;
    } {
  if (!input.actor.isAiSuperAdmin && !input.actor.isRootOwner) {
    return { ok: false, code: "FORBIDDEN", detail: "AI admin required" };
  }
  const email = normalizeEmail(input.targetEmail);
  if (isHardDeniedAiEmail(email)) {
    return {
      ok: false,
      code: "AI_FORBIDDEN_EXTERNAL",
      detail: "Hard-denied external principal cannot receive AI policy",
    };
  }

  if (input.patch.isRootOwner === true && !input.actor.isRootOwner) {
    return {
      ok: false,
      code: "ROOT_CAPABILITY_LOCKED",
      detail: "Only root_owner can grant is_root_owner",
    };
  }

  const requestedCaps = input.patch.capabilities ?? input.existing?.capabilities ?? [];
  for (const cap of requestedCaps) {
    if (isRootOnlyCapability(cap) && !input.actor.isRootOwner) {
      return {
        ok: false,
        code: "ROOT_CAPABILITY_LOCKED",
        detail: `Only root_owner can grant ${cap}`,
      };
    }
  }

  const supervisor = input.patch.supervisorEmail;
  const fallback = input.patch.fallbackSupervisorEmail;
  if (supervisor != null && supervisor !== "") {
    const s = normalizeEmail(supervisor);
    if (isHardDeniedAiEmail(s) || s === email) {
      return {
        ok: false,
        code: "INVALID_SUPERVISOR",
        detail: "Invalid supervisor_email",
      };
    }
  }
  if (fallback != null && fallback !== "") {
    const f = normalizeEmail(fallback);
    if (isHardDeniedAiEmail(f)) {
      return {
        ok: false,
        code: "INVALID_SUPERVISOR",
        detail: "Invalid fallback_supervisor_email",
      };
    }
  }

  if (input.patch.signoffGates) {
    for (const g of input.patch.signoffGates) {
      if (!isKnownSignoffGate(g)) {
        return {
          ok: false,
          code: "INVALID_SIGNOFF_GATES",
          detail: `Unknown gate ${g}`,
        };
      }
    }
  }

  const allowRoot =
    input.actor.isRootOwner &&
    (input.patch.isRootOwner === true ||
      input.existing?.isRootOwner === true ||
      requestedCaps.some(isRootOnlyCapability));

  const capabilities = resolveCapabilityImplications(requestedCaps, {
    allowRootCaps: allowRoot || input.actor.isRootOwner,
  });

  // Strip root caps if actor is not root
  const finalCaps = input.actor.isRootOwner
    ? capabilities
    : capabilities.filter((c) => !isRootOnlyCapability(c));

  return {
    ok: true,
    normalized: {
      email,
      ...input.patch,
      supervisorEmail:
        supervisor === undefined
          ? undefined
          : supervisor
            ? normalizeEmail(supervisor)
            : null,
      fallbackSupervisorEmail:
        fallback === undefined
          ? undefined
          : fallback
            ? normalizeEmail(fallback)
            : null,
      capabilities: finalCaps,
      isRootOwner: input.actor.isRootOwner
        ? input.patch.isRootOwner
        : input.patch.isRootOwner === true
          ? false
          : input.patch.isRootOwner,
    },
  };
}

export function actorHasCapability(
  actor: AiActorContext,
  cap: AiCapability,
): boolean {
  return actor.isEnabled && actor.capabilities.includes(cap);
}
