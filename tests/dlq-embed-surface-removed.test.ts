import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isOwnerSuperAdminSession,
  readBackofficeNotificationsAndDlq,
} from "@/server/alerts/dlq-readonly";
import { dlq_events, hub_notifications } from "@/server/db/schema";

const ROOT = process.cwd();

const { probeBackofficeSessionMock, redirectMock } = vi.hoisted(() => ({
  probeBackofficeSessionMock: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("@/server/backoffice/session", () => ({
  probeBackofficeSession: probeBackofficeSessionMock,
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("PR-02 DLQ embed surface removal + SuperAdmin read-only governance", () => {
  it("static grep: ZERO references to DLQ actions anywhere under src/app/embed/", () => {
    const embedDir = path.join(ROOT, "src/app/embed");
    const forbiddenPattern =
      /retryDlqEventAction|archiveOpenDlqEventsAction|listOpenDlqEventsAction|resolveDlqEventAction/;
    const hits: string[] = [];

    for (const file of walkFiles(embedDir)) {
      const content = fs.readFileSync(file, "utf8");
      if (forbiddenPattern.test(content)) {
        hits.push(path.relative(ROOT, file));
      }
    }
    expect(hits).toEqual([]);
  });

  it("backoffice notifications page & read model expose ZERO retry/archive/redrive actions", () => {
    const pageSrc = fs.readFileSync(
      path.join(ROOT, "src/app/backoffice/notifications/page.tsx"),
      "utf8",
    );
    const readonlySrc = fs.readFileSync(
      path.join(ROOT, "src/server/alerts/dlq-readonly.ts"),
      "utf8",
    );

    expect(pageSrc).not.toMatch(/<button\b|<form\b/i);
    expect(pageSrc).not.toMatch(/\/api\/admin\/redrive|inngest\.send/);
    expect(readonlySrc).not.toMatch(/\/api\/admin\/redrive|inngest\.send|\.update\(|\.delete\(/);
    expect(readonlySrc).toContain("TODO(PR-08): migrate to shared isSuperAdmin");
    expect(pageSrc).toContain("TODO(PR-08): migrate to shared isSuperAdmin");
  });

  it("owner SuperAdmin gate denies non-SuperAdmin, partners, IT_Admin, and production god-mode", () => {
    // Denied
    expect(isOwnerSuperAdminSession(null)).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "", role: "SuperAdmin" })).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "mia@ccpatio.com", role: "user" })).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "mia@ccpatio.com", role: "SuperAdmin" })).toBe(false);
    expect(
      isOwnerSuperAdminSession({ email: "johns@primeview.com", role: "partner_ecommerce" }),
    ).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "it@ccpatio.com", role: "IT_Admin" })).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "rjg.cal@gmail.com", role: "IT_Admin" })).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "rjg.cal@gmail.com", role: "Admin" })).toBe(false);
    expect(isOwnerSuperAdminSession({ email: "rjg.cal@gmail.com", role: "user" })).toBe(false);
    expect(
      isOwnerSuperAdminSession(
        { email: "godmode@ccpatio.com", role: "SuperAdmin" },
        { NODE_ENV: "production" },
      ),
    ).toBe(false);

    // Allowed
    expect(
      isOwnerSuperAdminSession(
        { email: "rjg.cal@gmail.com", role: "SuperAdmin" },
        { NODE_ENV: "production" },
      ),
    ).toBe(true);
    expect(
      isOwnerSuperAdminSession(
        { email: "rob@ccpatio.com", role: "SuperAdmin" },
        { NODE_ENV: "production" },
      ),
    ).toBe(true);
    expect(
      isOwnerSuperAdminSession(
        { email: "godmode@ccpatio.com", role: "SuperAdmin" },
        { NODE_ENV: "test" },
      ),
    ).toBe(true);
  });

  it("readBackofficeNotificationsAndDlq returns 403 for non-SuperAdmin and redacts excerpts for SuperAdmin", async () => {
    const denied = await readBackofficeNotificationsAndDlq({
      email: "mia@ccpatio.com",
      role: "user",
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.status).toBe(403);
    }

    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE "dlq_events" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
          "run_id" text NOT NULL UNIQUE,
          "function_id" text NOT NULL,
          "event_id" text,
          "event_name" text NOT NULL,
          "error_name" text,
          "error_message" text NOT NULL,
          "error_stack" text,
          "original_event" jsonb NOT NULL,
          "alert_sent" boolean DEFAULT false NOT NULL,
          "status" text DEFAULT 'open' NOT NULL,
          "created_at" timestamptz DEFAULT now() NOT NULL,
          "updated_at" timestamptz DEFAULT now() NOT NULL
        );
      `);
      const migration0090 = fs.readFileSync(
        path.join(
          ROOT,
          "src/server/db/migrations/0090_hub_notifications_and_alert_retry.sql",
        ),
        "utf8",
      );
      await pg.exec(migration0090.replace(/-->\s*statement-breakpoint/g, ""));
      const db = drizzle(pg);

      await db.insert(dlq_events).values({
        run_id: "run-redact-1",
        function_id: "process-woocommerce-order",
        event_name: "woo.order.validated",
        error_message: "Failed with Bearer secretToken123 for jane@customer.com",
        original_event: {
          access_token: "live-secret",
          email: "jane@customer.com",
          orderId: 555,
        },
        alert_sent: false,
        alert_attempts: 2,
        alert_last_error: "Resend failed (500): api_key=re_live_secret",
      });
      await db.insert(hub_notifications).values({
        source: "dlq",
        source_key: "dlq:run-redact-1",
        severity: "critical",
        title: "DLQ failure: process-woocommerce-order",
        body: "Failed for jane@customer.com with card 4111 2222 3333 4444",
      });

      const allowed = await readBackofficeNotificationsAndDlq(
        { email: "rjg.cal@gmail.com", role: "SuperAdmin" },
        { db: db as never, env: { NODE_ENV: "production" } },
      );

      expect(allowed.ok).toBe(true);
      if (allowed.ok) {
        expect(allowed.notifications).toHaveLength(1);
        expect(allowed.notifications[0]?.body).not.toContain("jane@customer.com");
        expect(allowed.notifications[0]?.body).not.toContain("4111 2222 3333 4444");

        expect(allowed.dlqEvents).toHaveLength(1);
        expect(allowed.dlqEvents[0]?.errorMessage).not.toContain("secretToken123");
        expect(allowed.dlqEvents[0]?.errorMessage).not.toContain("jane@customer.com");
        expect(allowed.dlqEvents[0]?.payloadExcerpt).not.toContain("live-secret");
        expect(allowed.dlqEvents[0]?.payloadExcerpt).not.toContain("jane@customer.com");
        expect(allowed.dlqEvents[0]?.alertLastError).not.toContain("re_live_secret");
      }
    } finally {
      await pg.close();
    }
  });

  it("BackofficeNotificationsPage redirects unauthenticated users and renders 403 for non-SuperAdmin", async () => {
    const { default: BackofficeNotificationsPage } = await import(
      "@/app/backoffice/notifications/page"
    );

    probeBackofficeSessionMock.mockResolvedValueOnce({
      userId: null,
      factors: [],
      decision: {
        allowed: false,
        reason: "unauthenticated",
        email: null,
        aal: null,
        hasTotpFactor: false,
      },
    });
    await expect(BackofficeNotificationsPage()).rejects.toThrow(
      "NEXT_REDIRECT:/?next=/backoffice/notifications",
    );

    probeBackofficeSessionMock.mockResolvedValueOnce({
      userId: "user-non-owner",
      factors: [],
      decision: {
        allowed: false,
        reason: "email_denied",
        email: "mia@ccpatio.com",
        aal: "aal2",
        hasTotpFactor: true,
      },
    });
    const el = await BackofficeNotificationsPage();
    expect(JSON.stringify(el)).toContain("Backoffice access is restricted.");
    expect(JSON.stringify(el)).not.toContain("dlq-readonly-section");
  });

  it("GOVERNANCE.md Rule 4 carries the PR-02 read-only DLQ amendment and 0090 enables RLS", () => {
    const governance = fs.readFileSync(path.join(ROOT, "GOVERNANCE.md"), "utf8");
    expect(governance).toContain(
      "DLQ status is visible read-only to owner SuperAdmin accounts in the back office. No portal may retry, archive or redrive DLQ events; fixes replay only through the owning lane's idempotent key.",
    );

    const migration0090 = fs.readFileSync(
      path.join(
        ROOT,
        "src/server/db/migrations/0090_hub_notifications_and_alert_retry.sql",
      ),
      "utf8",
    );
    expect(migration0090).toContain("ALTER TABLE hub_notifications ENABLE ROW LEVEL SECURITY;");
    expect(migration0090).toContain("hub_notifications_source_key_uidx");
  });
});
