import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CCPATIO_GHL_LOCATION_ID,
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS,
  HUB_STAFF_ROLES,
  isHubStaffRole,
  mapGhlUserRoleToHubRole,
  normalizeStaffEmail,
  staffRoleCanManageRoster,
} from "@/server/staff/roles";
import {
  generateStaffOtpCode,
  hashStaffOtpCode,
  staffOtpMatches,
  STAFF_OTP_MAX_ATTEMPTS,
  STAFF_OTP_TTL_MS,
  verifyAdminPasskey,
  buildStaffOtpEmailBody,
} from "@/server/staff/otp";
import {
  mintStaffSessionCookie,
  STAFF_SESSION_COOKIE,
  STAFF_SESSION_MAX_AGE_SEC,
  staffSessionCookieAttributeString,
  verifyStaffSessionCookie,
} from "@/server/staff/session-cookie";
import { coreEnvSchema } from "@/env";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("PR #41 — roles & bootstrap", () => {
  it("defines the three Hub staff roles and CC Patio GHL location", () => {
    expect(HUB_STAFF_ROLES).toEqual(["exec_admin", "cad_studio", "showroom_cs"]);
    expect(CCPATIO_GHL_LOCATION_ID).toBe("5N8TZzI6eW96vKo0ffED");
    expect(isHubStaffRole("exec_admin")).toBe(true);
    expect(isHubStaffRole("hacker")).toBe(false);
  });

  it("seeds Rob + Mia as bootstrap exec_admin emails", () => {
    const emails = HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((s) => s.email);
    expect(emails).toContain("rjg.cal@gmail.com");
    expect(emails).toContain("mia@ccpatio.com");
    expect(staffRoleCanManageRoster("exec_admin")).toBe(true);
    expect(staffRoleCanManageRoster("showroom_cs")).toBe(false);
  });

  it("maps GHL admin → exec_admin and normalizes emails", () => {
    expect(mapGhlUserRoleToHubRole("admin")).toBe("exec_admin");
    expect(mapGhlUserRoleToHubRole("user")).toBe("showroom_cs");
    expect(normalizeStaffEmail("  Mia@CCPatio.com ")).toBe("mia@ccpatio.com");
    expect(normalizeStaffEmail("{{user.email}}")).toBeNull();
  });
});

describe("PR #41 — OTP + Admin Passkey", () => {
  it("hashes 6-digit OTP and matches timing-safe", () => {
    const code = generateStaffOtpCode();
    expect(code).toMatch(/^\d{6}$/);
    const hash = hashStaffOtpCode(code);
    expect(hash).toHaveLength(64);
    expect(staffOtpMatches(code, hash)).toBe(true);
    expect(staffOtpMatches("000000", hash)).toBe(code === "000000");
    expect(STAFF_OTP_MAX_ATTEMPTS).toBe(5);
    expect(STAFF_OTP_TTL_MS).toBe(10 * 60 * 1000);
  });

  it("builds GHL email body without leaking into subject oddly", () => {
    const mail = buildStaffOtpEmailBody({ displayName: "Mia", code: "123456" });
    expect(mail.subject).toMatch(/verification code/i);
    expect(mail.html).toContain("123456");
    expect(mail.text).toContain("123456");
  });

  it("verifies Admin Passkey against embed secret", () => {
    expect(verifyAdminPasskey("secret-abc", "secret-abc")).toBe(true);
    expect(verifyAdminPasskey("wrong", "secret-abc")).toBe(false);
    expect(verifyAdminPasskey("", "secret-abc")).toBe(false);
  });
});

describe("PR #41 — CHIPS staff session cookie", () => {
  it("mints and verifies a 30-day Partitioned cookie payload", async () => {
    process.env.PIM_SESSION_SECRET =
      process.env.PIM_SESSION_SECRET || "pr41-test-pim-session-secret-value";
    const cookie = await mintStaffSessionCookie({
      staffId: "00000000-0000-4000-8000-000000000001",
      email: "mia@ccpatio.com",
      displayName: "Mia",
      role: "exec_admin",
    });
    const claims = await verifyStaffSessionCookie(cookie);
    expect(claims?.email).toBe("mia@ccpatio.com");
    expect(claims?.role).toBe("exec_admin");
    expect(claims?.displayName).toBe("Mia");
    expect(STAFF_SESSION_MAX_AGE_SEC).toBe(60 * 60 * 24 * 30);

    const attrs = staffSessionCookieAttributeString();
    expect(attrs).toContain(STAFF_SESSION_COOKIE);
    expect(attrs).toContain("HttpOnly");
    expect(attrs).toContain("Secure");
    expect(attrs).toContain("SameSite=None");
    expect(attrs).toContain("Partitioned");
  });
});

describe("PR #41 — schema / migration / package contracts", () => {
  it("ships 0085 parity + 0086 staff/sentinel/liz SQL", () => {
    const m85 = read("src/server/db/migrations/0085_local_0084_parity.sql");
    expect(m85).toContain("is_active");
    expect(m85).toContain("storefront_disclaimer_html");
    expect(m85).toContain("storefront_install_pdf_url");
    expect(m85).toContain("storefront_faqs_json");

    const m86 = read("src/server/db/migrations/0086_sentinel_staff_and_liz.sql");
    for (const table of [
      "hub_staff_members",
      "hub_staff_otp_challenges",
      "sentinel_scan_runs",
      "sentinel_issues",
      "sentinel_suppressions",
      "family_comments",
      "liz_audit_events",
    ]) {
      expect(m86).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(m86).toContain("sentinel_suppressions_active_uidx");
    expect(m86).toContain("WHERE revoked_at IS NULL");
    expect(m86).toContain("mia@ccpatio.com");
    expect(m86).toContain("rjg.cal@gmail.com");
  });

  it("declares Drizzle tables for staff/sentinel/liz", () => {
    const schema = read("src/server/db/schema.ts");
    expect(schema).toContain('"hub_staff_members"');
    expect(schema).toContain('"sentinel_issues"');
    expect(schema).toContain('"liz_audit_events"');
    expect(schema).toContain("smallint");
  });

  it("moves sharp into production dependencies", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.dependencies.sharp).toMatch(/\^0\.34/);
    expect(pkg.devDependencies.sharp).toBeUndefined();
  });

  it("exposes optional vision model / Liz env without requiring the key", () => {
    const parsed = coreEnvSchema.parse({
      POSTGRES_URL: "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
    });
    expect(parsed.GOOGLE_GENERATIVE_AI_API_KEY).toBeUndefined();
    expect(parsed.LIZ_MODEL).toBeUndefined();

    const withLiz = coreEnvSchema.parse({
      POSTGRES_URL: "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
      GOOGLE_GENERATIVE_AI_API_KEY: "test-key",
      LIZ_MODEL: "gemini-2.5-flash", // hygiene-allow
    });
    expect(withLiz.GOOGLE_GENERATIVE_AI_API_KEY).toBe("test-key");
    expect(withLiz.LIZ_MODEL).toBe("gemini-2.5-flash"); // hygiene-allow
  });

  it("wires staff API routes + Staff Identity pill next to Stack Health", () => {
    const routes = [
      "src/app/api/auth/staff/session/route.ts",
      "src/app/api/auth/staff/request-otp/route.ts",
      "src/app/api/auth/staff/verify-otp/route.ts",
      "src/app/api/auth/staff/sync-ghl-users/route.ts",
      "src/app/api/auth/staff/members/route.ts",
      "src/app/api/auth/staff/logout/route.ts",
    ];
    for (const rel of routes) {
      expect(fs.existsSync(path.join(root, rel))).toBe(true);
    }
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("StaffIdentityPill");
    expect(portal).toContain("Stack Health");
    const pill = read(
      "src/app/embed/admin/master-catalog/ecommerce/StaffIdentityPill.tsx",
    );
    expect(pill).toContain("Admin Passkey");
    expect(pill).toContain("Staff &amp; Roles");
    expect(pill).toContain('data-testid="staff-identity-pill"');
    const cookie = read("src/server/staff/session-cookie.ts");
    expect(cookie).toContain('ccpatio_staff_session');
    expect(cookie).toContain("Partitioned");
  });
});
