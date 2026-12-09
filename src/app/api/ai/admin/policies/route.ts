/**
 * GET/PATCH /api/ai/admin/policies
 * Gated to is_ai_super_admin / is_root_owner. Hard-denies external principals.
 * AI_COPILOT_MODE=disabled still allows admin policy management (ops setup).
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getPimSession } from "@/lib/pim-audit";
import { createClient } from "@/utils/supabase/server";
import { getAiDb } from "@/lib/ai/db";
import { ai_actor_policies } from "@/server/db/schema/ai-copilot";
import {
  isHardDeniedAiEmail,
  normalizeEmail,
  POLICY_SEED_TEMPLATES,
} from "@/lib/ai/capabilities";
import {
  resolveAiActorContext,
  validatePolicyMutation,
  type AiActorPolicyRow,
  type AiPolicyStore,
  type PolicyPatch,
} from "@/lib/ai/rbac-policy";
import { getAiCopilotMode } from "@/server/pipeline/ai-copilot-mode";

function rowFromDb(r: typeof ai_actor_policies.$inferSelect): AiActorPolicyRow {
  return {
    email: r.email,
    userId: r.user_id,
    displayName: r.display_name,
    isEnabled: r.is_enabled,
    isAiSuperAdmin: r.is_ai_super_admin,
    isRootOwner: r.is_root_owner,
    capabilities: Array.isArray(r.capabilities) ? (r.capabilities as string[]) : [],
    dailyUsdCap: Number(r.daily_usd_cap),
    monthlyUsdCap: Number(r.monthly_usd_cap),
    allowHaiku: r.allow_haiku,
    allowSonnet: r.allow_sonnet,
    allowExtendedThinkingVision: r.allow_extended_thinking_vision,
    canApproveSupervisedWork: r.can_approve_supervised_work,
    supervisorEmail: r.supervisor_email,
    fallbackSupervisorEmail: r.fallback_supervisor_email,
    signoffGates: Array.isArray(r.signoff_gates)
      ? (r.signoff_gates as string[])
      : [],
  };
}

function createDbPolicyStore(): AiPolicyStore {
  return {
    async findByEmail(email: string) {
      const db = getAiDb();
      const [r] = await db
        .select()
        .from(ai_actor_policies)
        .where(eq(ai_actor_policies.email, normalizeEmail(email)))
        .limit(1);
      return r ? rowFromDb(r) : null;
    },
    async bindUserIdIfNull(email: string, userId: string) {
      const db = getAiDb();
      const updated = await db
        .update(ai_actor_policies)
        .set({ user_id: userId, updated_at: new Date() })
        .where(eq(ai_actor_policies.email, normalizeEmail(email)))
        .returning({ id: ai_actor_policies.id });
      return updated.length > 0;
    },
  };
}

async function requireAiAdmin() {
  const session = await getPimSession();
  if (!session?.email) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    } as const;
  }
  if (isHardDeniedAiEmail(session.email)) {
    return {
      error: NextResponse.json(
        { error: "Forbidden", code: "AI_FORBIDDEN_EXTERNAL" },
        { status: 403 },
      ),
    } as const;
  }
  let userId = normalizeEmail(session.email);
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id) userId = user.id;
  } catch {
    // fall back to email-as-id for resolve only; bind skips invalid uuid
  }
  const store = createDbPolicyStore();
  const actor = await resolveAiActorContext(
    { id: userId, email: session.email },
    store,
  );
  if (!actor.isAiSuperAdmin && !actor.isRootOwner) {
    return {
      error: NextResponse.json(
        { error: "Forbidden", code: "AI_ADMIN_REQUIRED" },
        { status: 403 },
      ),
    } as const;
  }
  return { actor, store, session } as const;
}

export async function GET() {
  const gate = await requireAiAdmin();
  if ("error" in gate) return gate.error;

  try {
    const db = getAiDb();
    const rows = await db.select().from(ai_actor_policies);
    const policies = rows
      .map(rowFromDb)
      .filter((p) => !isHardDeniedAiEmail(p.email));
    return NextResponse.json({
      mode: getAiCopilotMode(),
      policies,
      seedTemplates: POLICY_SEED_TEMPLATES,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "AI policy store unavailable",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  }
}

export async function PATCH(request: Request) {
  const gate = await requireAiAdmin();
  if ("error" in gate) return gate.error;
  const { actor } = gate;

  let body: { email?: string; patch?: PolicyPatch };
  try {
    body = (await request.json()) as { email?: string; patch?: PolicyPatch };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const targetEmail = normalizeEmail(body.email);
  if (!targetEmail || !body.patch) {
    return NextResponse.json(
      { error: "email and patch required" },
      { status: 400 },
    );
  }

  try {
    const store = createDbPolicyStore();
    const existing = await store.findByEmail(targetEmail);
    const validated = validatePolicyMutation({
      actor,
      targetEmail,
      patch: body.patch,
      existing,
    });
    if (!validated.ok) {
      const status =
        validated.code === "AI_FORBIDDEN_EXTERNAL" ||
        validated.code === "FORBIDDEN" ||
        validated.code === "ROOT_CAPABILITY_LOCKED"
          ? 403
          : 422;
      return NextResponse.json(
        { error: validated.detail, code: validated.code },
        { status },
      );
    }

    const db = getAiDb();
    const n = validated.normalized;
    const values = {
      email: n.email,
      display_name: existing?.displayName ?? null,
      is_enabled: n.isEnabled ?? existing?.isEnabled ?? false,
      is_ai_super_admin:
        n.isAiSuperAdmin ?? existing?.isAiSuperAdmin ?? false,
      is_root_owner: actor.isRootOwner
        ? (n.isRootOwner ?? existing?.isRootOwner ?? false)
        : (existing?.isRootOwner ?? false),
      capabilities: n.capabilities,
      daily_usd_cap: String(n.dailyUsdCap ?? existing?.dailyUsdCap ?? 2),
      monthly_usd_cap: String(n.monthlyUsdCap ?? existing?.monthlyUsdCap ?? 40),
      allow_haiku: n.allowHaiku ?? existing?.allowHaiku ?? true,
      allow_sonnet: n.allowSonnet ?? existing?.allowSonnet ?? false,
      allow_extended_thinking_vision:
        n.allowExtendedThinkingVision ??
        existing?.allowExtendedThinkingVision ??
        false,
      can_approve_supervised_work:
        n.canApproveSupervisedWork ??
        existing?.canApproveSupervisedWork ??
        false,
      supervisor_email:
        n.supervisorEmail === undefined
          ? existing?.supervisorEmail ?? null
          : n.supervisorEmail,
      fallback_supervisor_email:
        n.fallbackSupervisorEmail === undefined
          ? existing?.fallbackSupervisorEmail ?? null
          : n.fallbackSupervisorEmail,
      signoff_gates:
        n.signoffGates ??
        existing?.signoffGates ??
        [
          "signoff.public_marketing_and_print",
          "signoff.digital_flipbook_publish",
          "signoff.external_customer_comms_and_quotes",
          "signoff.sensitive_pricing_or_terms",
        ],
      last_preset: n.lastPreset ?? null,
      updated_at: new Date(),
      updated_by_user_id: actor.userId,
    };

    const [saved] = await db
      .insert(ai_actor_policies)
      .values(values)
      .onConflictDoUpdate({
        target: ai_actor_policies.email,
        set: values,
      })
      .returning();

    return NextResponse.json({ ok: true, policy: rowFromDb(saved) });
  } catch (err) {
    return NextResponse.json(
      {
        error: "AI policy store unavailable",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  }
}
