/**
 * Hub staff roles for GHL OTP auth + Liz RBAC (PR #41 / #48).
 */

export const HUB_STAFF_ROLES = ["exec_admin", "cad_studio", "showroom_cs"] as const;
export type HubStaffRole = (typeof HUB_STAFF_ROLES)[number];

export const HUB_STAFF_ROLE_LABELS: Record<HubStaffRole, string> = {
  exec_admin: "Exec Admin",
  cad_studio: "CAD Studio",
  showroom_cs: "Showroom / CS",
};

/** Canonical GHL location for CC Patio Hub staff roster. */
export const CCPATIO_GHL_LOCATION_ID = "5N8TZzI6eW96vKo0ffED";

/** Rob + Mia bootstrap exec admins (always seeded). */
export const HUB_STAFF_BOOTSTRAP_EXEC_ADMINS = [
  { email: "rjg.cal@gmail.com", displayName: "Rob" },
  { email: "mia@ccpatio.com", displayName: "Mia" },
] as const;

/**
 * Catalog approvers who must exist on the Staff Sign-In roster (Kian is already
 * GHL-synced; John and Yardi are PrimeView and not GHL users). Insert-only with
 * the lowest Hub role: seeding never changes an existing row or role, and
 * approval rights come from the approver email list, not from the Hub role.
 */
export const HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS = [
  { email: "kian@ccpatio.com", displayName: "Kian" },
  { email: "johns@primeview.com", displayName: "John (PrimeView)" },
  { email: "yardi@primeview.com", displayName: "Yardi (PrimeView)" },
] as const;

/** Cookie-independent staff identity header (iPhone Safari / LeadConnector WebView). */
export const STAFF_TOKEN_HEADER = "x-ccpatio-staff-token";

export function normalizeStaffEmail(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (!trimmed || !trimmed.includes("@")) return null;
  if (/\{\{[^}]*\}\}/.test(trimmed)) return null;
  return trimmed;
}

export function isHubStaffRole(value: unknown): value is HubStaffRole {
  return typeof value === "string" && (HUB_STAFF_ROLES as readonly string[]).includes(value);
}

export function mapGhlUserRoleToHubRole(ghlRole: unknown): HubStaffRole {
  const raw = String(ghlRole ?? "")
    .trim()
    .toLowerCase();
  if (raw === "admin" || raw === "owner" || raw === "agency") return "exec_admin";
  if (raw === "user" || raw === "account") return "showroom_cs";
  return "showroom_cs";
}

export function staffRoleCanManageRoster(role: HubStaffRole | null | undefined): boolean {
  return role === "exec_admin";
}

export function staffRoleCanAcceptSentinel(role: HubStaffRole | null | undefined): boolean {
  return role === "exec_admin" || role === "cad_studio" || role === "showroom_cs";
}
