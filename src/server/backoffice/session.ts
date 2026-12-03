import { createClient } from "@/utils/supabase/server";
import { evaluateBackofficeAccess } from "@/server/backoffice/access";
import type { BackofficeAccessDecision } from "@/server/backoffice/types";

export type BackofficeSessionProbe = {
  decision: BackofficeAccessDecision;
  userId: string | null;
  factors: Array<{ id: string; status: string; factor_type: string }>;
};

/**
 * Resolve Supabase user + MFA AAL + TOTP factor enrollment for backoffice gates.
 */
export async function probeBackofficeSession(options?: {
  requireAal2?: boolean;
}): Promise<BackofficeSessionProbe> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return {
        userId: null,
        factors: [],
        decision: evaluateBackofficeAccess({
          email: null,
          aal: null,
          hasTotpFactor: false,
          requireAal2: options?.requireAal2,
        }),
      };
    }

    const { data: aalData } =
      await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const current = (aalData?.currentLevel ?? "aal1") as "aal1" | "aal2";

    const { data: factorsData } = await supabase.auth.mfa.listFactors();
    const all = [
      ...(factorsData?.totp ?? []).map((f) => ({
        id: f.id,
        status: f.status,
        factor_type: "totp",
      })),
      ...(factorsData?.phone ?? []).map((f) => ({
        id: f.id,
        status: f.status,
        factor_type: "phone",
      })),
    ];
    const hasTotpFactor = (factorsData?.totp ?? []).some(
      (f) => f.status === "verified" || f.status === "unverified",
    );

    return {
      userId: user.id,
      factors: all,
      decision: evaluateBackofficeAccess({
        email: user.email,
        aal: current,
        hasTotpFactor,
        requireAal2: options?.requireAal2,
      }),
    };
  } catch {
    return {
      userId: null,
      factors: [],
      decision: evaluateBackofficeAccess({
        email: null,
        aal: null,
        hasTotpFactor: false,
        requireAal2: options?.requireAal2,
      }),
    };
  }
}
