/**
 * Pure FedEx LTL connection lamp helpers (safe for client + server imports).
 * Live network probing lives in `fedex-ltl-quote-probe.ts`.
 */
import type { StackLampStatus } from "@/server/ecommerce/executive-stack-health";

/** Woo plugin emergency fallback when Hub quoting is unreachable / unconfigured. */
export const EMERGENCY_LTL_FALLBACK_USD = 395;

export type FedExLtlQuoteProbeKind =
  | "live"
  | "fallback"
  | "unconfigured"
  | "error";

/** Mirrors `WooShippingQuoteSecretSource` without importing the heavy quote module. */
export type ShippingQuoteSecretSourceLamp =
  | "explicit_env"
  | "derived_fallback"
  | "missing";

/**
 * Pure classifier — unit-tested for green / amber / red without network I/O.
 * Auth / account-linkage provider codes force red even when the typed code is RATE_FAILED.
 */
export function classifyFedExLtlQuoteProbe(input: {
  shippingSecretConfigured: boolean;
  fedexConfigured: boolean;
  liveQuoteOk: boolean;
  liveErrorCode?: string | null;
  providerCodes?: string[] | null;
}): FedExLtlQuoteProbeKind {
  if (!input.shippingSecretConfigured || !input.fedexConfigured) {
    return "unconfigured";
  }
  if (input.liveQuoteOk) return "live";
  const code = (input.liveErrorCode ?? "").toUpperCase();
  const providers = (input.providerCodes ?? []).map((c) => c.toUpperCase());
  if (
    code === "AUTH_FAILED" ||
    code === "NOT_CONFIGURED" ||
    code === "INVALID_CLIENT" ||
    providers.includes("INVALID_CLIENT") ||
    providers.some((c) => c.includes("NOT.AUTHORIZED"))
  ) {
    return "error";
  }
  return "fallback";
}

/**
 * Lamp for the FedEx LTL connection pill:
 * - live + zero storefront missing dims → Healthy (green)
 * - live + missing dims OR fallback/$395/unconfigured → Degraded (amber)
 * - hard auth/disconnect → Action Required (red)
 */
export function deriveFedExLtlConnectionLamp(input: {
  quoteProbe: FedExLtlQuoteProbeKind;
  storefrontMissingCount: number;
}): StackLampStatus {
  if (input.quoteProbe === "error") return "Action Required";
  if (
    input.quoteProbe === "unconfigured" ||
    input.quoteProbe === "fallback"
  ) {
    return "Degraded";
  }
  return input.storefrontMissingCount > 0 ? "Degraded" : "Healthy";
}

export function formatFedExLtlQuoteProbeDetail(input: {
  kind: FedExLtlQuoteProbeKind;
  costUsd: number | null;
  shippingSecretConfigured: boolean;
  fedexConfigured: boolean;
  /** Non-secret reason token (e.g. OAuth blocker · invalid_client). */
  fallbackReason?: string | null;
  /** How Hub resolved the shipping-quote shared secret (Sync & Health). */
  shippingSecretSource?: ShippingQuoteSecretSourceLamp;
  /** Server-only readiness note when secret is derived / missing (never secret material). */
  shippingSecretReadinessWarning?: string | null;
}): string {
  const reason = input.fallbackReason?.trim() || null;
  const derivedNote =
    input.shippingSecretSource === "derived_fallback"
      ? " · Readiness · WOO_SHIPPING_QUOTE_SECRET unset — using server-derived shipping-quote token (set explicit env in Vercel Production)"
      : "";
  if (input.kind === "live") {
    const cost =
      input.costUsd != null && Number.isFinite(input.costUsd)
        ? `$${input.costUsd.toFixed(2)}`
        : "live rate";
    return `Live FedEx LTL quote OK · ${cost}${derivedNote}`;
  }
  if (input.kind === "unconfigured") {
    if (!input.shippingSecretConfigured && !input.fedexConfigured) {
      return `Unconfigured · shipping secret + FedEx Freight missing — checkout falls back to $${EMERGENCY_LTL_FALLBACK_USD.toFixed(2)}`;
    }
    if (!input.shippingSecretConfigured) {
      const missingNote =
        input.shippingSecretReadinessWarning?.trim() ||
        `WOO_SHIPPING_QUOTE_SECRET missing — checkout falls back to $${EMERGENCY_LTL_FALLBACK_USD.toFixed(2)}`;
      return `Unconfigured · ${missingNote}`;
    }
    return `Unconfigured · FedEx Freight credentials incomplete — checkout falls back to $${EMERGENCY_LTL_FALLBACK_USD.toFixed(2)}`;
  }
  if (input.kind === "error") {
    const base = reason
      ? `FedEx LTL disconnected · ${reason} — Reconnect credentials`
      : "FedEx LTL disconnected / auth failed — Reconnect credentials";
    return `${base}${derivedNote}`;
  }
  const degraded = reason
    ? `Degraded · ${reason} — falling back to $${EMERGENCY_LTL_FALLBACK_USD.toFixed(2)} / zone matrix`
    : `Degraded · live carrier quote unavailable — falling back to $${EMERGENCY_LTL_FALLBACK_USD.toFixed(2)} / zone matrix`;
  return `${degraded}${derivedNote}`;
}
