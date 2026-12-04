import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyFedExLtlQuoteProbe,
  deriveFedExLtlConnectionLamp,
  EMERGENCY_LTL_FALLBACK_USD,
  formatFedExLtlQuoteProbeDetail,
} from "@/server/ecommerce/fedex-ltl-connection-status";
import {
  clearFedExLtlQuoteProbeCache,
  probeFedExLtlLiveQuote,
} from "@/server/ecommerce/fedex-ltl-quote-probe";
import { deriveFedExLtlLampStatus } from "@/server/ecommerce/freight-dims-census";
import {
  classifyWooProbeBody,
  probeFailedStackLayers,
} from "@/server/ecommerce/executive-stack-health";
import { FedExFreightError } from "@/lib/freight/fedex-freight";
import { resolveShippingQuoteSecret } from "@/server/shipping/woo-checkout-quote";

const ROOT = process.cwd();

describe("live connection status pills · green / amber / red", () => {
  beforeEach(() => {
    clearFedExLtlQuoteProbeCache();
  });

  afterEach(() => {
    clearFedExLtlQuoteProbeCache();
    vi.restoreAllMocks();
  });

  it("classifies FedEx quote probe: live=green path, fallback/unconfigured=amber, auth=red", () => {
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: true,
        liveQuoteOk: true,
      }),
    ).toBe("live");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: true,
        liveQuoteOk: false,
        liveErrorCode: "TIMEOUT",
      }),
    ).toBe("fallback");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: false,
        fedexConfigured: true,
        liveQuoteOk: false,
      }),
    ).toBe("unconfigured");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: false,
        liveQuoteOk: false,
      }),
    ).toBe("unconfigured");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: true,
        liveQuoteOk: false,
        liveErrorCode: "AUTH_FAILED",
      }),
    ).toBe("error");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: true,
        liveQuoteOk: false,
        liveErrorCode: "RATE_FAILED",
        providerCodes: ["NOT.AUTHORIZED.ERROR"],
      }),
    ).toBe("error");
    expect(
      classifyFedExLtlQuoteProbe({
        shippingSecretConfigured: true,
        fedexConfigured: true,
        liveQuoteOk: false,
        liveErrorCode: "AUTH_FAILED",
        providerCodes: ["invalid_client"],
      }),
    ).toBe("error");
  });

  it("maps probe kinds → Healthy / Degraded / Action Required lamp colors", () => {
    // Green — live carrier quote + zero storefront missing dims
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: "live",
        storefrontMissingCount: 0,
      }),
    ).toBe("Healthy");
    expect(
      deriveFedExLtlLampStatus({
        quoteProbe: "live",
        storefrontMissingCount: 0,
      }),
    ).toBe("Healthy");

    // Amber — fallback / $395 / unconfigured / live+missing dims
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: "fallback",
        storefrontMissingCount: 0,
      }),
    ).toBe("Degraded");
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: "unconfigured",
        storefrontMissingCount: 0,
      }),
    ).toBe("Degraded");
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: "live",
        storefrontMissingCount: 3,
      }),
    ).toBe("Degraded");

    // Red — disconnected / auth error
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: "error",
        storefrontMissingCount: 0,
      }),
    ).toBe("Action Required");
  });

  it("formats operator detail with $395.00 emergency fallback copy", () => {
    expect(EMERGENCY_LTL_FALLBACK_USD).toBe(395);
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "live",
        costUsd: 612.4,
        shippingSecretConfigured: true,
        fedexConfigured: true,
      }),
    ).toContain("Live FedEx LTL quote OK");
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "fallback",
        costUsd: 395,
        shippingSecretConfigured: true,
        fedexConfigured: true,
      }),
    ).toContain("$395.00");
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "unconfigured",
        costUsd: 395,
        shippingSecretConfigured: false,
        fedexConfigured: false,
      }),
    ).toMatch(/Unconfigured[\s\S]*\$395\.00/);
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "error",
        costUsd: null,
        shippingSecretConfigured: true,
        fedexConfigured: true,
      }),
    ).toMatch(/disconnected|auth failed/i);
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "error",
        costUsd: null,
        shippingSecretConfigured: true,
        fedexConfigured: true,
        fallbackReason: "OAuth blocker · invalid_client",
      }),
    ).toContain("invalid_client");
    expect(
      formatFedExLtlQuoteProbeDetail({
        kind: "fallback",
        costUsd: 395,
        shippingSecretConfigured: true,
        fedexConfigured: true,
        fallbackReason: "Timeout · FedEx Freight did not answer in time",
      }),
    ).toContain("Timeout");
  });

  it("probeFedExLtlLiveQuote: green when live carrier quote succeeds", async () => {
    const env = {
      WOO_SHIPPING_QUOTE_SECRET: "probe-secret",
    } as unknown as NodeJS.ProcessEnv;
    expect(resolveShippingQuoteSecret(env)).toBe("probe-secret");

    const live = await probeFedExLtlLiveQuote({
      force: true,
      env,
      isConfigured: () => true,
      quoteFn: async () => ({
        carrier: "FedEx Freight",
        rate: 742.1,
        days: 3,
        serviceType: "FEDEX_FREIGHT_ECONOMY",
      }),
    });
    expect(live.kind).toBe("live");
    expect(live.ok).toBe(true);
    expect(live.rateSource).toBe("fedex_ltl_live");
    expect(live.costUsd).toBe(742.1);
    expect(live.shippingSecretSource).toBe("explicit_env");
    expect(live.shippingSecretReadinessWarning).toBeNull();
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: live.kind,
        storefrontMissingCount: 0,
      }),
    ).toBe("Healthy");
  });

  it("probeFedExLtlLiveQuote: amber when unconfigured / $395 fallback", async () => {
    const empty = await probeFedExLtlLiveQuote({
      force: true,
      env: {} as unknown as NodeJS.ProcessEnv,
      isConfigured: () => false,
    });
    expect(empty.kind).toBe("unconfigured");
    expect(empty.rateSource).toBe("emergency_fallback_395");
    expect(empty.costUsd).toBe(395);
    expect(empty.shippingSecretSource).toBe("missing");
    expect(empty.shippingSecretReadinessWarning).toMatch(
      /WOO_SHIPPING_QUOTE_SECRET missing/,
    );
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: empty.kind,
        storefrontMissingCount: 0,
      }),
    ).toBe("Degraded");
  });

  it("probeFedExLtlLiveQuote: Sync & Health readiness warns on derived shipping-quote secret", async () => {
    const env = {
      HUB_INTERNAL_API_SECRET: "hub-internal-probe",
    } as unknown as NodeJS.ProcessEnv;
    const live = await probeFedExLtlLiveQuote({
      force: true,
      env,
      isConfigured: () => true,
      quoteFn: async () => ({
        carrier: "FedEx Freight",
        rate: 501.25,
        days: 2,
        serviceType: "FEDEX_FREIGHT_ECONOMY",
      }),
    });
    expect(live.kind).toBe("live");
    expect(live.shippingSecretConfigured).toBe(true);
    expect(live.shippingSecretSource).toBe("derived_fallback");
    expect(live.detail).toMatch(/server-derived shipping-quote token/);
    expect(live.shippingSecretReadinessWarning).toMatch(
      /WOO_SHIPPING_QUOTE_SECRET unset/,
    );
  });

  it("probeFedExLtlLiveQuote: amber on timeout fallback; red on AUTH_FAILED", async () => {
    const env = {
      WOO_SHIPPING_QUOTE_SECRET: "probe-secret",
    } as unknown as NodeJS.ProcessEnv;

    const fallback = await probeFedExLtlLiveQuote({
      force: true,
      env,
      isConfigured: () => true,
      quoteFn: async () => {
        throw new FedExFreightError("TIMEOUT", "FedEx Freight rating timed out.");
      },
    });
    expect(fallback.kind).toBe("fallback");
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: fallback.kind,
        storefrontMissingCount: 0,
      }),
    ).toBe("Degraded");

    clearFedExLtlQuoteProbeCache();
    const authFail = await probeFedExLtlLiveQuote({
      force: true,
      env,
      isConfigured: () => true,
      quoteFn: async () => {
        throw new FedExFreightError(
          "AUTH_FAILED",
          "FedEx Freight rejected credentials.",
        );
      },
    });
    expect(authFail.kind).toBe("error");
    expect(authFail.fallbackReason).toMatch(/OAuth blocker|AUTH_FAILED|invalid_client/i);
    expect(
      deriveFedExLtlConnectionLamp({
        quoteProbe: authFail.kind,
        storefrontMissingCount: 0,
      }),
    ).toBe("Action Required");

    clearFedExLtlQuoteProbeCache();
    const unauthorized = await probeFedExLtlLiveQuote({
      force: true,
      env,
      isConfigured: () => true,
      quoteFn: async () => {
        throw new FedExFreightError(
          "RATE_FAILED",
          "FedEx Freight rating was refused (HTTP 403).",
          { status: 403, providerCodes: ["NOT.AUTHORIZED.ERROR"] },
        );
      },
    });
    expect(unauthorized.kind).toBe("error");
    expect(unauthorized.fallbackReason).toContain("NOT.AUTHORIZED.ERROR");
  });

  it("Woo bridge: Healthy on JSON 200, Action Required on 401, Degraded/critical on HTML 500", () => {
    const ok = classifyWooProbeBody({
      httpStatus: 200,
      contentType: "application/json",
      bodyText: "[]",
      host: "store.example.com",
    });
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe("Healthy");

    const unauthorized = classifyWooProbeBody({
      httpStatus: 401,
      contentType: "application/json",
      bodyText: JSON.stringify({ message: "Invalid signature" }),
      host: "store.example.com",
    });
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.status).toBe("Action Required");

    const critical = classifyWooProbeBody({
      httpStatus: 500,
      contentType: "text/html",
      bodyText: "<html>There has been a critical error on this website.</html>",
      host: "store.example.com",
    });
    expect(critical.ok).toBe(false);
    expect(critical.status).toBe("Action Required");
  });

  it("probe-failed skeleton + strip wire Re-check on QBO / FedEx / Woo pills", () => {
    const layers = probeFailedStackLayers();
    for (const id of ["qbo", "fedex", "woocommerce"] as const) {
      const layer = layers.find((l) => l.id === id);
      expect(layer?.actions?.some((a) => a.id === "layer_recheck")).toBe(true);
      expect(layer?.actions?.some((a) => a.label === "Re-check")).toBe(true);
    }

    const strip = readFileSync(
      join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx"),
      "utf8",
    );
    expect(strip).toContain('actionId === "layer_recheck"');
    expect(strip).toContain("refresh(true)");
    expect(strip).toContain('data-testid="executive-stack-health-strip"');
    expect(strip).toContain('Healthy: "bg-emerald-50');
    expect(strip).toContain('Degraded: "bg-amber-50');
    expect(strip).toContain('"Action Required": "bg-rose-50');
    expect(strip).toContain("data-layer-status");
    expect(strip).toContain("data-fedex-reason");

    const actions = readFileSync(
      join(ROOT, "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toContain("probeFedExLtlLiveQuote");
    expect(actions).toContain("probeLiveQboToken");
    expect(actions).toContain("testWooConnection");
    expect(actions).toContain("clearFedExLtlQuoteProbeCache");
    expect(actions).toContain("clearQboLiveProbeCache");
    expect(actions).toContain("layer_recheck");
    expect(actions).toContain("options?.force === true");
    expect(actions).toContain("probeLiveQboToken({ force })");
    expect(actions).toContain("probeFedExLtlLiveQuote({ force })");
  });
});
