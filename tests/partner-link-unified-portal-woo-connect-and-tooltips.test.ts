import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PARTNER_PORTAL_POLICY,
  isEmailAllowedByPartnerPolicy,
  normalizeDomainList,
  normalizeEmailList,
  signPartnerCheckInCookie,
  verifyPartnerCheckInCookie,
} from "@/server/ecommerce/partner-portal-access";
import {
  clearWooCredentialsCache,
  decryptWooCredentials,
  encryptWooCredentials,
  maskWooConsumerKey,
  normalizeWooBaseUrl,
  setCachedWooCredentialsOverrideForTest,
} from "@/server/woocommerce/woo-credentials-store";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";
import {
  mintEmbedSessionToken,
  signEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import { sessionFromEmbedClaims } from "@/lib/pim-audit";
import { resolvePortalActorLabel } from "@/server/ecommerce/portal-audit-log";
import { classifyWooProbeBody } from "@/server/ecommerce/executive-stack-health";
import { runWooHarvest3d } from "@/server/ecommerce/woo-harvest-3d";
import { runWooStoreProvision } from "@/server/ecommerce/woo-store-provisioner";
import {
  isAuthorizedPortalOperatorSession,
  isLocalhostRequest,
} from "@/lib/internal-route-guard";
import { POST as wooProvisionPost } from "@/app/api/ecommerce/woo-provision/route";
import { POST as wooHarvestPost } from "@/app/api/ecommerce/woo-harvest-3d/route";
import { GET as qaTestGet } from "@/app/api/qa-test/route";
import { GET as qaMirrorGet } from "@/app/api/qa/katana-mirror/[...path]/route";
import { GET as qaRecipeGet } from "@/app/api/qa/katana-recipe-preview/route";
import { POST as sandboxMtoPost } from "@/app/api/sandbox/katana-mto-test/route";
import { searchStock } from "@/app/tools/stock-checker/actions";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

afterEach(() => {
  clearWooCredentialsCache();
  vi.restoreAllMocks();
});

describe("Strike H — WS1: Unified 5-Tab Partner Portal, Check-In Gate & Kill-Switch", () => {
  it("preserves exact ?token= validation and routes /partner/primeview-handoff into MasterCatalogClient (5-tab, initialPortalTab='sync', canFullCatalog=false)", () => {
    const prev = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "exact-emailed-token-123";
    try {
      expect(authenticatePrimeviewHandoffToken("exact-emailed-token-123")).toEqual({
        ok: true,
        token: "exact-emailed-token-123",
      });
      expect(authenticatePrimeviewHandoffToken("wrong").ok).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prev;
    }

    const page = read("src/app/partner/primeview-handoff/page.tsx");
    expect(page).toContain("MasterCatalogClient");
    expect(page).toContain('initialPortalTab="sync"');
    expect(page).toContain("initialCanFullCatalog={false}");
    expect(page).toContain("isPartnerLinkSession={true}");
    expect(page).toContain("PartnerCheckInGate");
    expect(page).toContain("loadPartnerPortalPolicy");
    expect(page).toContain("if (!policy.enabled)");
    expect(page).toContain('role: "partner_ecommerce"');
  });

  it("enforces certified domain/email allowlist, signed HttpOnly check-in cookie, and never writes email to vendor_credentials.updated_by", () => {
    const policy = {
      ...DEFAULT_PARTNER_PORTAL_POLICY,
      allowedEmails: ["john.external@custommail.org"],
    };
    expect(isEmailAllowedByPartnerPolicy("yardi@primeview.com", policy)).toBe(true);
    expect(isEmailAllowedByPartnerPolicy("mia@ccpatio.com", policy)).toBe(true);
    expect(isEmailAllowedByPartnerPolicy("john.external@custommail.org", policy)).toBe(true);
    expect(isEmailAllowedByPartnerPolicy("random.stranger@gmail.com", policy)).toBe(false);
    expect(normalizeDomainList("@PrimeView.com, ccpatio.com")).toEqual([
      "primeview.com",
      "ccpatio.com",
    ]);
    expect(normalizeEmailList("John@Example.com; bad")).toEqual(["john@example.com"]);

    // @primeview.com partners (incl. Yardi) may check in — the minted identity is
    // partner_ecommerce-scoped and never elevates. Internal @ccpatio.com stays reserved.
    expect(
      signPartnerCheckInCookie(
        { email: "yardi@primeview.com", name: "Yardi" },
        "test-secret-xyz",
        1_700_000_000,
      ),
    ).toMatch(/^v1\./);
    expect(() =>
      signPartnerCheckInCookie(
        { email: "mia@ccpatio.com", name: "Mia" },
        "test-secret-xyz",
        1_700_000_000,
      ),
    ).toThrow(/reserved|superadmin/i);
    const cookie = signPartnerCheckInCookie(
      { email: "agency@primeview.com", name: "Agency Partner" },
      "test-secret-xyz",
      1_700_000_000,
    );
    const verified = verifyPartnerCheckInCookie(cookie, "test-secret-xyz", 1_700_000_100);
    expect(verified).toMatchObject({ email: "agency@primeview.com", name: "Agency Partner" });
    expect(verifyPartnerCheckInCookie(`${cookie}x`, "test-secret-xyz", 1_700_000_100)).toBeNull();
    expect(
      verifyPartnerCheckInCookie(cookie, "test-secret-xyz", 1_700_000_000 + 60 * 60 * 24 * 15),
    ).toBeNull();

    // Verify vendor_credentials.updated_by is strictly null in both stores
    const accessSrc = read("src/server/ecommerce/partner-portal-access.ts");
    const wooCredsSrc = read("src/server/woocommerce/woo-credentials-store.ts");
    expect(accessSrc).toContain("updated_by: null");
    expect(accessSrc).not.toMatch(/updated_by:\s*(?!null\b)\S/);
    expect(wooCredsSrc).toContain("updated_by: null");
    expect(wooCredsSrc).not.toMatch(/updated_by:\s*(?!null\b)\S/);
  });

  it("carries partner email & name in signed embedToken and formats Activity Log label as PrimeView (<name/email>)", async () => {
    const token = await signEmbedSessionToken("embed-secret-test", 1_700_000_000, {
      email: "yardi@primeview.com",
      name: "Yardi",
      role: "partner_ecommerce",
    });
    const claims = await verifyEmbedSessionToken(token, "embed-secret-test", 1_700_000_010);
    expect(claims).toMatchObject({
      email: "yardi@primeview.com",
      name: "Yardi",
      role: "partner_ecommerce",
    });
    const session = sessionFromEmbedClaims(claims!);
    expect(session).toEqual({
      email: "yardi@primeview.com",
      name: "Yardi",
      ghl_role: "partner_ecommerce",
    });
    expect(resolvePortalActorLabel(session.email, session.name)).toBe("PrimeView (Yardi)");
    expect(resolvePortalActorLabel("john@primeview.com")).toBe("PrimeView (john@primeview.com)");
    expect(resolvePortalActorLabel("mia@ccpatio.com")).toBe("Mia");
    expect(resolvePortalActorLabel("ghl-embed@ccpatio.com")).toBe("System");
  });

  it("renders Partner Link Control bar inside GHL WooCommerce Sync only when !isPartnerLinkSession", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain('data-testid="partner-link-control-card"');
    expect(portal).toContain("!isPartnerLinkSession");
    expect(portal).toContain("copy-partner-handoff-link");
    expect(portal).toContain("partner-link-kill-switch");
    expect(portal).toContain("save-partner-policy-btn");
    expect(portal).not.toContain("Open Partner Handoff");
  });
});

describe("Strike H — WS2: Encrypted WooCommerce REST Connector & Precedence", () => {
  it("encrypts/decrypts Woo credentials with AES-256-GCM, masks consumer keys, and normalizes store URLs", () => {
    const passphrase = "unit-test-aes-key-secret";
    const encrypted = encryptWooCredentials(
      {
        baseUrl: "https://ccpatiodev2.primeview.com/wp-json/wc/v3/",
        consumerKey: "ck_1234567890abcdef9876",
        consumerSecret: "cs_secretvalue1234567890",
        updatedByEmail: "yardi@primeview.com",
        updatedAt: "2026-11-29T00:00:00.000Z",
      },
      passphrase,
    );
    expect(encrypted.startsWith("aes256gcm:v1:")).toBe(true);
    expect(encrypted).not.toContain("ck_1234567890abcdef9876");
    expect(encrypted).not.toContain("cs_secretvalue1234567890");

    const decrypted = decryptWooCredentials(encrypted, passphrase);
    expect(decrypted).toEqual({
      baseUrl: "https://ccpatiodev2.primeview.com",
      consumerKey: "ck_1234567890abcdef9876",
      consumerSecret: "cs_secretvalue1234567890",
      updatedByEmail: "yardi@primeview.com",
      updatedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(decryptWooCredentials(encrypted, "wrong-key")).toBeNull();
    expect(maskWooConsumerKey("ck_1234567890abcdef9876")).toBe("ck_••••9876");
    expect(normalizeWooBaseUrl("ccpatiodev2.primeview.com/wp-json/wc/v3/")).toBe(
      "https://ccpatiodev2.primeview.com",
    );
  });

  it("prefers portal_saved DB override over process.env.WOOCOMMERCE_* in resolveWooConnection()", () => {
    const prevUrl = process.env.WOOCOMMERCE_URL;
    const prevKey = process.env.WOOCOMMERCE_CONSUMER_KEY;
    const prevSec = process.env.WOOCOMMERCE_CONSUMER_SECRET;
    process.env.WOOCOMMERCE_URL = "https://env-store.example.com";
    process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_env_1111";
    process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_env_2222";
    try {
      const envConn = resolveWooConnection();
      expect(envConn.configured).toBe(true);
      if (envConn.configured) {
        expect(envConn.source).toBe("env_default");
        expect(envConn.baseUrl).toBe("https://env-store.example.com");
      }

      setCachedWooCredentialsOverrideForTest({
        baseUrl: "https://portal-saved.primeview.com",
        consumerKey: "ck_portal_9999",
        consumerSecret: "cs_portal_8888",
        updatedByEmail: "yardi@primeview.com",
        updatedAt: "2026-11-29T00:00:00.000Z",
      });

      const dbConn = resolveWooConnection();
      expect(dbConn.configured).toBe(true);
      if (dbConn.configured) {
        expect(dbConn.source).toBe("portal_saved");
        expect(dbConn.baseUrl).toBe("https://portal-saved.primeview.com");
        expect(dbConn.consumerKey).toBe("ck_portal_9999");
      }
    } finally {
      clearWooCredentialsCache();
      if (prevUrl === undefined) delete process.env.WOOCOMMERCE_URL;
      else process.env.WOOCOMMERCE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.WOOCOMMERCE_CONSUMER_KEY;
      else process.env.WOOCOMMERCE_CONSUMER_KEY = prevKey;
      if (prevSec === undefined) delete process.env.WOOCOMMERCE_CONSUMER_SECRET;
      else process.env.WOOCOMMERCE_CONSUMER_SECRET = prevSec;
    }
  });
});

describe("Strike H — WS3: Fix woo-provision 403, woo-harvest-3d silent 401, & false PHP Critical Error (HTTP 401)", () => {
  it("authorizes ghl-embed@ccpatio.com and @primeview.com signed embedTokens on /api/ecommerce/woo-provision and /api/ecommerce/woo-harvest-3d", async () => {
    const prevSecret = process.env.GHL_EMBED_SECRET;
    process.env.GHL_EMBED_SECRET = "ghl-embed-test-secret-strike-h";
    try {
      const ghlToken = await mintEmbedSessionToken("ghl-embed-test-secret-strike-h");
      // Non-reserved partner email — yardi@ is SuperAdmin-reserved and must not
      // authorize via self-asserted partner_ecommerce tokens (PR #13).
      const partnerToken = await signEmbedSessionToken(
        "ghl-embed-test-secret-strike-h",
        undefined,
        { email: "agency@primeview.com", name: "Agency Partner", role: "partner_ecommerce" },
      );
      const forgedYardi = await signEmbedSessionToken(
        "ghl-embed-test-secret-strike-h",
        undefined,
        { email: "yardi@primeview.com", name: "Yardi", role: "partner_ecommerce" },
      );

      for (const tok of [ghlToken, partnerToken]) {
        const provRes = await wooProvisionPost(
          new Request("https://hub.ccpatio.com/api/ecommerce/woo-provision", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-ccpatio-embed-token": tok,
            },
            body: JSON.stringify({ mode: "apply" }),
          }),
        );
        expect(provRes.status).toBe(400); // passed auth gate, hit confirmLiveStoreProvision validation (never 401/403)
        const provJson = await provRes.json();
        expect(provJson.error).toBe("confirmLiveStoreProvision_required");

        const harvRes = await wooHarvestPost(
          new Request("https://hub.ccpatio.com/api/ecommerce/woo-harvest-3d", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-ccpatio-embed-token": tok,
            },
            body: "{bad json",
          }),
        );
        expect(harvRes.status).toBe(400); // passed auth gate (never 401/403)
      }

      const forgedProv = await wooProvisionPost(
        new Request("https://hub.ccpatio.com/api/ecommerce/woo-provision", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-ccpatio-embed-token": forgedYardi,
          },
          body: JSON.stringify({ mode: "apply" }),
        }),
      );
      expect(forgedProv.status).toBe(401);
    } finally {
      if (prevSecret === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevSecret;
    }
  });

  it("classifyWooProbeBody never labels HTTP 401 or 403 as WordPress PHP Critical Error", () => {
    const v401Json = classifyWooProbeBody({
      httpStatus: 401,
      contentType: "application/json",
      host: "ccpatiodev2.primeview.com",
      bodyText: JSON.stringify({
        code: "woocommerce_rest_cannot_view",
        message: "Sorry, you cannot list resources.",
      }),
    });
    expect(v401Json.ok).toBe(false);
    expect(v401Json.label).not.toContain("WordPress PHP Critical Error");
    expect(v401Json.label).toContain("HTTP 401");
    expect(v401Json.label).toContain("Connect WooCommerce Store");

    const v401Html = classifyWooProbeBody({
      httpStatus: 401,
      contentType: "text/html",
      host: "ccpatiodev2.primeview.com",
      bodyText: "<html><body>401 Authorization Required</body></html>",
    });
    expect(v401Html.ok).toBe(false);
    expect(v401Html.label).not.toContain("WordPress PHP Critical Error");
    expect(v401Html.label).toContain("HTTP 401");

    const v403Html = classifyWooProbeBody({
      httpStatus: 403,
      contentType: "text/html",
      host: "ccpatiodev2.primeview.com",
      bodyText: "<html><body>403 Forbidden - WAF</body></html>",
    });
    expect(v403Html.ok).toBe(false);
    expect(v403Html.label).not.toContain("WordPress PHP Critical Error");
    expect(v403Html.label).toContain("HTTP 403");
  });

  it("runWooHarvest3d and runWooStoreProvision surface HTTP 401 honestly instead of returning scanned=0 ok=true", async () => {
    const fetch401 = async () => ({
      ok: false,
      status: 401,
      contentType: "application/json",
      json: { code: "woocommerce_rest_cannot_view", message: "Sorry, you cannot list resources." },
      text: '{"code":"woocommerce_rest_cannot_view"}',
      isHtmlFatal: false,
    });
    const harvest = await runWooHarvest3d({ mode: "dry_run" }, { fetch: fetch401 });
    expect(harvest.ok).toBe(false);
    expect(harvest.httpStatus).toBe(401);
    expect(harvest.error).toContain("HTTP 401");
    expect(harvest.error).toContain("Connect WooCommerce Store");

    const prov = await runWooStoreProvision({ mode: "audit" }, { fetch: fetch401 });
    expect(prov.ok).toBe(false);
    expect(prov.blockedByWpHttp500).toBe(false);
    expect(prov.httpStatus).toBe(401);
    expect(prov.error).toContain("HTTP 401");
  });
});

describe("Strike H — WS1 Security: Public Route Lockdowns vs WordPress Server-to-Server Auth", () => {
  it("blocks anonymous non-localhost requests to /api/qa-test, /api/qa/*, /api/sandbox/*, /showroom, and /tools/stock-checker", async () => {
    expect(isLocalhostRequest(new Request("https://hub.ccpatio.com/api/qa-test"))).toBe(false);
    expect(isLocalhostRequest(new Request("http://localhost:3000/api/qa-test"))).toBe(true);
    expect(isAuthorizedPortalOperatorSession(null)).toBe(false);
    expect(
      isAuthorizedPortalOperatorSession({ email: "yardi@primeview.com", name: "Yardi", ghl_role: "partner_ecommerce" }),
    ).toBe(false);

    const prevQa = process.env.ALLOW_LOCAL_QA_TEST;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevMirror = process.env.KATANA_E2E_MIRROR;
    const prevSandbox = process.env.SANDBOX_KATANA_MTO_SECRET;
    process.env.KATANA_E2E_MIRROR = "true";
    process.env.SANDBOX_KATANA_MTO_SECRET = "sbx-secret";
    try {
      const qaRes = await qaTestGet(
        new Request("https://hub.ccpatio.com/api/qa-test?sku=FIN-1", {
          headers: { host: "hub.ccpatio.com" },
        }),
      );
      expect([403, 404]).toContain(qaRes.status);

      const mirrorRes = await qaMirrorGet(
        new Request("https://hub.ccpatio.com/api/qa/katana-mirror/variants", {
          headers: { host: "hub.ccpatio.com" },
        }),
        { params: Promise.resolve({ path: ["variants"] }) },
      );
      expect(mirrorRes.status).toBe(403);

      const recipeRes = await qaRecipeGet(
        new Request("https://hub.ccpatio.com/api/qa/katana-recipe-preview?sku=FIN-1", {
          headers: { host: "hub.ccpatio.com" },
        }),
      );
      expect(recipeRes.status).toBe(403);

      const sbxRes = await sandboxMtoPost(
        new Request("https://hub.ccpatio.com/api/sandbox/katana-mto-test", {
          method: "POST",
          headers: { host: "hub.ccpatio.com" },
          body: "{}",
        }),
      );
      expect(sbxRes.status).toBe(403);

      const stockRes = await searchStock({ token: "bad-token", query: "FAB" });
      expect(stockRes.ok).toBe(false);
    } finally {
      if (prevQa === undefined) delete process.env.ALLOW_LOCAL_QA_TEST;
      else process.env.ALLOW_LOCAL_QA_TEST = prevQa;
      if (prevNodeEnv !== undefined) (process.env as Record<string, string>).NODE_ENV = prevNodeEnv;
      if (prevMirror === undefined) delete process.env.KATANA_E2E_MIRROR;
      else process.env.KATANA_E2E_MIRROR = prevMirror;
      if (prevSandbox === undefined) delete process.env.SANDBOX_KATANA_MTO_SECRET;
      else process.env.SANDBOX_KATANA_MTO_SECRET = prevSandbox;
    }
  });

  it("keeps /api/shipping/quote and /api/ecommerce/woo-pull-feed server-to-server X-CCPatio-Shipping-Secret auth intact", () => {
    const quoteRoute = read("src/app/api/shipping/quote/route.ts");
    const pullRoute = read("src/app/api/ecommerce/woo-pull-feed/route.ts");
    expect(quoteRoute).toContain("authorizeShippingQuoteRequest");
    expect(pullRoute).toContain("x-ccpatio-shipping-secret");
  });
});

describe("Strike H — WS4: ActionGuideTooltip Plain-English Hover Guides", () => {
  it("renders What this does / When to click / Expected result and wraps every WooCommerce Sync button", () => {
    const tooltipSrc = read("src/components/ui/ActionGuideTooltip.tsx");
    expect(tooltipSrc).toContain("What this does:");
    expect(tooltipSrc).toContain("When to click:");
    expect(tooltipSrc).toContain("Expected result:");
    expect(tooltipSrc).toContain('role="tooltip"');

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const consoleSrc = read("src/components/shipping/ShippingTaxjarConsole.tsx");

    expect(portal).toContain("ActionGuideTooltip");
    expect(portal).toContain("woo-connect-save-btn");
    expect(portal).toContain("copy-partner-handoff-link");
    expect(portal).toContain("partner-link-kill-switch");
    expect(portal).toContain("save-partner-policy-btn");
    expect(portal).toContain("test-woo-connection");
    expect(portal).toContain("copy-woo-diagnostic-primeview");
    expect(portal).toContain("push-swatches-staging");
    expect(portal).toContain("push-catalog-staging");
    expect(portal).toContain("dry-run-payload");
    expect(portal).toContain("download-woo-csv");
    expect(portal).toContain("download-products-json");
    expect(portal).toContain("download-handoff-spec");
    expect(portal).toContain("download-finishes-json");
    expect(portal).toContain("download-finishes-csv");

    expect(consoleSrc).toContain("ActionGuideTooltip");
    expect(consoleSrc).toContain('stepBadge="Step 1"');
    expect(consoleSrc).toContain('stepBadge="Step 2"');
    expect(consoleSrc).toContain('stepBadge="Step 3"');
    expect(consoleSrc).toContain('stepBadge="Step 5"');
  });
});
