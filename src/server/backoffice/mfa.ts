/**
 * Backoffice TOTP helpers.
 *
 * Supabase `listFactors().totp` only returns verified factors. Unverified
 * enrollments remain on the user and block re-enroll with the same
 * friendlyName (HTTP 422). Cleanup must inspect `data.all`.
 */

export const BACKOFFICE_TOTP_FRIENDLY_NAME = "CC Patio Backoffice";

export type BackofficeMfaFactor = {
  id: string;
  status: string;
  factor_type?: string | null;
  friendly_name?: string | null;
};

/**
 * Select unverified TOTP factors that must be removed before a fresh enroll.
 * Includes factors named `friendlyName` ("CC Patio Backoffice") and any other
 * unverified TOTP row — `listFactors().totp` hides these, but `data.all` does not.
 */
export function selectUnverifiedTotpFactorsToUnenroll(
  allFactors: BackofficeMfaFactor[],
  friendlyName: string = BACKOFFICE_TOTP_FRIENDLY_NAME,
): BackofficeMfaFactor[] {
  const unverifiedTotp = allFactors.filter((factor) => {
    const type = (factor.factor_type ?? "totp").toLowerCase();
    return type === "totp" && factor.status === "unverified";
  });
  // Stable order: institutional friendlyName first, then remaining unverified TOTP.
  return [
    ...unverifiedTotp.filter((f) => f.friendly_name === friendlyName),
    ...unverifiedTotp.filter((f) => f.friendly_name !== friendlyName),
  ];
}

type ListFactorsResult = {
  data: { all?: BackofficeMfaFactor[] | null } | null;
  error: { message: string } | null;
};

type UnenrollResult = {
  error: { message: string } | null;
};

/**
 * Inspect `listFactors().data.all`, unenroll stale unverified TOTP factors,
 * then return the ids removed so callers can re-enroll cleanly.
 */
export async function clearUnverifiedTotpFactorsBeforeEnroll(mfa: {
  listFactors: () => Promise<ListFactorsResult>;
  unenroll: (args: { factorId: string }) => Promise<UnenrollResult>;
}): Promise<{ ok: boolean; unenrolledIds: string[]; error?: string }> {
  const listed = await mfa.listFactors();
  if (listed.error) {
    return { ok: false, unenrolledIds: [], error: listed.error.message };
  }

  const stale = selectUnverifiedTotpFactorsToUnenroll(listed.data?.all ?? []);
  const unenrolledIds: string[] = [];

  for (const factor of stale) {
    const { error } = await mfa.unenroll({ factorId: factor.id });
    if (error) {
      return {
        ok: false,
        unenrolledIds,
        error: error.message,
      };
    }
    unenrolledIds.push(factor.id);
  }

  return { ok: true, unenrolledIds };
}
