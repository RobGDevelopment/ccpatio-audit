"use server";

import { createClient } from "@/utils/supabase/server";
import { isBackofficeAllowedEmail } from "@/server/backoffice/access";

async function assertRobPrincipal() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isBackofficeAllowedEmail(user.email)) {
    throw new Error("Backoffice MFA is restricted to the institutional principal.");
  }
  return supabase;
}

export async function listBackofficeTotpFactorsAction(): Promise<{
  ok: boolean;
  factors: Array<{ id: string; status: string; friendlyName: string | null }>;
  error?: string;
}> {
  try {
    const supabase = await assertRobPrincipal();
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) return { ok: false, factors: [], error: error.message };
    const factors = (data?.totp ?? []).map((f) => ({
      id: f.id,
      status: f.status,
      friendlyName: f.friendly_name ?? null,
    }));
    return { ok: true, factors };
  } catch (err) {
    return {
      ok: false,
      factors: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function enrollBackofficeTotpAction(): Promise<{
  ok: boolean;
  factorId?: string;
  qrCode?: string;
  secret?: string;
  error?: string;
}> {
  try {
    const supabase = await assertRobPrincipal();
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "CC Patio Backoffice",
    });
    if (error || !data) {
      return { ok: false, error: error?.message ?? "enroll_failed" };
    }
    return {
      ok: true,
      factorId: data.id,
      qrCode: data.totp.qr_code,
      secret: data.totp.secret,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function challengeBackofficeTotpAction(factorId: string): Promise<{
  ok: boolean;
  challengeId?: string;
  error?: string;
}> {
  try {
    const supabase = await assertRobPrincipal();
    const { data, error } = await supabase.auth.mfa.challenge({ factorId });
    if (error || !data) {
      return { ok: false, error: error?.message ?? "challenge_failed" };
    }
    return { ok: true, challengeId: data.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function verifyBackofficeTotpAction(input: {
  factorId: string;
  challengeId: string;
  code: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await assertRobPrincipal();
    const { error } = await supabase.auth.mfa.verify({
      factorId: input.factorId,
      challengeId: input.challengeId,
      code: input.code.trim(),
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
