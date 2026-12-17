import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
  current: null as {
    email: string;
    name?: string | null;
    ghl_role?: string | null;
    embed?: boolean;
  } | null,
}));

vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return {
    ...actual,
    getPimSession: vi.fn(async () => sessionState.current),
    isEmbedPrincipal: vi.fn((s: { email?: string | null; embed?: boolean } | null) =>
      Boolean(s?.embed || s?.email === "ghl-embed@ccpatio.com"),
    ),
  };
});

vi.mock("@/server/woocommerce/woo-credentials-store", async () => {
  const actual = await vi.importActual<
    typeof import("@/server/woocommerce/woo-credentials-store")
  >("@/server/woocommerce/woo-credentials-store");
  return {
    ...actual,
    hydrateWooConnectionFromDb: vi.fn(async () => undefined),
    getCachedWooCredentialsOverride: vi.fn(() => null),
  };
});

import { mintEmbedSessionToken, EMBED_TOKEN_HEADER } from "@/lib/embed-auth";
import { isPartnerRestrictedInternalPath } from "@/lib/internal-route-guard";
import { getDb, closeDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  portal_audit_log,
  sku_mappings,
} from "@/server/db/schema";
import { aluminumMsrpSubmission } from "@/server/ecommerce/admin-price-guard";
import { setPartnerPortalPolicyOverrideForTest } from "@/server/ecommerce/partner-portal-access";
import { undoPortalAuditBatch, undoPortalAuditEntry } from "@/server/ecommerce/portal-audit-log";
import { isStandaloneHideCandidateSku } from "@/server/ecommerce/three-way-harvest-store";
import {
  classifyWooTargetEnvironment,
  partnerWooWriteBlockReason,
} from "@/server/pipeline/ledger-mode";
import { hideStandaloneFromWebsiteAction } from "@/app/embed/admin/master-catalog/ecommerce/actions";
import {
  archiveOpenDlqEventsAction,
  getPortalProductDetail,
  replayHeldWooOrderAction,
  requestKatanaSelfHealAction,
  resolveDlqEventAction,
  retryDlqEventAction,
  runPortalStagingPush,
  savePortalProductDetail,
  undoPortalHarvestBatchAction,
} from "@/app/embed/admin/master-catalog/actions";
import { POST as refreshTokenPost } from "@/app/api/embed/refresh-token/route";
import { POST as wooProvisionPost } from "@/app/api/ecommerce/woo-provision/route";
import { POST as wooHarvest3dPost } from "@/app/api/ecommerce/woo-harvest-3d/route";
import {
  parseWeightLb,
  resolvePositiveWeightLb,
} from "../scripts/ops/generate-primeview-phase1-csv";
import { assertTestDatabaseIsLocal } from "./setup-env";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const PARTNER = {
  email: "qa-partner@primeview.com",
  name: "QA Partner",
  ghl_role: "partner_ecommerce",
  embed: false,
};
const OTHER_PARTNER = {
  email: "qa-partner-two@primeview.com",
  name: "QA Partner Two",
  ghl_role: "partner_ecommerce",
  embed: false,
};
const GHL_EMBED = {
  email: "ghl-embed@ccpatio.com",
  name: "GHL Embed Staff",
  ghl_role: "user",
  embed: true,
};
const INTERNAL = { email: "mia@ccpatio.com", name: "Mia", ghl_role: "user", embed: false };
const SUPER_ADMIN = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin", embed: false };

const POLICY_ON = {
  enabled: true,
  allowedDomains: ["primeview.com", "ccpatio.com"],
  allowedEmails: [],
  updatedAt: new Date().toISOString(),
  updatedByEmail: null,
};

const EMBED_SECRET = "round5-test-embed-secret";

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function partnerEmbedToken(email = PARTNER.email): Promise<string> {
  return mintEmbedSessionToken(EMBED_SECRET, undefined, {
    email,
    name: "Partner",
    role: "partner_ecommerce",
  });
}

describe("Round 5 — offline contracts", () => {
  beforeAll(() => setPartnerPortalPolicyOverrideForTest(POLICY_ON));
  afterAll(() => setPartnerPortalPolicyOverrideForTest(null));

  it("D1: parses unit-suffixed weights and falls back through candidates", () => {
    expect(parseWeightLb("73 lbs")).toBe(73);
    expect(parseWeightLb("1,234.5 lb")).toBe(1234.5);
    expect(parseWeightLb(" 42.25 ")).toBe(42.25);
    expect(parseWeightLb(18)).toBe(18);
    expect(parseWeightLb("")).toBeNull();
    expect(parseWeightLb("lbs")).toBeNull();
    expect(parseWeightLb("0")).toBeNull();
    expect(parseWeightLb(Number.NaN)).toBeNull();
    expect(parseWeightLb(null)).toBeNull();
    expect(resolvePositiveWeightLb("73 lbs", "50", 10)).toBe(73);
    expect(resolvePositiveWeightLb(null, "", "61.5", 10)).toBe(61.5);
    expect(resolvePositiveWeightLb("n/a", null, undefined, "12 lbs")).toBe(12);
    expect(resolvePositiveWeightLb(null, undefined, "")).toBeNull();
  });

  it("D1: CSV + spec generators no longer parseFloat raw weight strings", () => {
    const csv = read("scripts/ops/generate-primeview-phase1-csv.ts");
    expect(csv).not.toMatch(/parseFloat\(\s*hub\.weight\s*\)/);
    expect(csv).toContain("purchasableWeightLb(hub, row, row.sku, resolved.wooSku)");
    expect(csv).toContain("netWeightLbs: finished_goods_catalog.net_weight_lbs");
    expect(csv).toContain("logistics_profiles.weight_lb");
    const spec = read("src/server/woocommerce/handoff-spec-generator.ts");
    expect(spec).toContain("resolvePositiveWeightLb(hub?.weight, hub?.netWeightLbs)");
  });

  it("D3: setup-env rejects a non-local POSTGRES_URL / DATABASE_URL unless ALLOW_LIVE_DB_TESTS=1", () => {
    const pooler =
      "postgresql://postgres.abc:secret@aws-0-us-west-2.pooler.supabase.com:6543/postgres";
    expect(() => assertTestDatabaseIsLocal({ POSTGRES_URL: pooler })).toThrow(
      /FATAL: POSTGRES_URL points at non-local host "aws-0-us-west-2\.pooler\.supabase\.com"/,
    );
    expect(() =>
      assertTestDatabaseIsLocal({
        POSTGRES_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        DATABASE_URL: pooler,
      }),
    ).toThrow(/FATAL: DATABASE_URL/);
    expect(() =>
      assertTestDatabaseIsLocal({ POSTGRES_URL: pooler, ALLOW_LIVE_DB_TESTS: "1" }),
    ).not.toThrow();
    expect(() =>
      assertTestDatabaseIsLocal({
        POSTGRES_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
      }),
    ).not.toThrow();
    expect(() => assertTestDatabaseIsLocal({})).not.toThrow();
    const setup = read("tests/setup-env.ts");
    expect(setup.indexOf('loadEnvFile(".env.test.local")')).toBeLessThan(
      setup.indexOf('loadEnvFile(".env.local")'),
    );
    expect(setup).toContain("assertTestDatabaseIsLocal();");
  });

  it("D7: classifyWooTargetEnvironment uses parsed hostname exact/subdomain matching", () => {
    expect(classifyWooTargetEnvironment("https://ccpatiodev2.primeview.com")).toBe("Staging");
    expect(classifyWooTargetEnvironment("https://www.ccpatio.com")).toBe("Production");
    expect(classifyWooTargetEnvironment("ccpatio.com")).toBe("Production");
    expect(classifyWooTargetEnvironment("https://ccpatiodev.attacker.example")).toBe("Unknown");
    expect(
      classifyWooTargetEnvironment("https://www.ccpatio.com.staging.attacker.example"),
    ).toBe("Unknown");
    expect(classifyWooTargetEnvironment("https://notccpatio.com")).toBe("Unknown");
    expect(classifyWooTargetEnvironment("https://evilprimeview.com")).toBe("Unknown");
    expect(classifyWooTargetEnvironment("https://preview.vercel.app")).toBe("Unknown");
    expect(classifyWooTargetEnvironment("https://hub.ccpatio.com")).toBe("Unknown");
    expect(classifyWooTargetEnvironment(null)).toBe("Unknown");
  });

  it("D2/D7: partnerWooWriteBlockReason blocks Production in every mode and Unknown in live", () => {
    const staging = "ccpatiodev2.primeview.com";
    expect(
      partnerWooWriteBlockReason({ activeHost: staging, requireVerifiedStaging: true }),
    ).toBeNull();
    expect(
      partnerWooWriteBlockReason({ activeHost: "www.ccpatio.com", requireVerifiedStaging: false }),
    ).toMatch(/Staging/);
    expect(
      partnerWooWriteBlockReason({
        activeHost: staging,
        selectedDestination: "Production",
        requireVerifiedStaging: false,
      }),
    ).toMatch(/signing in with your Hub account/);
    expect(
      partnerWooWriteBlockReason({
        activeHost: staging,
        selectedDestination: "https://www.ccpatio.com",
        requireVerifiedStaging: false,
      }),
    ).toMatch(/signing in with your Hub account/);
    expect(
      partnerWooWriteBlockReason({
        activeHost: "ccpatiodev.attacker.example",
        requireVerifiedStaging: true,
      }),
    ).toMatch(/Staging/);
    expect(
      partnerWooWriteBlockReason({ activeHost: null, requireVerifiedStaging: false }),
    ).toBeNull();
  });

  it("D7: /admin is partner-restricted and proxy keeps launchpad gating for /admin/*", () => {
    expect(isPartnerRestrictedInternalPath("/admin")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/admin/quarantine")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/admin/keys")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/administrator")).toBe(false);
    expect(isPartnerRestrictedInternalPath("/embed/admin/master-catalog")).toBe(false);
    const proxy = read("src/proxy.ts");
    expect(proxy).toContain(
      "if (partnerRestrictedPath && embedClaims && !isLaunchpadGatedPath(pathname))",
    );
  });

  it("D8: FIN-TST-* is never a standalone hide candidate; the three real items are", () => {
    expect(isStandaloneHideCandidateSku("FIN-TST-CANARY-01")).toBe(false);
    expect(isStandaloneHideCandidateSku("fin-tst-anything")).toBe(false);
    expect(isStandaloneHideCandidateSku("")).toBe(false);
    expect(isStandaloneHideCandidateSku(null)).toBe(false);
    const store = read("src/server/ecommerce/three-way-harvest-store.ts");
    expect(store).not.toMatch(/"FIN-TST-CANARY-01":/);
    const panel = read("src/app/embed/admin/master-catalog/ecommerce/NeedsReviewBackfillPanel.tsx");
    expect(panel).not.toContain("All 4 standalone");
    expect(panel).toContain("{summary.standaloneUncurated.length} standalone uncurated");
  });

  it("MSRP echo guard: aluminumMsrpSubmission only flags real price changes", () => {
    for (const stored of [null, "4015", "4015.00"]) {
      expect(aluminumMsrpSubmission(stored, stored).changed).toBe(false);
    }
    expect(aluminumMsrpSubmission(null, null).changed).toBe(false);
    expect(aluminumMsrpSubmission(null, "").changed).toBe(false);
    expect(aluminumMsrpSubmission("4015", "4015.00").changed).toBe(false);
    expect(aluminumMsrpSubmission("4015.00", "$4,015.00")).toEqual({
      changed: false,
      next: "4015.00",
    });
    expect(aluminumMsrpSubmission("4015", "4100")).toEqual({ changed: true, next: "4100.00" });
    expect(aluminumMsrpSubmission(null, "4015").changed).toBe(true);
    expect(aluminumMsrpSubmission("4015", null)).toEqual({ changed: true, next: null });
  });

  it("MSRP echo guard: drawer seeds and submits the stored column for price-locked sessions", () => {
    const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
    expect(drawer).toContain('canEditPrices ? msrpFromListing(initialListing) : ""');
    expect(drawer).toContain('setAluminumMsrp(canEditPrices ? msrpFromListing(l) : "")');
    expect(drawer).toMatch(/!canEditPrices\s*\?\s*d\.storedAluminumMsrp \?\? ""/);
    expect(drawer).not.toMatch(/setAluminumMsrp\(msrpFromListing\(/);
    expect(drawer).toContain(
      'canEditPrices || touchedRef.current.has("assignedAddons") ? assignedAddons : undefined',
    );
  });

  it("D2: partner self-heal, held-order replay, and DLQ mutations are internal-only", async () => {
    sessionState.current = PARTNER;
    const expectInternalOnly = (res: { ok: boolean; error?: string }) => {
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/only CC Patio internal operators/);
    };
    expectInternalOnly(await requestKatanaSelfHealAction());
    expectInternalOnly(await replayHeldWooOrderAction(1, { confirmPreflight: true }));
    expectInternalOnly(await resolveDlqEventAction("00000000-0000-0000-0000-000000000000"));
    expectInternalOnly(await archiveOpenDlqEventsAction());
    expectInternalOnly(
      await retryDlqEventAction("00000000-0000-0000-0000-000000000000", {
        confirmPreflight: true,
      }),
    );
  });

  it("D2: runPortalStagingPush blocks a partner Production target in simulated AND live mode", async () => {
    sessionState.current = PARTNER;
    await withEnv(
      {
        WOOCOMMERCE_URL: "https://www.ccpatio.com",
        WOOCOMMERCE_CONSUMER_KEY: "ck_test",
        WOOCOMMERCE_CONSUMER_SECRET: "cs_test",
      },
      async () => {
        for (const confirmLiveCatalogPush of [false, true]) {
          const res = await runPortalStagingPush({
            kind: "certified_catalog",
            mode: "sku",
            sku: "FIN-QA-NOOP",
            confirmLiveCatalogPush,
          });
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error).toMatch(/Staging/);
        }
      },
    );
    await withEnv(
      {
        WOOCOMMERCE_URL: "https://ccpatiodev2.primeview.com",
        WOOCOMMERCE_CONSUMER_KEY: "ck_test",
        WOOCOMMERCE_CONSUMER_SECRET: "cs_test",
      },
      async () => {
        const res = await runPortalStagingPush({
          kind: "certified_catalog",
          mode: "sku",
          sku: "FIN-QA-NOOP",
          confirmLiveCatalogPush: false,
          selectedDestination: "Production",
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error).toMatch(/signing in with your Hub account/);
      },
    );
  });

  it("D2: woo-provision apply is Staging-only and woo-harvest-3d apply is internal-only for partners", async () => {
    sessionState.current = null;
    await withEnv(
      {
        GHL_EMBED_SECRET: EMBED_SECRET,
        WOOCOMMERCE_URL: "https://www.ccpatio.com",
        WOOCOMMERCE_CONSUMER_KEY: "ck_test",
        WOOCOMMERCE_CONSUMER_SECRET: "cs_test",
      },
      async () => {
        const token = await partnerEmbedToken();
        const provision = await wooProvisionPost(
          new Request("https://hub.ccpatio.com/api/ecommerce/woo-provision", {
            method: "POST",
            headers: { "content-type": "application/json", [EMBED_TOKEN_HEADER]: token },
            body: JSON.stringify({ mode: "apply", confirmLiveStoreProvision: true }),
          }),
        );
        expect(provision.status).toBe(403);
        expect(await provision.json()).toMatchObject({ ok: false, error: "partner_staging_only" });

        process.env.WOOCOMMERCE_URL = "https://ccpatiodev.attacker.example";
        const spoofed = await wooProvisionPost(
          new Request("https://hub.ccpatio.com/api/ecommerce/woo-provision", {
            method: "POST",
            headers: { "content-type": "application/json", [EMBED_TOKEN_HEADER]: token },
            body: JSON.stringify({ mode: "apply", confirmLiveStoreProvision: true }),
          }),
        );
        expect(spoofed.status).toBe(403);

        const harvest = await wooHarvest3dPost(
          new Request("https://hub.ccpatio.com/api/ecommerce/woo-harvest-3d", {
            method: "POST",
            headers: { "content-type": "application/json", [EMBED_TOKEN_HEADER]: token },
            body: JSON.stringify({ mode: "apply" }),
          }),
        );
        expect(harvest.status).toBe(403);
        expect(await harvest.json()).toMatchObject({ ok: false, error: "internal_only" });
      },
    );
  });

  it("D7: refresh-token re-verifies partner email against the active allow-list", async () => {
    await withEnv({ GHL_EMBED_SECRET: EMBED_SECRET }, async () => {
      const refresh = async (token: string) =>
        refreshTokenPost(
          new Request("https://hub.ccpatio.com/api/embed/refresh-token", {
            method: "POST",
            headers: { [EMBED_TOKEN_HEADER]: token },
          }),
        );

      const allowed = await refresh(await partnerEmbedToken());
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ ok: true });

      const revoked = await refresh(await partnerEmbedToken("former-partner@evil.example"));
      expect(revoked.status).toBe(403);
      expect(await revoked.json()).toMatchObject({ error: "partner_email_not_allowed" });

      setPartnerPortalPolicyOverrideForTest({ ...POLICY_ON, allowedDomains: ["ccpatio.com"] });
      try {
        const removedDomain = await refresh(await partnerEmbedToken());
        expect(removedDomain.status).toBe(403);
      } finally {
        setPartnerPortalPolicyOverrideForTest(POLICY_ON);
      }

      const staff = await refresh(
        await mintEmbedSessionToken(EMBED_SECRET, undefined, {
          email: "ghl-embed@ccpatio.com",
          role: "ghl_embed",
        }),
      );
      expect(staff.status).toBe(200);
    });
  });

  it("D11/D12: contrast and dynamic 'Use Staging'/'Use Website' disabled-reason label", () => {
    const views = read("src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx");
    expect(views).not.toContain("text-slate-400");
    expect(views).toContain("Why {websiteChoiceLabel} is turned off:");
    expect(views).toContain(
      'const websiteChoiceLabel = showThirdLiveColumn ? "Use Staging" : "Use Website";',
    );
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).not.toContain(
      '<dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">',
    );
  });
});

const isLocalTestDb = Boolean(
  process.env.POSTGRES_URL &&
    (process.env.POSTGRES_URL.includes("127.0.0.1") ||
      process.env.POSTGRES_URL.includes("localhost")),
);
const runDbTests = process.env.RUN_DB_TESTS === "1" && isLocalTestDb;

describe.skipIf(!runDbTests)("Round 5 — local test Postgres proofs", () => {
  const suffix = Date.now().toString(36).toUpperCase();
  const msrpCases = [
    { key: "NULL", stored: null as string | null, fgMsrp: "3999.00", override: null as number | null },
    { key: "INT", stored: "4015", fgMsrp: "4015.00", override: null },
    { key: "DEC", stored: "4015.00", fgMsrp: "4015.00", override: null },
    { key: "DIFF", stored: "4015.00", fgMsrp: "3725.00", override: 4280 },
  ].map((c) => ({ ...c, sku: `FIN-QA-R5MSRP-${c.key}-${suffix}` }));
  const hideSku = `FIN-QA-R5HIDE-${suffix}`;
  const createdSkus = [...msrpCases.map((c) => c.sku), hideSku];
  const createdBatchIds: string[] = [];
  const listingIds = new Map<string, string>();
  /** `aluminum_msrp` exactly as Postgres returns it (numeric normalises "4015" → "4015.00"). */
  const dbStored = new Map<string, string | null>();

  beforeAll(async () => {
    setPartnerPortalPolicyOverrideForTest(POLICY_ON);
    const db = getDb();
    for (const c of msrpCases) {
      await db.insert(sku_mappings).values({
        global_sku: c.sku,
        category: "Finished Good",
        item_type: "finished_good",
        original_name: `QA R5 MSRP ${c.key} Side Table`,
        source_file: "vitest-round5",
        is_active: true,
        attributes: c.override != null ? { storefront_aluminum_override: c.override } : {},
        version: 1,
      });
      await db.insert(finished_goods_catalog).values({
        global_sku: c.sku,
        msrp: c.fgMsrp,
        cost: "900.00",
      });
      const [ins] = await db
        .insert(ecommerce_listings)
        .values({
          global_sku: c.sku,
          product_name: `QA R5 MSRP ${c.key} Side Table ${suffix}`,
          storefront_display_title: `QA R5 MSRP ${c.key} Side Table`,
          drawing_section: "Tables",
          collection_label: "Bravada",
          aluminum_msrp: c.stored,
          marketing_description: "Original description",
          subheader_text: "Original subheader",
          gallery_image_urls: [],
          sheet_order: 9997,
          assigned_addons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 150 }],
        })
        .returning({ id: ecommerce_listings.id, aluminumMsrp: ecommerce_listings.aluminum_msrp });
      listingIds.set(c.sku, ins!.id);
      dbStored.set(c.sku, ins!.aluminumMsrp);
    }
    await db.insert(sku_mappings).values({
      global_sku: hideSku,
      category: "Finished Good",
      item_type: "finished_good",
      original_name: "QA R5 Hide Lounger",
      source_file: "vitest-round5",
      is_active: true,
      sync_to_woo: true,
      attributes: {},
      version: 1,
    });
    await db.insert(finished_goods_catalog).values({
      global_sku: hideSku,
      msrp: "1200.00",
      cost: "400.00",
      is_web_visible: true,
    });
  });

  afterAll(async () => {
    setPartnerPortalPolicyOverrideForTest(null);
    const db = getDb();
    await db.delete(portal_audit_log).where(inArray(portal_audit_log.entity_sku, createdSkus));
    if (createdBatchIds.length > 0) {
      await db.delete(portal_audit_log).where(inArray(portal_audit_log.batch_id, createdBatchIds));
    }
    await db.delete(ecommerce_listings).where(inArray(ecommerce_listings.global_sku, createdSkus));
    await db
      .delete(finished_goods_catalog)
      .where(inArray(finished_goods_catalog.global_sku, createdSkus));
    await db.delete(sku_mappings).where(inArray(sku_mappings.global_sku, createdSkus));
    await closeDb();
  });

  const readListing = async (sku: string) => {
    const [row] = await getDb()
      .select()
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.global_sku, sku));
    return row!;
  };

  const copyOnlySave = (c: (typeof msrpCases)[number], aluminumMsrp: string | null, extra = {}) =>
    savePortalProductDetail({
      listingId: listingIds.get(c.sku)!,
      parentSku: c.sku,
      storefrontTitle: `QA R5 MSRP ${c.key} Side Table`,
      description: `Partner copy edit ${c.key}`,
      subheaderText: `Partner subheader ${c.key}`,
      aluminumMsrp,
      surfaceProfile: "Cushion + Frame",
      preserveWpGallery: false,
      freight: { weightLb: "", lengthIn: "", widthIn: "", heightIn: "" },
      ...extra,
    });

  it("getPortalProductDetail exposes the raw stored aluminum_msrp separately from the canonical price", async () => {
    sessionState.current = PARTNER;
    for (const c of msrpCases) {
      const res = await getPortalProductDetail(c.sku, listingIds.get(c.sku)!);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.detail.storedAluminumMsrp).toBe(dbStored.get(c.sku));
      if (c.override != null) expect(res.detail.aluminumMsrpValue).toBe(c.override);
    }
  });

  it("copy-only saves by partner and GHL embed staff succeed across every MSRP state with aluminum_msrp byte-identical", async () => {
    for (const session of [PARTNER, GHL_EMBED]) {
      sessionState.current = session;
      for (const c of msrpCases) {
        const detail = await getPortalProductDetail(c.sku, listingIds.get(c.sku)!);
        expect(detail.ok).toBe(true);
        if (!detail.ok) continue;

        // New drawer: submits the stored column verbatim.
        const verbatim = await copyOnlySave(c, detail.detail.storedAluminumMsrp || null);
        expect(verbatim).toEqual({ ok: true });
        // Un-normalised spelling of the same price ("4015" vs stored "4015.00").
        const literal = await copyOnlySave(c, c.stored);
        expect(literal).toEqual({ ok: true });
        // Older cached drawer: echoes the canonical displayed price.
        const echoed = await copyOnlySave(c, detail.detail.aluminumMsrp);
        expect(echoed).toEqual({ ok: true });
        // Add-ons untouched by a price-locked drawer are omitted entirely.
        const withoutAddons = await copyOnlySave(c, detail.detail.storedAluminumMsrp || null, {
          assignedAddons: undefined,
          applyFamilyAddons: true,
        });
        expect(withoutAddons).toEqual({ ok: true });

        const row = await readListing(c.sku);
        expect(row.aluminum_msrp).toBe(dbStored.get(c.sku));
        expect(row.marketing_description).toBe(`Partner copy edit ${c.key}`);
        expect(row.subheader_text).toBe(`Partner subheader ${c.key}`);
        expect(row.assigned_addons).toEqual([
          { addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 150 },
        ]);
        const [sm] = await getDb()
          .select({ attributes: sku_mappings.attributes })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, c.sku));
        expect(
          (sm!.attributes as Record<string, unknown>).storefront_aluminum_override ?? null,
        ).toBe(c.override);
      }
    }
  });

  it("real aluminumMsrp or add-on priceOverride changes stay Forbidden for non-price-editors with 0 writes", async () => {
    for (const session of [PARTNER, GHL_EMBED]) {
      sessionState.current = session;
      for (const c of msrpCases) {
        const before = await readListing(c.sku);
        const priceEdit = await copyOnlySave(c, "4999.00", { description: "SHOULD_NOT_SAVE" });
        expect(priceEdit.ok).toBe(false);
        if (!priceEdit.ok) expect(priceEdit.error).toMatch(/Forbidden|Admin/);

        const overrideEdit = await copyOnlySave(c, c.stored, {
          description: "SHOULD_NOT_SAVE",
          assignedAddons: [{ addonSku: "ADD-PRO-COV", enabled: true, priceOverride: 1 }],
        });
        expect(overrideEdit.ok).toBe(false);

        const after = await readListing(c.sku);
        expect(after.aluminum_msrp).toBe(before.aluminum_msrp);
        expect(after.marketing_description).toBe(before.marketing_description);
        expect(after.assigned_addons).toEqual(before.assigned_addons);
      }
    }
  });

  it("SuperAdmin can still change aluminum_msrp", async () => {
    sessionState.current = SUPER_ADMIN;
    const c = msrpCases[1]!;
    const res = await copyOnlySave(c, "4100");
    expect(res).toEqual({ ok: true });
    expect((await readListing(c.sku)).aluminum_msrp).toBe("4100.00");
  });

  it("D6: partners may not hide a SKU that is not a standalone candidate", async () => {
    sessionState.current = PARTNER;
    const res = await hideStandaloneFromWebsiteAction({ globalSku: hideSku });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Forbidden/);
    const [sm] = await getDb()
      .select({ syncToWoo: sku_mappings.sync_to_woo })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, hideSku));
    expect(sm!.syncToWoo).toBe(true);
  });

  it("D5 + D4: undo of hide restores is_web_visible + sync_to_woo; partner undo requires ownership", async () => {
    const db = getDb();
    const readFlags = async () => {
      const [row] = await db
        .select({
          syncToWoo: sku_mappings.sync_to_woo,
          isWebVisible: finished_goods_catalog.is_web_visible,
        })
        .from(sku_mappings)
        .leftJoin(
          finished_goods_catalog,
          eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
        )
        .where(eq(sku_mappings.global_sku, hideSku));
      return row!;
    };

    sessionState.current = INTERNAL;
    const hidden = await hideStandaloneFromWebsiteAction({ globalSku: hideSku });
    expect(hidden.ok).toBe(true);
    if (!hidden.ok) return;
    createdBatchIds.push(hidden.batchId);
    expect(await readFlags()).toEqual({ syncToWoo: false, isWebVisible: false });

    // A partner cannot undo Mia's batch (server action) or entry (library).
    sessionState.current = PARTNER;
    const partnerBatch = await undoPortalHarvestBatchAction(hidden.batchId);
    expect(partnerBatch.ok).toBe(false);
    if (!partnerBatch.ok) expect(partnerBatch.error).toMatch(/own session/);
    const [entry] = await db
      .select({ id: portal_audit_log.id })
      .from(portal_audit_log)
      .where(eq(portal_audit_log.batch_id, hidden.batchId));
    const partnerEntry = await undoPortalAuditEntry(
      entry!.id,
      { email: PARTNER.email, label: PARTNER.name },
      { requireActorEmail: PARTNER.email },
    );
    expect(partnerEntry.ok).toBe(false);
    expect(await readFlags()).toEqual({ syncToWoo: false, isWebVisible: false });

    const otherPartnerBatch = await undoPortalAuditBatch(
      hidden.batchId,
      { email: OTHER_PARTNER.email, label: OTHER_PARTNER.name },
      { requireActorEmail: OTHER_PARTNER.email },
    );
    expect(otherPartnerBatch).toMatchObject({ ok: false, undone: 0 });

    sessionState.current = INTERNAL;
    const undone = await undoPortalHarvestBatchAction(hidden.batchId);
    expect(undone).toMatchObject({ ok: true, undone: 1 });
    expect(await readFlags()).toEqual({ syncToWoo: true, isWebVisible: true });
  });

  it("D4: a partner can undo their own batch", async () => {
    const db = getDb();
    const batchId = crypto.randomUUID();
    createdBatchIds.push(batchId);
    const c = msrpCases[2]!;
    const before = await readListing(c.sku);
    await db
      .update(ecommerce_listings)
      .set({ subheader_text: "Partner mutated subheader" })
      .where(eq(ecommerce_listings.global_sku, c.sku));
    await db.insert(portal_audit_log).values({
      actor_email: PARTNER.email,
      actor_label: PARTNER.name,
      action_type: "woo_harvest_applied",
      entity_type: "product",
      entity_id: listingIds.get(c.sku)!,
      entity_sku: c.sku,
      summary: "Round 5 partner-owned edit",
      before_state: { subheader_text: before.subheader_text },
      after_state: { subheader_text: "Partner mutated subheader" },
      undoable: true,
      batch_id: batchId,
    });
    sessionState.current = PARTNER;
    const res = await undoPortalHarvestBatchAction(batchId);
    expect(res).toMatchObject({ ok: true, undone: 1 });
    expect((await readListing(c.sku)).subheader_text).toBe(before.subheader_text);
  });
});
