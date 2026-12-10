import { describe, expect, it } from "vitest";
import {
  buildQboAuthorizationCodeTokenRequest,
  buildQboAuthorizeUrl,
  buildQboBasicAuthorizationHeader,
  buildQboInvalidClientGuidance,
  checkQboRedirectUri,
  getSanitizedQboConfig,
  QBO_HUB_PRODUCTION_REDIRECT_URI,
  qboSafeCredentialDiagnostics,
  stripEnvQuotes,
} from "@/server/integrations/qbo/oauth";
import { renderQboOAuthFailureHtml } from "@/server/integrations/qbo/oauth-callback-html";
import {
  deriveFedExLtlLampStatus,
  formatFedExLtlPillLabel,
  formatFreightDimsHealthDetail,
  storefrontMissingFreightDims,
  summarizeFreightDimsCensus,
} from "@/server/ecommerce/freight-dims-census";
import {
  miaApprovedReadinessFlags,
  hasPositivePrice,
} from "@/server/ecommerce/mia-resolution";
import { HUB_SHIPPING_PLUGIN_VERSION } from "@/server/shipping/woo-shipping-plugin-zip";
import fs from "node:fs";
import path from "node:path";

describe("QBO invalid_client diagnostics", () => {
  it("sanitizes whitespace/quotes on Client ID / Secret / Redirect URI", () => {
    const cfg = getSanitizedQboConfig({
      QBO_CLIENT_ID: '  "AbCdEfGhIj"\r\n',
      QBO_CLIENT_SECRET: "\r\n'secret-value'\n",
      QBO_OAUTH_REDIRECT_URI: ` "${QBO_HUB_PRODUCTION_REDIRECT_URI}" `,
      QBO_ENVIRONMENT: "production",
    });
    expect(cfg.clientId).toBe("AbCdEfGhIj");
    expect(cfg.clientSecret).toBe("secret-value");
    expect(cfg.redirectUri).toBe(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(cfg.trimmedWhitespaceOrQuotes).toBe(true);
    expect(stripEnvQuotes(' "x" ')).toBe("x");
  });

  it("buildQboInvalidClientGuidance highlights Production secret + redirect URI", () => {
    const cfg = getSanitizedQboConfig({
      QBO_CLIENT_ID: "cid",
      QBO_CLIENT_SECRET: "sec",
      QBO_OAUTH_REDIRECT_URI: "https://wrong.example/callback",
      QBO_ENVIRONMENT: "production",
    });
    const guidance = buildQboInvalidClientGuidance({
      oauthError: "invalid_client",
      config: cfg,
    });
    expect(guidance).not.toBeNull();
    expect(guidance!.headline).toMatch(/invalid_client/i);
    expect(guidance!.summary).toMatch(/Production Client Secret/i);
    expect(guidance!.summary).toContain(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(guidance!.operatorSteps.some((s) => /Keys & credentials → Production/i.test(s))).toBe(
      true,
    );
    expect(guidance!.diagnosticFlags).toContain("redirect_uri_mismatch");
    expect(guidance!.diagnosticFlags).toContain("production_env");
  });

  it("returns null for non-invalid_client errors", () => {
    const cfg = getSanitizedQboConfig({
      QBO_CLIENT_ID: "cid",
      QBO_CLIENT_SECRET: "sec",
      QBO_OAUTH_REDIRECT_URI: QBO_HUB_PRODUCTION_REDIRECT_URI,
    });
    expect(
      buildQboInvalidClientGuidance({ oauthError: "invalid_grant", config: cfg }),
    ).toBeNull();
  });

  it("pins env redirect_uri — connect authorize and callback token body stay byte-identical", () => {
    const env = {
      QBO_CLIENT_ID: "ABHggG_unit_test_client_id_not_a_live_credential",
      QBO_CLIENT_SECRET: "unit-test-secret-value-not-live",
      QBO_OAUTH_REDIRECT_URI: QBO_HUB_PRODUCTION_REDIRECT_URI,
      QBO_ENVIRONMENT: "production",
    };
    // Same per-request read pattern as connect/route.ts + callback/route.ts
    const connectCfg = getSanitizedQboConfig(env, "https://hub.ccpatio.com");
    const callbackCfg = getSanitizedQboConfig(env, "https://hub.ccpatio.com");
    // Alias host must NOT rewrite a configured Production redirect (Intuit parity).
    const fromVercelAlias = getSanitizedQboConfig(
      env,
      "https://ccpatio-audit.vercel.app",
    );

    expect(connectCfg.redirectUri).toBe(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(callbackCfg.redirectUri).toBe(connectCfg.redirectUri);
    expect(fromVercelAlias.redirectUri).toBe(connectCfg.redirectUri);

    const authorizeUrl = buildQboAuthorizeUrl({
      clientId: connectCfg.clientId,
      redirectUri: connectCfg.redirectUri,
      state: "parity-state",
    });
    const authorizeRedirect = new URL(authorizeUrl).searchParams.get("redirect_uri");
    const tokenReq = buildQboAuthorizationCodeTokenRequest({
      clientId: callbackCfg.clientId,
      clientSecret: callbackCfg.clientSecret,
      redirectUri: callbackCfg.redirectUri,
      code: "auth-code-placeholder",
    });

    expect(authorizeRedirect).toBe(tokenReq.redirectUri);
    expect(authorizeRedirect).toBe(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(tokenReq.body.get("redirect_uri")).toBe(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(tokenReq.authorization).toBe(
      buildQboBasicAuthorizationHeader(env.QBO_CLIENT_ID, env.QBO_CLIENT_SECRET),
    );
    expect(tokenReq.authorization).toBe(
      `Basic ${Buffer.from(`${env.QBO_CLIENT_ID}:${env.QBO_CLIENT_SECRET}`, "utf8").toString("base64")}`,
    );
    // Prefer QBO_OAUTH_REDIRECT_URI over legacy alias
    const prefersOauth = getSanitizedQboConfig({
      ...env,
      QBO_REDIRECT_URI: "https://legacy.example/api/auth/qbo/callback",
    });
    expect(prefersOauth.redirectUri).toBe(QBO_HUB_PRODUCTION_REDIRECT_URI);
  });

  it("falls back to request origin callback only when redirect env is unset", () => {
    const cfg = getSanitizedQboConfig(
      {
        QBO_CLIENT_ID: "cid",
        QBO_CLIENT_SECRET: "sec",
        QBO_ENVIRONMENT: "sandbox",
      },
      "https://ccpatio-audit.vercel.app",
    );
    expect(cfg.redirectUri).toBe(
      "https://ccpatio-audit.vercel.app/api/auth/qbo/callback",
    );
  });

  it("failure HTML surfaces expectedRedirectUri and operator steps", () => {
    const cfg = getSanitizedQboConfig({
      QBO_CLIENT_ID: "cid123",
      QBO_CLIENT_SECRET: "sec-secret",
      QBO_OAUTH_REDIRECT_URI: QBO_HUB_PRODUCTION_REDIRECT_URI,
      QBO_ENVIRONMENT: "production",
    });
    const html = renderQboOAuthFailureHtml({
      oauthError: "invalid_client",
      message: "fallback",
      config: cfg,
    });
    expect(html).toContain("qbo-oauth-diagnostics");
    expect(html).toContain("expectedRedirectUri");
    expect(html).toContain(QBO_HUB_PRODUCTION_REDIRECT_URI);
    expect(html).toContain("Keys &amp; credentials");
    expect(html).toContain("Production Client Secret");
    expect(html).not.toContain("sec-secret");
    const diag = qboSafeCredentialDiagnostics(cfg);
    expect(diag.redirectMatchesCanonical).toBe(true);
    expect(checkQboRedirectUri(cfg).matchesCanonical).toBe(true);
  });
});

describe("Freight census vs storefront filter alignment", () => {
  it("primary count matches storefront missing-dims filter rule", () => {
    const storefrontRows = [
      {
        globalSku: "FIN-A",
        hubWeight: "40",
        hubLength: "60",
        hubDepth: "30",
        hubHeight: "20",
      },
      {
        globalSku: "FIN-B",
        hubWeight: null,
        hubLength: null,
        hubDepth: null,
        hubHeight: null,
      },
      {
        globalSku: "FIN-C",
        hubWeight: "0",
        hubLength: "10",
        hubDepth: "10",
        hubHeight: "10",
      },
    ];
    expect(storefrontMissingFreightDims(storefrontRows[0]!)).toBe(false);
    expect(storefrontMissingFreightDims(storefrontRows[1]!)).toBe(true);
    expect(storefrontMissingFreightDims(storefrontRows[2]!)).toBe(true);

    const summary = summarizeFreightDimsCensus({
      storefrontRows,
      rawSnapshotMissingCount: 1998,
    });
    expect(summary.storefrontMissingCount).toBe(2);
    expect(summary.storefrontMissingSkus).toEqual(["FIN-B", "FIN-C"]);
    expect(summary.rawSnapshotMissingCount).toBe(1998);
    expect(summary.primaryLabel).toMatch(/2 storefront SKU/);
    expect(summary.secondaryLabel).toMatch(/1998/);
    expect(summary.censusBreakdownCta).toBe("VIEW CENSUS BREAKDOWN");
    expect(formatFreightDimsHealthDetail(summary)).toContain("Raw Katana/snapshot");
  });

  it("does not inflate primary badge with raw snapshot totals", () => {
    const summary = summarizeFreightDimsCensus({
      storefrontRows: [
        {
          globalSku: "FIN-READY",
          hubWeight: 50,
          hubLength: 40,
          hubDepth: 20,
          hubHeight: 15,
        },
      ],
      rawSnapshotMissingCount: 1998,
    });
    expect(summary.storefrontMissingCount).toBe(0);
    expect(summary.rawSnapshotMissingCount).toBe(1998);
    expect(summary.primaryLabel).toMatch(/complete on storefront/i);
  });

  it("FedEx LTL pill is Healthy (non-amber) when storefrontMissingCount===0 even if raw snapshot > 0", () => {
    expect(
      deriveFedExLtlLampStatus({
        fedexConfigured: true,
        storefrontMissingCount: 0,
      }),
    ).toBe("Healthy");
    expect(formatFedExLtlPillLabel(0)).toBe("FedEx LTL (0)");

    // Raw/unmapped census must NOT flip the lamp amber.
    const summary = summarizeFreightDimsCensus({
      storefrontRows: [
        {
          globalSku: "FIN-READY",
          hubWeight: 50,
          hubLength: 40,
          hubDepth: 20,
          hubHeight: 15,
        },
      ],
      rawSnapshotMissingCount: 1998,
    });
    expect(summary.storefrontMissingCount).toBe(0);
    expect(summary.rawSnapshotMissingCount).toBe(1998);
    expect(
      deriveFedExLtlLampStatus({
        fedexConfigured: true,
        storefrontMissingCount: summary.storefrontMissingCount,
      }),
    ).toBe("Healthy");
  });

  it("FedEx LTL pill is Degraded (amber) when storefrontMissingCount > 0", () => {
    expect(
      deriveFedExLtlLampStatus({
        fedexConfigured: true,
        quoteProbe: "live",
        storefrontMissingCount: 2,
      }),
    ).toBe("Degraded");
    expect(formatFedExLtlPillLabel(2)).toBe("FedEx LTL (2)");
    // Unconfigured → amber ($395 emergency fallback), not red.
    expect(
      deriveFedExLtlLampStatus({
        fedexConfigured: false,
        storefrontMissingCount: 0,
      }),
    ).toBe("Degraded");
  });

  it("Executive strip maps Healthy→emerald and Degraded→amber; census panel keeps Storefront missing: 0", () => {
    const strip = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
      ),
      "utf8",
    );
    expect(strip).toContain(
      'Healthy: "bg-emerald-50 text-emerald-900 border border-emerald-300"',
    );
    expect(strip).toContain(
      'Degraded: "bg-amber-50 text-amber-950 border border-amber-300"',
    );
    expect(strip).not.toMatch(/Healthy:\s*"bg-amber/);
    expect(strip).toContain("layer_recheck");
    expect(strip).toContain("Re-checking live connections");

    const actions = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/actions.ts",
      ),
      "utf8",
    );
    expect(actions).toContain("deriveFedExLtlLampStatus");
    expect(actions).toContain("formatFedExLtlPillLabel");
    expect(actions).toContain("probeFedExLtlLiveQuote");
    expect(actions).toContain("layer_recheck");
    // Regression: raw snapshot must not gate pill status.
    expect(actions).not.toMatch(
      /rawSnapshotMissingDimsCount\s*>\s*0\s*\?\s*"Degraded"/,
    );

    const panel = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/FreightDimsCensusPanel.tsx",
      ),
      "utf8",
    );
    expect(panel).toContain("Storefront missing:");
    expect(panel).toContain("storefrontMissingSkus.length");
  });
});

describe("Mia Approved readiness badges", () => {
  it("flags $0.00 MSRP as Needs Price and missing Katana as Unlinked SKU", () => {
    expect(hasPositivePrice(0)).toBe(false);
    expect(hasPositivePrice(1299)).toBe(true);
    expect(
      miaApprovedReadinessFlags({
        miaApproved: true,
        aluminumMsrpValue: 0,
        katanaVariantId: null,
        katanaMatchedSku: null,
      }),
    ).toEqual(["Needs Price", "Unlinked SKU"]);
    expect(
      miaApprovedReadinessFlags({
        miaApproved: true,
        aluminumMsrpValue: 1200,
        aluminumMsrpLabel: "$1,200.00",
        katanaVariantId: 42,
        katanaMatchedSku: "K-SKU",
      }),
    ).toEqual([]);
    expect(
      miaApprovedReadinessFlags({
        miaApproved: false,
        aluminumMsrpValue: 0,
        katanaVariantId: null,
      }),
    ).toEqual([]);
  });
});

describe("Website Families / WooCommerce Sync feedback surfaces", () => {
  it("WebsiteFamilyCards exposes loading spinner test ids and action banner", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
      ),
      "utf8",
    );
    expect(src).toContain("syncingFamilyKey");
    expect(src).toContain("actionBanner");
    expect(src).toContain("Syncing…");
    expect(src).toContain("Opening…");
    expect(src).toContain("Loader2");
  });

  it("WooCommerce Sync tab renders Connection & Store Audit Status", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    expect(src).toContain("woo-connection-store-audit-status");
    expect(src).toContain("Connection &amp; Store Audit Status");
    expect(src).toContain("woo-audit-source-host");
    expect(src).toContain("woo-audit-key-status");
    expect(src).toContain("woo-audit-readiness-count");
    expect(src).toContain(`plugin v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(src).toContain(
      "${assets.length}/${ECOMMERCE_32_FINISH_COUNT} finishes",
    );
    expect(src).toContain("FreightDimsCensusPanel");
    expect(src).toContain("needs_price");
    expect(src).toContain("unlinked_sku");
    expect(src).toContain("fedex_view_missing_dims");
  });

  it("Activity Log supports Batch Undo via batchId", () => {
    const drawer = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
      ),
      "utf8",
    );
    const route = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/ecommerce/audit-log/route.ts"),
      "utf8",
    );
    expect(drawer).toContain("Batch Undo");
    expect(drawer).toContain("activity-batch-undo-btn");
    expect(drawer).toContain("batchId");
    expect(drawer).toContain("activity-hide-routine-noise");
    expect(route).toContain("undoPortalAuditBatch");
    expect(route).toContain("batchId");
  });

  it("Swatch Studio shows certified preview and roster count", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
      ),
      "utf8",
    );
    expect(src).toContain("intake-certified-preview");
    expect(src).toContain("intake-certified-roster-count");
    expect(src).toContain("ECOMMERCE_32_FINISH_COUNT");
  });
});
