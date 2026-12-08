/**
 * GHL iframe Inventory Hold — embedToken must reach resolveHoldActor when
 * third-party cookies are absent (Cookie: '').
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getPimSessionMock = vi.hoisted(() =>
  vi.fn(async (_embedToken?: string | null) => null as null | { email: string; name: string }),
);

const ghlGetMock = vi.hoisted(() => vi.fn());
const insertHoldMock = vi.hoisted(() => vi.fn());
const releaseHoldByIdMock = vi.hoisted(() => vi.fn());
const extendActiveHoldMock = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => undefined,
    getAll: () => [],
  })),
  headers: vi.fn(async () => ({
    get: () => null,
  })),
}));

vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return {
    ...actual,
    getPimSession: getPimSessionMock,
  };
});

vi.mock("@/server/ghl/private-api", () => ({
  asGhlRecord: (value: unknown) =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : null,
  ghlGet: ghlGetMock,
}));

vi.mock("@/server/stock/create-hold", () => ({
  createHold: insertHoldMock,
}));

vi.mock("@/server/stock/release-hold", () => ({
  releaseHoldById: releaseHoldByIdMock,
}));

vi.mock("@/server/stock/extend-hold", () => ({
  extendActiveHold: extendActiveHoldMock,
}));

vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ variantId: 42, lastError: null }],
        }),
      }),
    }),
  }),
}));

vi.mock("@/server/stock/showroom-snapshot", () => ({
  refreshShowroomSnapshotFromKatana: vi.fn(async () => undefined),
}));

import { GHL_EMBED_PRINCIPAL_EMAIL } from "@/lib/pim-audit";
import { mintEmbedSessionToken } from "@/lib/embed-auth";
import { resolveHoldActor } from "@/server/ghl/hold-actor";
import {
  extendShowroomHold,
  placeShowroomHold,
  releaseShowroomHold,
} from "@/app/showroom/actions";

const EMBED_SECRET = "showroom-hold-embed-token-test-secret";
const GHL_USER_ID = "ghl-user-hold-1";
const GHL_USER_EMAIL = "mia@ccpatio.com";

describe("showroom hold embedToken forwarding (no cookies)", () => {
  let validToken: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.GHL_EMBED_SECRET = EMBED_SECRET;
    process.env.GHL_LOCATION_ID = "loc-test";
    validToken = await mintEmbedSessionToken(EMBED_SECRET);

    // Simulate Cookie: '' — session only when the explicit token is forwarded.
    getPimSessionMock.mockImplementation(async (embedToken?: string | null) => {
      if (embedToken === validToken) {
        return { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed" };
      }
      return null;
    });

    ghlGetMock.mockImplementation(async (path: string) => {
      if (path.startsWith("/users/")) {
        return {
          ok: true,
          locationId: "loc-test",
          body: {
            user: {
              id: GHL_USER_ID,
              name: "Mia G",
              email: GHL_USER_EMAIL,
              locationId: "loc-test",
            },
          },
        };
      }
      if (path.startsWith("/opportunities/")) {
        return {
          ok: true,
          locationId: "loc-test",
          body: {
            opportunity: {
              id: "opp-1",
              name: "Test Opportunity",
              contactId: "contact-1",
              status: "open",
              locationId: "loc-test",
            },
          },
        };
      }
      return { ok: false, locationId: "loc-test", body: null };
    });

    insertHoldMock.mockResolvedValue({
      ok: true,
      holdId: "hold-1",
      orderNo: "HOLD-hold-1",
      expiresAt: new Date(Date.now() + 14 * 864e5).toISOString(),
    });
    releaseHoldByIdMock.mockResolvedValue("released");
    extendActiveHoldMock.mockResolvedValue({
      ok: true,
      expiresAt: new Date(Date.now() + 14 * 864e5).toISOString(),
    });
  });

  it("resolveHoldActor succeeds with valid embedToken when cookies are absent", async () => {
    const without = await resolveHoldActor({
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
    });
    expect(without.ok).toBe(false);
    if (!without.ok) expect(without.error).toMatch(/sign in/i);

    const withToken = await resolveHoldActor({
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
      embedToken: validToken,
    });
    expect(withToken.ok).toBe(true);
    if (withToken.ok) {
      expect(withToken.ghlUserId).toBe(GHL_USER_ID);
      expect(withToken.ghlUserName).toMatch(/Mia/i);
    }
    expect(getPimSessionMock).toHaveBeenCalledWith(validToken);
  });

  it("resolveHoldActor rejects an invalid embedToken with no cookies", async () => {
    const result = await resolveHoldActor({
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
      embedToken: "not-a-valid-token",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/sign in/i);
  });

  it("placeShowroomHold / releaseShowroomHold / extendShowroomHold forward embedToken", async () => {
    const placed = await placeShowroomHold({
      variantId: 99,
      sku: "STN-DKT-TEST",
      qty: 1,
      ghlOpportunityId: "opp-1",
      note: "qa",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
      embedToken: validToken,
    });
    expect(placed.ok).toBe(true);
    expect(getPimSessionMock).toHaveBeenCalledWith(validToken);
    expect(insertHoldMock).toHaveBeenCalled();

    getPimSessionMock.mockClear();
    const released = await releaseShowroomHold({
      holdId: "hold-1",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
      embedToken: validToken,
    });
    expect(released.ok).toBe(true);
    expect(getPimSessionMock).toHaveBeenCalledWith(validToken);
    expect(releaseHoldByIdMock).toHaveBeenCalled();

    getPimSessionMock.mockClear();
    const extended = await extendShowroomHold({
      holdId: "hold-1",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
      embedToken: validToken,
    });
    expect(extended.ok).toBe(true);
    if (extended.ok) expect(extended.expiresAt).toBeTruthy();
    expect(getPimSessionMock).toHaveBeenCalledWith(validToken);
    expect(extendActiveHoldMock).toHaveBeenCalled();
  });

  it("place / release / extend fail cleanly when embedToken is missing and cookies are empty", async () => {
    const placed = await placeShowroomHold({
      variantId: 99,
      sku: "STN-DKT-TEST",
      qty: 1,
      ghlOpportunityId: "opp-1",
      note: "qa",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
    });
    expect(placed.ok).toBe(false);
    if (!placed.ok) expect(placed.error).toMatch(/sign in/i);

    const released = await releaseShowroomHold({
      holdId: "hold-1",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
    });
    expect(released.ok).toBe(false);
    if (!released.ok) expect(released.error).toMatch(/sign in/i);

    const extended = await extendShowroomHold({
      holdId: "hold-1",
      ghlUserId: GHL_USER_ID,
      ghlUserEmail: GHL_USER_EMAIL,
    });
    expect(extended.ok).toBe(false);
    if (!extended.ok) expect(extended.error).toMatch(/sign in/i);

    expect(insertHoldMock).not.toHaveBeenCalled();
    expect(releaseHoldByIdMock).not.toHaveBeenCalled();
    expect(extendActiveHoldMock).not.toHaveBeenCalled();
  });
});

describe("DLQ drawer embedToken forwarding (source contract)", () => {
  it("list/resolve/archive/retry DLQ actions accept embedToken via resolvePortalSession", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = process.cwd();
    const actions = readFileSync(
      join(root, "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    const portal = readFileSync(
      join(
        root,
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    const drawer = readFileSync(
      join(
        root,
        "src/app/embed/admin/master-catalog/ecommerce/SystemHealthDrawer.tsx",
      ),
      "utf8",
    );

    expect(actions).toMatch(
      /export async function listOpenDlqEventsAction\(\s*embedToken\?: string \| null/,
    );
    expect(actions).toMatch(
      /export async function resolveDlqEventAction\(\s*id: string,\s*embedToken\?: string \| null/,
    );
    expect(actions).toMatch(
      /export async function archiveOpenDlqEventsAction\(\s*embedToken\?: string \| null/,
    );
    expect(actions).toMatch(/retryDlqEventAction\([\s\S]*embedToken\?: string \| null/);
    expect(portal).toContain("listOpenDlqEventsAction(embedToken)");
    expect(portal).toContain("archiveOpenDlqEventsAction(embedToken)");
    expect(portal).toContain("resolveDlqEventAction(id, embedToken)");
    expect(portal).toContain("retryDlqEventAction(id, { embedToken })");
    expect(drawer).toContain("listOpenDlqEventsAction(embedToken)");
    expect(drawer).toContain("resolveDlqEventAction(");
    expect(drawer).toContain("embedToken");
  });
});
