/**
 * Packet F2 — embed session secret split, forgery guards, admin passkey isolation,
 * and embedToken threading for cookie-blocked (Safari/ITP) GHL iframes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedAuthCookieValue,
  embedCookieIsValid,
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { verifyAdminPasskey } from "@/server/staff/otp";

const { getPimSessionMock, headersMock, supabaseUserMock } = vi.hoisted(() => ({
  getPimSessionMock: vi.fn(),
  headersMock: vi.fn(async () => new Headers()),
  supabaseUserMock: vi.fn(() => null),
}));

vi.mock("next/headers", () => ({
  headers: headersMock,
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: vi.fn() })),
}));
vi.mock("@/utils/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: supabaseUserMock() } }) },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }),
    }),
  })),
}));
vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return { ...actual, getPimSession: getPimSessionMock };
});

const URL_KEY = "f2-test-ghl-url-key-0123456789abcdef";
const PIM_SECRET = "f2-test-dedicated-pim-session-secret";

beforeEach(() => {
  vi.stubEnv("GHL_EMBED_SECRET", URL_KEY);
  vi.stubEnv("PIM_SESSION_SECRET", PIM_SECRET);
  vi.stubEnv("EMBED_ACCEPT_LEGACY_RAW_SESSION", "");
  getPimSessionMock.mockReset();
  getPimSessionMock.mockResolvedValue(null);
  headersMock.mockReset();
  headersMock.mockResolvedValue(new Headers());
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("P0-6: raw GHL_EMBED_SECRET cannot forge session tokens/cookies", () => {
  it("verify set excludes the raw URL key by default", () => {
    const secrets = getEmbedSessionVerifySecrets();
    expect(secrets).toContain(PIM_SECRET);
    expect(secrets).not.toContain(URL_KEY);
    expect(getEmbedSessionSigningSecret()).toBe(PIM_SECRET);
  });

  it("rejects a token and cookie HMAC'd with the raw URL key", async () => {
    const forged = await mintEmbedSessionToken(URL_KEY, Math.floor(Date.now() / 1000), {
      email: "mia@ccpatio.com",
    });
    expect(await verifyEmbedSessionToken(forged)).toBeNull();
    expect(await embedCookieIsValid(await embedAuthCookieValue(URL_KEY))).toBe(false);
  });

  it("legacy raw acceptance is opt-in only via EMBED_ACCEPT_LEGACY_RAW_SESSION=1", async () => {
    vi.stubEnv("EMBED_ACCEPT_LEGACY_RAW_SESSION", "1");
    expect(getEmbedSessionVerifySecrets()).toContain(URL_KEY);
    const legacy = await mintEmbedSessionToken(URL_KEY);
    expect(await verifyEmbedSessionToken(legacy)).not.toBeNull();
  });

  it("HKDF fallback signing still verifies when PIM_SESSION_SECRET is unset", async () => {
    vi.stubEnv("PIM_SESSION_SECRET", "");
    const signing = getEmbedSessionSigningSecret();
    expect(signing).not.toBe(URL_KEY);
    const token = await mintEmbedSessionToken(signing);
    expect(await verifyEmbedSessionToken(token)).not.toBeNull();
    expect(getEmbedSessionVerifySecrets()).not.toContain(URL_KEY);
  });
});

describe("P0-1: Asset Studio accepts refreshed signing-secret sessions", () => {
  async function auth(headers: Record<string, string>) {
    const { authenticateAssetStudioRequest } = await import("@/server/assets/asset-studio-auth");
    return authenticateAssetStudioRequest(
      new Request("http://localhost/api/assets/presign-upload", { method: "POST", headers }),
    );
  }

  it("accepts a signing-secret token via x-ccpatio-embed-token", async () => {
    const token = await mintEmbedSessionToken(getEmbedSessionSigningSecret());
    expect(await auth({ [EMBED_TOKEN_HEADER]: token })).toEqual({ ok: true, actor: "ghl_admin" });
  });

  it("accepts a signing-secret token via Authorization: Bearer", async () => {
    const token = await mintEmbedSessionToken(getEmbedSessionSigningSecret());
    expect(await auth({ authorization: `Bearer ${token}` })).toEqual({
      ok: true,
      actor: "ghl_admin",
    });
  });

  it("accepts the signing-secret auth cookie and mirrored token cookie", async () => {
    const cookie = await embedAuthCookieValue(getEmbedSessionSigningSecret());
    expect(await auth({ cookie: `${EMBED_AUTH_COOKIE}=${cookie}` })).toEqual({
      ok: true,
      actor: "ghl_admin",
    });
    const token = await mintEmbedSessionToken(getEmbedSessionSigningSecret());
    expect(
      await auth({ cookie: `${EMBED_TOKEN_HEADER}=${encodeURIComponent(token)}` }),
    ).toEqual({ ok: true, actor: "ghl_admin" });
  });

  it("rejects a raw-URL-key forged token with 401", async () => {
    const forged = await mintEmbedSessionToken(URL_KEY);
    const result = await auth({ [EMBED_TOKEN_HEADER]: forged });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(401);
  });
});

describe("P1-24 + P0-6b: master-catalog SSR auth", () => {
  async function resolve(params: Record<string, string>) {
    const { resolveMasterCatalogEmbedAuth } = await import(
      "@/server/ecommerce/master-catalog-embed-auth"
    );
    return resolveMasterCatalogEmbedAuth(params);
  }

  it("GHL ?key= entry still works and mints with the signing secret", async () => {
    const auth = await resolve({ key: URL_KEY });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.embedToken).toBeTruthy();
    expect(await verifyEmbedSessionToken(auth.embedToken, [PIM_SECRET])).not.toBeNull();
    expect(await verifyEmbedSessionToken(auth.embedToken, [URL_KEY])).toBeNull();
    expect(auth.embedAuthCookie).toBe(await embedAuthCookieValue(PIM_SECRET));
  });

  it("unsigned ?email=<superadmin> does not elevate a key-only session", async () => {
    const auth = await resolve({ key: URL_KEY, email: "mia@ccpatio.com" });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.canFullCatalog).toBe(false);
    expect(auth.email).toBeNull();
    const claims = await verifyEmbedSessionToken(auth.embedToken, [PIM_SECRET]);
    expect(claims?.email).toBeUndefined();
  });

  it("unsigned ghlUserEmail hint can still narrow (deny non-allowlisted)", async () => {
    const auth = await resolve({ key: URL_KEY, email: "random-outsider@example.com" });
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.reason).toBe("email_denied");
  });

  it("verified Hub session identity still elevates", async () => {
    getPimSessionMock.mockResolvedValue({ email: "mia@ccpatio.com", name: "Mia", ghl_role: null });
    const auth = await resolve({});
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.email).toBe("mia@ccpatio.com");
    expect(auth.canFullCatalog).toBe(true);
  });

  it("wrong ?key= with no session is denied", async () => {
    const auth = await resolve({ key: "not-the-key" });
    expect(auth.ok).toBe(false);
  });
});

describe("Admin passkey isolation (staff verify-otp admin_passkey)", () => {
  it("fails closed when STAFF_ADMIN_PASSKEY_SECRET is unset", () => {
    vi.stubEnv("STAFF_ADMIN_PASSKEY_SECRET", "");
    expect(verifyAdminPasskey(URL_KEY)).toBe(false);
    expect(verifyAdminPasskey("anything")).toBe(false);
  });

  it("rejects GHL_EMBED_SECRET as a passkey", () => {
    vi.stubEnv("STAFF_ADMIN_PASSKEY_SECRET", "f2-staff-passkey-secret");
    expect(verifyAdminPasskey(URL_KEY)).toBe(false);
  });

  it("rejects the embed key even if misconfigured equal to the passkey", () => {
    vi.stubEnv("STAFF_ADMIN_PASSKEY_SECRET", URL_KEY);
    expect(verifyAdminPasskey(URL_KEY)).toBe(false);
  });

  it("accepts the dedicated passkey; length mismatch is false, not a throw", () => {
    vi.stubEnv("STAFF_ADMIN_PASSKEY_SECRET", "f2-staff-passkey-secret");
    expect(verifyAdminPasskey("f2-staff-passkey-secret")).toBe(true);
    expect(verifyAdminPasskey("f2-staff-passkey-secret-longer")).toBe(false);
    expect(verifyAdminPasskey("x")).toBe(false);
    expect(verifyAdminPasskey("")).toBe(false);
  });

  it("staff-auth no longer passes GHL_EMBED_SECRET to verifyAdminPasskey", () => {
    const src = readFileSync(join(process.cwd(), "src/server/staff/staff-auth.ts"), "utf8");
    expect(src).not.toMatch(/getGhlEmbedSecret/);
    expect(src).toMatch(/verifyAdminPasskey\(input\.passkey\)/);
  });
});

describe("Showroom stock session: no raw-key or paused-partner fallback", () => {
  async function resolveStock(token: string | null) {
    const { resolveStockSession } = await import("@/server/showroom/stock");
    return resolveStockSession(token);
  }

  it("a raw-URL-key forged token yields no session when getPimSession rejects it", async () => {
    getPimSessionMock.mockResolvedValue(null);
    const forged = await mintEmbedSessionToken(URL_KEY);
    expect(await resolveStock(forged)).toBeNull();
  });

  it("a valid token rejected by getPimSession (e.g. paused partner) is not re-admitted", async () => {
    getPimSessionMock.mockResolvedValue(null);
    const valid = await mintEmbedSessionToken(getEmbedSessionSigningSecret(), undefined, {
      email: "partner@primeview.com",
      role: "partner_ecommerce",
    });
    expect(await resolveStock(valid)).toBeNull();
  });

  it("delegates to getPimSession with the explicit iframe token", async () => {
    const token = await mintEmbedSessionToken(getEmbedSessionSigningSecret());
    getPimSessionMock.mockResolvedValue({ email: "ghl-embed@ccpatio.com", name: "GHL Embed" });
    expect(await resolveStock(token)).toEqual({ email: "ghl-embed@ccpatio.com", name: "GHL Embed" });
    expect(getPimSessionMock).toHaveBeenCalledWith(token);
  });

  it("stock.ts no longer verifies tokens with the raw GHL URL key", () => {
    const src = readFileSync(join(process.cwd(), "src/server/showroom/stock.ts"), "utf8");
    expect(src).not.toMatch(/getGhlEmbedSecret/);
    expect(src).not.toMatch(/verifyEmbedSessionToken/);
  });
});

describe("QA isolation: passive QBO stack probe", () => {
  it("DISABLE_EXTERNAL_OAUTH_REFRESH=1 never contacts Intuit or refreshes", async () => {
    vi.resetModules();
    const limit = vi.fn(async () => [
      { realm_id: "realm-x", refresh_token: "rt-x", access_token: "at-x" },
    ]);
    vi.doMock("@/server/db/client", () => ({
      getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit }) }) }) }),
    }));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.stubEnv("DISABLE_EXTERNAL_OAUTH_REFRESH", "1");
    try {
      const { probeLiveQboToken } = await import("@/server/integrations/qbo/live-token-probe");
      const result = await probeLiveQboToken({ force: true });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.detail).toMatch(/Passive probe/);
      expect(result.ok).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      vi.doUnmock("@/server/db/client");
      vi.resetModules();
    }
  });

  it("guard is env-gated (default path still uses qboFetchWithRefresh)", () => {
    const src = readFileSync(
      join(process.cwd(), "src/server/integrations/qbo/live-token-probe.ts"),
      "utf8",
    );
    expect(src).toMatch(/process\.env\.DISABLE_EXTERNAL_OAUTH_REFRESH === "1"/);
    expect(src).toMatch(/qboFetchWithRefresh\(/);
  });
});

describe("Cookie-blocked roster loads thread embedToken", () => {
  const src = readFileSync(
    join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
    "utf8",
  );

  function body(name: string): string {
    const start = src.indexOf(`export async function ${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    const next = src.indexOf("\nexport ", start + 10);
    return src.slice(start, next === -1 ? undefined : next);
  }

  it.each(["dryRunWooPushForSku", "exportMiaAluminumPriceListCsv"])(
    "%s passes embedToken into getPhase1PortalRows",
    (name) => {
      const fn = body(name);
      expect(fn).toMatch(/getPhase1PortalRows\("phase1_flat", embedToken\)/);
      expect(fn).not.toMatch(/getPhase1PortalRows\("phase1_flat"\)/);
      expect(fn).toMatch(/resolvePortalSession\(embedToken\)/);
    },
  );

  it("runPortalStagingPush passes input.embedToken into its roster load", () => {
    const fn = body("runPortalStagingPush");
    expect(fn).toMatch(/getPhase1PortalRows\("phase1_flat", input\.embedToken\)/);
    expect(fn).not.toMatch(/getPhase1PortalRows\("phase1_flat"\)/);
  });
});
