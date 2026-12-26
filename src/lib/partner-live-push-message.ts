/**
 * Shared (client-safe) denial copy when a partner session targets live www.
 * Partner handoff check-ins are staging-only; live production pushes need a
 * verified login on the live-push allowlist (see `live-push-trust.ts`).
 */
export const PARTNER_LIVE_PUSH_DENIED_MESSAGE =
  "Live production pushes require signing in with your Hub account; partner check-in sessions are limited to Staging (ccpatiodev2).";
