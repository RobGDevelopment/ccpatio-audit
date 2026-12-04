/**
 * Live FedEx LTL quoting probe for Executive Stack Health.
 * Green when a real carrier rate succeeds; amber when the checkout path would
 * fall back to the Woo $395.00 emergency / zone-matrix estimate or secrets are
 * missing; red on hard auth/disconnect failures.
 */
import {
  FedExFreightError,
  describeFedExFreightFailure,
  getFedExFreightQuote,
  isFedExFreightConfigured,
  type FedExDeps,
  type FedExRateInput,
} from "@/lib/freight/fedex-freight";
import {
  classifyFedExLtlQuoteProbe,
  EMERGENCY_LTL_FALLBACK_USD,
  formatFedExLtlQuoteProbeDetail,
  type FedExLtlQuoteProbeKind,
  type ShippingQuoteSecretSourceLamp,
} from "@/server/ecommerce/fedex-ltl-connection-status";
import {
  CCPATIO_FREIGHT_ORIGIN_ZIP,
  FEDEX_QUOTE_TIMEOUT_MS,
  resolveWooShippingQuoteSecret,
} from "@/server/shipping/woo-checkout-quote";

export {
  classifyFedExLtlQuoteProbe,
  deriveFedExLtlConnectionLamp,
  EMERGENCY_LTL_FALLBACK_USD,
  formatFedExLtlQuoteProbeDetail,
  type FedExLtlQuoteProbeKind,
  type ShippingQuoteSecretSourceLamp,
} from "@/server/ecommerce/fedex-ltl-connection-status";

export type FedExLtlQuoteProbeResult = {
  ok: boolean;
  kind: FedExLtlQuoteProbeKind;
  detail: string;
  /** Non-secret blocker summary when not live. */
  fallbackReason: string | null;
  rateSource:
    | "fedex_ltl_live"
    | "fallback_zone_matrix"
    | "emergency_fallback_395"
    | null;
  costUsd: number | null;
  shippingSecretConfigured: boolean;
  /** How Hub resolved the shipping-quote shared secret (Sync & Health). */
  shippingSecretSource: ShippingQuoteSecretSourceLamp;
  /** Server-only readiness note; never includes secret material. */
  shippingSecretReadinessWarning: string | null;
  fedexConfigured: boolean;
  checkedAt: string;
};

/**
 * Canonical probe shipment — mirrors `ops:verify-fedex-rate` dummy pallet.
 * Full shipper/recipient place fields (city + state + postal + US country via
 * the Freight client) avoid ORIGIN.COUNTRY.REQUIRED; commercial dest avoids
 * RATING.QUOTE.NOTAVAILABLE on residential LTL probes.
 */
export const FEDEX_LTL_PROBE_SHIPMENT: FedExRateInput = {
  originZip: CCPATIO_FREIGHT_ORIGIN_ZIP, // Phoenix factory 85043 (account 202244217)
  destZip: "90005",
  destCity: "LOS ANGELES",
  destState: "CA",
  destResidential: false,
  items: [
    {
      weightLb: 500,
      lengthIn: 48,
      widthIn: 40,
      heightIn: 40,
      freightClass: "85",
    },
  ],
};

const CACHE_TTL_MS = 60_000;
let cache: { at: number; result: FedExLtlQuoteProbeResult } | null = null;

export function clearFedExLtlQuoteProbeCache(): void {
  cache = null;
}

export async function probeFedExLtlLiveQuote(options?: {
  force?: boolean;
  now?: number;
  env?: NodeJS.ProcessEnv;
  fedex?: FedExDeps;
  timeoutMs?: number;
  /** Test seam — defaults to live `getFedExFreightQuote`. */
  quoteFn?: typeof getFedExFreightQuote;
  /** Test seam — defaults to `isFedExFreightConfigured`. */
  isConfigured?: typeof isFedExFreightConfigured;
}): Promise<FedExLtlQuoteProbeResult> {
  const now = options?.now ?? Date.now();
  if (!options?.force && cache && now - cache.at < CACHE_TTL_MS) {
    return cache.result;
  }

  const env = options?.env ?? process.env;
  const shippingSecret = resolveWooShippingQuoteSecret(env);
  const shippingSecretConfigured = Boolean(shippingSecret.secret);
  const shippingSecretSource = shippingSecret.source;
  const shippingSecretReadinessWarning = shippingSecret.readinessWarning;
  const isConfigured = options?.isConfigured ?? isFedExFreightConfigured;
  const fedexConfigured = isConfigured(env);
  const quoteFn = options?.quoteFn ?? getFedExFreightQuote;
  const checkedAt = new Date().toISOString();

  if (!shippingSecretConfigured || !fedexConfigured) {
    const kind = classifyFedExLtlQuoteProbe({
      shippingSecretConfigured,
      fedexConfigured,
      liveQuoteOk: false,
    });
    const fallbackReason = !shippingSecretConfigured
      ? !fedexConfigured
        ? "Config · WOO_SHIPPING_QUOTE_SECRET + FedEx Freight missing"
        : "Config · WOO_SHIPPING_QUOTE_SECRET missing"
      : "Config · FedEx Freight credentials incomplete";
    const result: FedExLtlQuoteProbeResult = {
      ok: false,
      kind,
      detail: formatFedExLtlQuoteProbeDetail({
        kind,
        costUsd: EMERGENCY_LTL_FALLBACK_USD,
        shippingSecretConfigured,
        fedexConfigured,
        fallbackReason,
        shippingSecretSource,
        shippingSecretReadinessWarning,
      }),
      fallbackReason,
      rateSource: "emergency_fallback_395",
      costUsd: EMERGENCY_LTL_FALLBACK_USD,
      shippingSecretConfigured,
      shippingSecretSource,
      shippingSecretReadinessWarning,
      fedexConfigured,
      checkedAt,
    };
    cache = { at: now, result };
    return result;
  }

  try {
    const timeoutMs = options?.timeoutMs ?? FEDEX_QUOTE_TIMEOUT_MS;
    const quotePromise = quoteFn(
      FEDEX_LTL_PROBE_SHIPMENT,
      options?.fedex ?? { env },
    );
    const timed = await Promise.race([
      quotePromise,
      new Promise<never>((_, reject) => {
        setTimeout(
          () =>
            reject(
              new FedExFreightError(
                "TIMEOUT",
                "FedEx Freight rating timed out.",
              ),
            ),
          timeoutMs,
        );
      }),
    ]);

    const kind = classifyFedExLtlQuoteProbe({
      shippingSecretConfigured,
      fedexConfigured,
      liveQuoteOk: true,
    });
    const result: FedExLtlQuoteProbeResult = {
      ok: true,
      kind,
      detail: formatFedExLtlQuoteProbeDetail({
        kind,
        costUsd: timed.rate,
        shippingSecretConfigured,
        fedexConfigured,
        shippingSecretSource,
        shippingSecretReadinessWarning,
      }),
      fallbackReason: null,
      rateSource: "fedex_ltl_live",
      costUsd: timed.rate,
      shippingSecretConfigured,
      shippingSecretSource,
      shippingSecretReadinessWarning,
      fedexConfigured,
      checkedAt,
    };
    cache = { at: now, result };
    return result;
  } catch (error: unknown) {
    const described = describeFedExFreightFailure(error);
    const kind = classifyFedExLtlQuoteProbe({
      shippingSecretConfigured,
      fedexConfigured,
      liveQuoteOk: false,
      liveErrorCode: described.code,
      providerCodes: described.providerCodes,
    });
    const result: FedExLtlQuoteProbeResult = {
      ok: false,
      kind,
      detail: formatFedExLtlQuoteProbeDetail({
        kind,
        costUsd: EMERGENCY_LTL_FALLBACK_USD,
        shippingSecretConfigured,
        fedexConfigured,
        fallbackReason: described.summary,
        shippingSecretSource,
        shippingSecretReadinessWarning,
      }),
      fallbackReason: described.summary,
      rateSource: kind === "error" ? null : "fallback_zone_matrix",
      costUsd: kind === "error" ? null : EMERGENCY_LTL_FALLBACK_USD,
      shippingSecretConfigured,
      shippingSecretSource,
      shippingSecretReadinessWarning,
      fedexConfigured,
      checkedAt,
    };
    cache = { at: now, result };
    return result;
  }
}
