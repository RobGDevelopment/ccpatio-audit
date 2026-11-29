/**
 * QuickBooks connection panel for Mission Control.
 * Uses the active QBO_ENVIRONMENT token row only (production => id=true).
 * Never reports "Expired" merely because the 60-minute access_token passed expires_at
 * when a valid refresh_token is present; transparently refreshes on status read.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  getQboEnvironment,
  getQboTokenId,
  type QboEnvironment,
} from "@/server/integrations/qbo/client";
import { getSanitizedQboConfig, stripEnvQuotes } from "@/server/integrations/qbo/oauth";
import {
  proactivelyRefreshQboToken,
  QboAuthError,
  QboRefreshError,
  QBO_EXPIRY_SKEW_MS,
} from "@/server/integrations/qbo/token-refresh";
import { qbo_auth_tokens } from "@/server/db/schema";

export type QboConnectionStatus = "Connected" | "Expired" | "Disconnected";

export type QboConnectionPanel = {
  environment: QboEnvironment;
  status: QboConnectionStatus;
  realmId: string | null;
  expiresAt: string | null;
  hasRefreshToken: boolean;
  reconnectPath: "/api/auth/qbo/connect";
};

export function deriveQboConnectionStatus(input: {
  hasRefreshToken: boolean;
  expiresAt: Date | null;
  now?: Date;
  refreshFailed?: boolean;
}): QboConnectionStatus {
  if (!input.hasRefreshToken) return "Disconnected";
  if (input.refreshFailed === true) return "Expired";
  return "Connected";
}

export async function readQboConnectionPanel(
  now: Date = new Date(),
): Promise<QboConnectionPanel> {
  const environment = getQboEnvironment();
  const targetId = getQboTokenId(environment);
  const db = getDb();
  const [row] = await db
    .select({
      realmId: qbo_auth_tokens.realm_id,
      expiresAt: qbo_auth_tokens.expires_at,
      refreshToken: qbo_auth_tokens.refresh_token,
    })
    .from(qbo_auth_tokens)
    .where(eq(qbo_auth_tokens.id, targetId))
    .limit(1);

  const cleanRefresh = stripEnvQuotes(row?.refreshToken ?? undefined);
  const hasRefreshToken = Boolean(cleanRefresh && cleanRefresh.length > 0);
  let expiresAt = row?.expiresAt ?? null;
  const realmId =
    typeof row?.realmId === "string" && stripEnvQuotes(row.realmId)
      ? stripEnvQuotes(row.realmId)
      : null;

  let refreshFailed = false;
  if (
    hasRefreshToken &&
    expiresAt &&
    expiresAt.getTime() - now.getTime() <= QBO_EXPIRY_SKEW_MS
  ) {
    const cfg = getSanitizedQboConfig(process.env);
    if (cfg.clientId && cfg.clientSecret) {
      try {
        const refreshed = await proactivelyRefreshQboToken({
          withinMs: QBO_EXPIRY_SKEW_MS,
        });
        expiresAt = refreshed.row.expires_at ?? expiresAt;
      } catch (err) {
        if (err instanceof QboRefreshError || err instanceof QboAuthError) {
          refreshFailed = true;
        }
      }
    }
  }

  return {
    environment,
    status: deriveQboConnectionStatus({
      hasRefreshToken,
      expiresAt,
      now,
      refreshFailed,
    }),
    realmId,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    hasRefreshToken,
    reconnectPath: "/api/auth/qbo/connect",
  };
}
