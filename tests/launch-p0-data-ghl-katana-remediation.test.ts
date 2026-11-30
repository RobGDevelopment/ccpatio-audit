/**
 * Phase `launch-p0-data-ghl-katana-remediation` — Strike A contracts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ecommerceFinishBySku,
  resolveEcommerceFinishSku,
  ECOMMERCE_32_FINISHES,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  canMutateWooCommerceCatalog,
  getWooCatalogPublishMode,
} from "@/server/pipeline/woo-catalog-mode";
import {
  WOO_LEDGER_DRY_RUN_STEP,
  WOO_LEDGER_STAGED_STEP,
  WOO_LEDGER_AWAITING_STEP,
  runWooLedgerLeg,
} from "@/server/woocommerce/ledger-leg";
import { SHOWROOM_SYNC_LOCK_TTL_MS } from "@/server/stock/showroom-snapshot";
import { computeGhlRetryDelayMs } from "@/server/ghl/private-api";
import { mintEmbedSessionToken } from "@/lib/embed-auth";
import { GHL_EMBED_PRINCIPAL_EMAIL } from "@/lib/pim-audit";
import fs from "node:fs";
import path from "node:path";

const DKT_ROSTER = [
  { sku: "DKT-ALDEM", name: "Aldem" },
  { sku: "DKT-AURA", name: "Aura" },
  { sku: "DKT-EDORA", name: "Entzo" },
  { sku: "DKT-LUMINA", name: "Lumina" },
  { sku: "DKT-NILIUM", name: "Nilium" },
  { sku: "DKT-STRATO", name: "Strato" },
] as const;

const THICKNESS_ALIASES = [
  "STN-DKT-ALD1.2",
  "STN-DKT-ALD2.0",
  "STN-DKT-AUR1.2",
  "STN-DKT-AUR2.0",
  "STN-DKT-EDO1.2",
  "STN-DKT-EDO2.0",
  "STN-DKT-ENT1.2",
  "STN-DKT-ENT2.0",
  "STN-DKT-LUM1.2",
  "STN-DKT-LUM2.0",
  "STN-DKT-STR1.2",
  "STN-DKT-STR2.0",
  "STN-DKT-NIL1.2",
  "STN-DKT-NIL2.0",
] as const;

describe("launch-p0 Dekton roster + thickness aliases", () => {
  it("all 6 DKT-* roster names match certified display names", () => {
    for (const row of DKT_ROSTER) {
      const def = ecommerceFinishBySku(row.sku);
      expect(def, row.sku).toBeTruthy();
      expect(def!.displayName).toBe(row.name);
      expect(def!.family).toBe("dekton");
    }
  });

  it("STN-DKT-*1.2 / 2.0 aliases resolve to DKT-* canonicals", () => {
    expect(resolveEcommerceFinishSku("STN-DKT-ALD1.2")).toBe("DKT-ALDEM");
    expect(resolveEcommerceFinishSku("STN-DKT-ALD2.0")).toBe("DKT-ALDEM");
    expect(resolveEcommerceFinishSku("STN-DKT-AUR1.2")).toBe("DKT-AURA");
    expect(resolveEcommerceFinishSku("STN-DKT-AUR2.0")).toBe("DKT-AURA");
    expect(resolveEcommerceFinishSku("STN-DKT-EDO1.2")).toBe("DKT-EDORA");
    expect(resolveEcommerceFinishSku("STN-DKT-ENT2.0")).toBe("DKT-EDORA");
    expect(resolveEcommerceFinishSku("STN-DKT-LUM1.2")).toBe("DKT-LUMINA");
    expect(resolveEcommerceFinishSku("STN-DKT-STR1.2")).toBe("DKT-STRATO");
    expect(resolveEcommerceFinishSku("STN-DKT-NIL1.2")).toBe("DKT-NILIUM");
    expect(resolveEcommerceFinishSku("STN-DKT-NIL2.0")).toBe("DKT-NILIUM");
    for (const alias of THICKNESS_ALIASES) {
      expect(resolveEcommerceFinishSku(alias), alias).toBeTruthy();
    }
  });

  it("canonical DKT-* SKUs resolve to themselves", () => {
    for (const row of DKT_ROSTER) {
      expect(resolveEcommerceFinishSku(row.sku)).toBe(row.sku);
    }
  });

  it("roster still has exactly 32 finishes", () => {
    expect(ECOMMERCE_32_FINISHES).toHaveLength(32);
  });
});

describe("launch-p0 sku-resolver finish Katana resolution", () => {
  it("exports resolveFinishKatanaVariantId and uses finishSkuLookupKeys", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/woocommerce/sku-resolver.ts"),
      "utf8",
    );
    expect(src).toContain("export async function resolveFinishKatanaVariantId");
    expect(src).toContain("finishSkuLookupKeys");
    expect(src).toContain("katana_showroom_snapshot");
    expect(src).toContain("order will be quarantined");
    expect(src).toContain("resolveEcommerceFinishSku");
  });

  it("resolveAliasesFromHub applies roster fallback for STN thickness SKUs", async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/woocommerce/sku-resolver.ts"),
      "utf8",
    );
    expect(src).toMatch(/resolveEcommerceFinishSku/);
    expect(src).toMatch(/Roster-aware fallback/);
  });
});

describe("launch-p0 getPimSession embedToken auth", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("authenticates via explicitEmbedToken without cookies", async () => {
    const secret = "test-ghl-embed-secret-launch-p0";
    const token = await mintEmbedSessionToken(secret);

    vi.doMock("next/headers", () => ({
      cookies: async () => ({ get: () => undefined }),
      headers: async () => ({ get: () => null }),
    }));
    vi.doMock("@/utils/supabase/server", () => ({
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    vi.doMock("@/lib/embed-auth", async () => {
      const actual = await vi.importActual<typeof import("@/lib/embed-auth")>("@/lib/embed-auth");
      return {
        ...actual,
        getGhlEmbedSecret: () => secret,
      };
    });

    const { getPimSession } = await import("@/lib/pim-audit");
    const session = await getPimSession(token);
    expect(session).toMatchObject({
      email: GHL_EMBED_PRINCIPAL_EMAIL,
      name: "GHL Embed",
    });
  });

  it("authenticates via x-ccpatio-embed-token header when cookies absent", async () => {
    const secret = "test-ghl-embed-secret-launch-p0-hdr";
    const token = await mintEmbedSessionToken(secret);

    vi.doMock("next/headers", () => ({
      cookies: async () => ({ get: () => undefined }),
      headers: async () => ({
        get: (name: string) =>
          name.toLowerCase() === "x-ccpatio-embed-token" ? token : null,
      }),
    }));
    vi.doMock("@/utils/supabase/server", () => ({
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    vi.doMock("@/lib/embed-auth", async () => {
      const actual = await vi.importActual<typeof import("@/lib/embed-auth")>("@/lib/embed-auth");
      return {
        ...actual,
        getGhlEmbedSecret: () => secret,
      };
    });

    const { getPimSession } = await import("@/lib/pim-audit");
    const session = await getPimSession();
    expect(session?.email).toBe(GHL_EMBED_PRINCIPAL_EMAIL);
  });
});

describe("launch-p0 woo-catalog-mode fail-closed", () => {
  it("defaults unset/missing WOO_CATALOG_PUBLISH_MODE to log", () => {
    expect(getWooCatalogPublishMode({})).toBe("log");
    expect(getWooCatalogPublishMode({ WOO_CATALOG_PUBLISH_MODE: undefined })).toBe("log");
    expect(getWooCatalogPublishMode({ WOO_CATALOG_PUBLISH_MODE: "garbage" })).toBe("log");
    expect(canMutateWooCommerceCatalog("log")).toBe(false);
    expect(canMutateWooCommerceCatalog("unset")).toBe(false);
    expect(canMutateWooCommerceCatalog(getWooCatalogPublishMode({}))).toBe(false);
    expect(getWooCatalogPublishMode({ WOO_CATALOG_PUBLISH_MODE: "live" })).toBe("live");
    expect(canMutateWooCommerceCatalog("live")).toBe(true);
  });
});

describe("launch-p0 ledger-leg never wedges IN_PROGRESS", () => {
  it("stages ledger_staged_for_qbo when live without step-8", async () => {
    const prevMode = process.env.WOO_LEDGER_MODE;
    const prevStep8 = process.env.WOO_QBO_INVOICE_STEP8_ENABLED;
    process.env.WOO_LEDGER_MODE = "live";
    delete process.env.WOO_QBO_INVOICE_STEP8_ENABLED;

    const setStatus = vi.fn(async () => undefined);
    const result = await runWooLedgerLeg({
      order: { id: 42, cart_tax: "1.00", shipping_tax: "0.50", total_tax: "1.50", shipping_total: "10.00" },
      orderNo: "WOO-42",
      store: { setStatus },
    });

    expect(result.marker).toBe(WOO_LEDGER_STAGED_STEP);
    expect(result.dryRun).toBe(false);
    expect(setStatus).toHaveBeenCalledWith(
      expect.any(String),
      "42",
      "COMPLETED",
      expect.objectContaining({ currentStep: WOO_LEDGER_STAGED_STEP }),
    );

    process.env.WOO_LEDGER_MODE = prevMode;
    if (prevStep8 === undefined) delete process.env.WOO_QBO_INVOICE_STEP8_ENABLED;
    else process.env.WOO_QBO_INVOICE_STEP8_ENABLED = prevStep8;
  });

  it("log mode still uses ledger_dry_run", async () => {
    const setStatus = vi.fn(async () => undefined);
    const result = await runWooLedgerLeg({
      order: { id: 7 },
      orderNo: "WOO-7",
      mode: "log",
      store: { setStatus },
    });
    expect(result.marker).toBe(WOO_LEDGER_DRY_RUN_STEP);
    expect(result.dryRun).toBe(true);
    expect(WOO_LEDGER_AWAITING_STEP).toBe("awaiting_ledger_step_8");
  });
});

describe("launch-p0 clover-sync CustomerRef + requestid", () => {
  it("rejects hardcoded CustomerRef=1 in live and uses deterministic requestid", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/inngest/clover-sync.ts"),
      "utf8",
    );
    expect(src).toContain("QBO_POS_WALKIN_CUSTOMER_ID");
    expect(src).toMatch(/resolvedCustomerId === ["']1["']/);
    expect(src).toMatch(/clover-\$\{barePaymentId\}|clover-\$\{paymentId\}/);
    expect(src).toContain('idempotency: "event.data.paymentId"');
    expect(src).toContain("pos_receipts");
    expect(src).toContain("requestId: qboRequestId");
  });

  it("pushToQBO accepts requestId query param", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/integrations/qbo/client.ts"),
      "utf8",
    );
    expect(src).toMatch(/requestId/);
    expect(src).toMatch(/requestid=/i);
  });
});

describe("launch-p0 showroom lock TTL + GHL 429", () => {
  it("showroom sync lock TTL self-heals in 3 minutes (180_000ms)", () => {
    expect(SHOWROOM_SYNC_LOCK_TTL_MS).toBe(3 * 60 * 1000);
  });

  it("GHL client retries 429 with Retry-After / exponential backoff", () => {
    // Retry-After: 2 → base 2000ms with ±25% jitter → [1500, 2500]
    const withHeader = computeGhlRetryDelayMs(0, "2");
    expect(withHeader).toBeGreaterThanOrEqual(1500);
    expect(withHeader).toBeLessThanOrEqual(2500);
    const exponential = computeGhlRetryDelayMs(1);
    expect(exponential).toBeGreaterThan(0);
    expect(exponential).toBeLessThanOrEqual(30_000);

    const src = fs.readFileSync(
      path.join(process.cwd(), "src/server/ghl/private-api.ts"),
      "utf8",
    );
    expect(src).toContain("429");
    expect(src).toContain("503");
    expect(src).toContain("retry-after");
    expect(src).toContain("GHL_MAX_ATTEMPTS");
  });
});

describe("launch-p0 contrast + pool + maxDuration guards", () => {
  it("master-catalog loading uses Metal-White flash", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/loading.tsx"),
      "utf8",
    );
    expect(src).toContain("bg-slate-100");
    expect(src).toContain("text-slate-700");
    expect(src).not.toContain("bg-[#0b0f17]");
  });

  it("DropButtons no longer use variant=dark for swatch uploads", () => {
    const src = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    // The two finish DropButtons must not carry variant="dark"
    const swatchIdx = src.indexOf('label="↑ Swatch"');
    const texIdx = src.indexOf('label="↑ 2048px"');
    expect(swatchIdx).toBeGreaterThan(0);
    expect(texIdx).toBeGreaterThan(0);
    const swatchBlock = src.slice(swatchIdx - 120, swatchIdx + 80);
    const texBlock = src.slice(texIdx - 120, texIdx + 80);
    expect(swatchBlock).not.toContain('variant="dark"');
    expect(texBlock).not.toContain('variant="dark"');
  });

  it("db pool is capped and webhooks declare maxDuration=60", () => {
    const client = fs.readFileSync(
      path.join(process.cwd(), "src/server/db/client.ts"),
      "utf8",
    );
    expect(client).toMatch(/POSTGRES_POOL_MAX/);
    expect(client).toMatch(/max:\s*Number\(process\.env\.POSTGRES_POOL_MAX\)\s*\|\|\s*8/);
    expect(client).toMatch(/connect_timeout:\s*10/);

    for (const rel of [
      "src/app/api/webhooks/woocommerce/route.ts",
      "src/app/api/webhooks/katana/route.ts",
      "src/app/api/webhooks/ghl/route.ts",
      "src/app/api/webhooks/clover/route.ts",
      "src/app/api/shipping/quote/route.ts",
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src, rel).toMatch(/export const maxDuration = 60/);
    }
  });

  it("remediation script exists with dry-run/apply", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "scripts/ops/remediate-prelaunch-db-truth.ts"),
      "utf8",
    );
    expect(src).toContain("--apply");
    expect(src).toContain("PROVENANCE_MAP");
    expect(src).toContain("DKT-ALDEM");
    expect(src).toContain("FAB-BLA-MOO");
    expect(src).toContain("catalog_ship_profiles");
    expect(src).toContain("writePortalAuditEntry");
  });
});
