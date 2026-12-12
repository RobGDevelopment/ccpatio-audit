/**
 * Idempotent Hub staff bootstrap seed (Rob + Mia → exec_admin).
 * Safe to call from API routes and migration follow-ups.
 */

export { ensureBootstrapExecAdmins } from "@/server/staff/ghl-staff-sync";
export { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS } from "@/server/staff/roles";
