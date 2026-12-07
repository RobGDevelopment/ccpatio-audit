import { describe, expect, it } from "vitest";
import {
  assertSyncTargetLock,
  buildEnvGuardrailsBadgeSnapshot,
  buildMutationPreflightSummary,
  classifyWooTargetEnvironment,
  getLedgerMode,
  isDownstreamMutationsEnabled,
  PREFLIGHT_IDEMPOTENCY_NOTE,
  PREFLIGHT_ROLLBACK_NOTE,
  resolveHubRuntimeEnvironment,
} from "@/server/pipeline/ledger-mode";
import {
  sanitizePortalActionError,
  sanitizeQuarantinePortalError,
  sanitizeReplayPortalError,
  sanitizeSyncPortalError,
} from "@/server/ecommerce/portal-action-errors";

describe("classifyWooTargetEnvironment", () => {
  it.each([
    ["ccpatiodev2.primeview.com", "Staging"],
    ["https://ccpatiodev2.primeview.com/shop", "Staging"],
    ["staging.example.com", "Unknown"],
    ["ccpatiodev.attacker.example", "Unknown"],
    ["www.ccpatio.com.staging.attacker.example", "Unknown"],
    ["https://ccpatiodev2.primeview.com.attacker.example", "Unknown"],
    ["anything.vercel.app", "Unknown"],
    ["localhost", "Staging"],
    ["http://127.0.0.1:8080", "Staging"],
    ["ccpatio.com", "Production"],
    ["https://www.ccpatio.com", "Production"],
    ["shop.ccpatio.com", "Production"],
    ["hub.ccpatio.com", "Unknown"],
    ["", "Unknown"],
    [null, "Unknown"],
  ] as const)("%j → %s", (host, expected) => {
    expect(classifyWooTargetEnvironment(host)).toBe(expected);
  });
});

describe("assertSyncTargetLock", () => {
  it("blocks when badge host class ≠ selected destination", () => {
    const result = assertSyncTargetLock({
      activeHost: "ccpatiodev2.primeview.com",
      selectedDestination: "Production",
      typedEnvironmentConfirmation: "Production",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/badge host is Staging/i);
      expect(result.error).not.toMatch(/insert into|ZodError|Failed query/i);
    }
  });

  it("allows Staging when host and destination match (no typed confirm)", () => {
    const result = assertSyncTargetLock({
      activeHost: "ccpatiodev2.primeview.com",
      selectedDestination: "Staging",
    });
    expect(result).toMatchObject({ ok: true, activeEnvironment: "Staging" });
  });

  it("requires typing Production for Production destination", () => {
    const blocked = assertSyncTargetLock({
      activeHost: "ccpatio.com",
      selectedDestination: "Production",
      typedEnvironmentConfirmation: "",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error).toMatch(/typing "Production"/i);
    }

    const ok = assertSyncTargetLock({
      activeHost: "https://ccpatio.com",
      selectedDestination: "Production",
      typedEnvironmentConfirmation: "Production",
    });
    expect(ok.ok).toBe(true);
  });

  it("refuses unknown / missing active host", () => {
    const result = assertSyncTargetLock({
      activeHost: null,
      selectedDestination: "Staging",
    });
    expect(result.ok).toBe(false);
  });
});

describe("buildMutationPreflightSummary", () => {
  it("includes counts, samples, destinations, idempotency + rollback notes", () => {
    const summary = buildMutationPreflightSummary({
      kind: "certified_catalog_push",
      affectedCount: 12,
      sampleIds: ["SKU-A", "SKU-B"],
      activeHost: "ccpatiodev2.primeview.com",
    });
    expect(summary.affectedCount).toBe(12);
    expect(summary.sampleIds).toEqual(["SKU-A", "SKU-B"]);
    expect(summary.activeEnvironment).toBe("Staging");
    expect(summary.idempotencyNote).toBe(PREFLIGHT_IDEMPOTENCY_NOTE);
    expect(summary.rollbackNote).toBe(PREFLIGHT_ROLLBACK_NOTE);
    expect(summary.idempotencyNote).toMatch(/will not create duplicates/i);
    expect(summary.rollbackNote).toMatch(/paid orders are never deleted/i);
  });
});

describe("env guardrails badge snapshot (fail-closed)", () => {
  it("defaults downstream false and lanes to log", () => {
    const snap = buildEnvGuardrailsBadgeSnapshot({
      NODE_ENV: "development",
    });
    expect(snap.downstreamMutations).toBe(false);
    expect(snap.downstreamMutationsRaw).toBe("false");
    expect(snap.wooLedgerMode).toBe("log");
    expect(snap.qboLedgerMode).toBe("log");
    expect(snap.cloverLedgerMode).toBe("log");
    expect(snap.hubEnvironment).toBe("development");
  });

  it("reads VERCEL_ENV and WOOCOMMERCE_URL without flipping modes", () => {
    const snap = buildEnvGuardrailsBadgeSnapshot({
      VERCEL_ENV: "production",
      NODE_ENV: "development",
      DOWNSTREAM_MUTATIONS: "false",
      WOO_LEDGER_MODE: "log",
      QBO_LEDGER_MODE: "log",
      CLOVER_LEDGER_MODE: "log",
      WOOCOMMERCE_URL: "https://ccpatiodev2.primeview.com",
    });
    expect(snap.hubEnvironment).toBe("production");
    expect(snap.wooEnvHost).toBe("ccpatiodev2.primeview.com");
    expect(isDownstreamMutationsEnabled({ DOWNSTREAM_MUTATIONS: "true" })).toBe(true);
    expect(isDownstreamMutationsEnabled({})).toBe(false);
    expect(resolveHubRuntimeEnvironment({ VERCEL_ENV: "preview" })).toBe("preview");
    expect(getLedgerMode("woo", { WOO_LEDGER_MODE: "LIVE" })).toBe("live");
  });
});

describe("plain-English portal error mapping", () => {
  it("strips SQL / Zod dumps for quarantine, replay, and sync", () => {
    const sql =
      'Failed query: insert into order_quarantine ("id") values ($1) params: 1,2';
    expect(sanitizeQuarantinePortalError(sql)).not.toMatch(/insert into|params:/i);
    expect(sanitizeReplayPortalError(sql)).toMatch(/replay|duplicates|SKU/i);
    expect(sanitizeSyncPortalError(sql)).toMatch(/sync|duplicate|Woo/i);

    const zod = 'ZodError: [\n  { "code": "invalid_type", "path": ["sku"] }\n]';
    expect(sanitizePortalActionError(zod, undefined, "sync")).not.toMatch(/invalid_type|ZodError/i);
    expect(sanitizeSyncPortalError(zod)).not.toMatch(/\[\{/);
  });

  it("keeps short operator-safe messages", () => {
    expect(sanitizeSyncPortalError("Push blocked: badge host is Staging")).toMatch(
      /badge host is Staging/,
    );
  });
});
