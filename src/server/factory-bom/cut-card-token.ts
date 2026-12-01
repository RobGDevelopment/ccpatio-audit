import crypto from "crypto";
import {
  canActivate,
  loadOperatorCapabilities,
  type OperatorCapabilitiesPolicy,
} from "@/server/ecommerce/operator-capabilities";
import type { SourceAccuracy } from "@/lib/intake/glb-mesh-inspect";

const getSecret = () => process.env.SUPABASE_JWT_SECRET || "default_development_secret_key";

export type CutCardAccuracySummary = {
  exact_cad: number;
  glb_mesh_estimate: number;
};

export type CutCardTokenPayload = {
  jobId: string;
  globalSku: string;
  /** Optional Phase G4 accuracy rollup for staged cut-card display. */
  sourceAccuracySummary?: CutCardAccuracySummary;
};

export function createCutCardToken(payload: CutCardTokenPayload): string {
  const data: CutCardTokenPayload = {
    jobId: payload.jobId,
    globalSku: payload.globalSku,
  };
  if (payload.sourceAccuracySummary) {
    data.sourceAccuracySummary = {
      exact_cad: payload.sourceAccuracySummary.exact_cad,
      glb_mesh_estimate: payload.sourceAccuracySummary.glb_mesh_estimate,
    };
  }
  const dataB64 = Buffer.from(JSON.stringify(data)).toString("base64url");
  const signature = crypto.createHmac("sha256", getSecret()).update(dataB64).digest("base64url");
  return `${dataB64}.${signature}`;
}

export function verifyCutCardToken(token: string): CutCardTokenPayload | null {
  try {
    const [dataB64, signature] = token.split(".");
    if (!dataB64 || !signature) return null;

    const expectedSignature = crypto.createHmac("sha256", getSecret()).update(dataB64).digest("base64url");
    if (crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
      const parsed = JSON.parse(Buffer.from(dataB64, "base64url").toString("utf8")) as CutCardTokenPayload;
      if (!parsed?.jobId || !parsed?.globalSku) return null;
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fail-closed gate for cut-list / shop build-plan *generation*.
 * Never flips ledger / DOWNSTREAM_MUTATIONS modes.
 */
export function assertCadCutListGenerationAllowed(
  policy?: OperatorCapabilitiesPolicy,
): { ok: true } | { ok: false; reason: string } {
  return canActivate("cad_cut_list_and_build_plan", policy);
}

export async function loadCadCutListGenerationGate(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  const policy = await loadOperatorCapabilities();
  return assertCadCutListGenerationAllowed(policy);
}

export function formatAccuracySummary(
  summary: CutCardAccuracySummary | null | undefined,
): string {
  if (!summary) return "Source accuracy not attached to this cut-card token.";
  return `${summary.exact_cad} Exact CAD · ${summary.glb_mesh_estimate} GLB mesh estimate`;
}

export function accuracyBadgeLabel(accuracy: SourceAccuracy): string {
  return accuracy === "exact_cad" ? "Exact CAD" : "GLB mesh estimate";
}
