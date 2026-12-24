import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QBO_KEEPALIVE_REFRESH_WINDOW_MS } from "@/server/integrations/qbo/token-refresh";
import {
  isAllowedQboRealmId,
  isValidQboConnectSecret,
  QBO_OAUTH_COMPLETE_MESSAGE_TYPE,
  stripEnvQuotes,
} from "@/server/integrations/qbo/oauth";
import { renderQboOAuthSuccessHtml } from "@/server/integrations/qbo/oauth-callback-html";
import { deriveQboConnectionStatus } from "@/server/mission-control/qbo-connection";
import { pickDepositAccountsFromChart } from "@/server/integrations/qbo/client";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import {
  runWooLedgerLeg,
  WOO_LEDGER_POSTED_STEP,
  WOO_LEDGER_TRIAGED_STEP,
} from "@/server/woocommerce/ledger-leg";
import { HUB_SYNC_FRESH_MS } from "@/server/stock/hub-sync-freshness";
import { isKatanaSyncLockExpired, SHOWROOM_SYNC_LOCK_TTL_MS } from "@/server/stock/showroom-snapshot";
import {
  computeExecutiveKatanaTokens,
  deriveKatanaStackLamp,
} from "@/server/ecommerce/executive-stack-health";
import { computeKatanaEffectiveTokens } from "@/lib/katana";
import { KATANA_BUCKET_CAPACITY } from "@/server/sre/katana-throttle";
import { flushStagedKatanaFinishAlignments } from "@/server/ecommerce/katana-ssot-flush";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isWebSellable, resolveWooOrder, type SkuRecord } from "@/server/woocommerce/sku-resolver";
import { EMBEDDED_FINISH_SKU_RE, resolveFinishValueToSku } from "@/server/woocommerce/finish-keys";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { filterSwatchesBySurfaceProfile } from "@/server/ecommerce/storefront-swatches";
import {
  assertNoWooVariationBatchErrors,
  buildSurgicalWooPayload,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  consolidatePallets,
  resolveCartItems,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import {
  extractWooShowroomPickupNote,
  mapWooOrderToKatanaSalesOrder,
} from "@/lib/katana";
import {
  clearWooCredentialsCache,
  detectWooHostSwitch,
  normalizeWooHostname,
  resetWooStoreMappingsOnHostSwitch,
  setCachedWooCredentialsOverrideForTest,
} from "@/server/woocommerce/woo-credentials-store";
import { wooBaselineKey } from "@/server/woocommerce/paid-baseline";
import {
  DEFAULT_PARTNER_PORTAL_POLICY,
  isPartnerSession,
  loadPartnerPortalPolicy,
  redactListingForPartner,
  setPartnerPortalPolicyOverrideForTest,
} from "@/server/ecommerce/partner-portal-access";
import {
  mintEmbedSessionToken,
  signEmbedSessionToken,
} from "@/lib/embed-auth";
import { POST as refreshEmbedPost } from "@/app/api/embed/refresh-token/route";
import { GET as partnerDownloadGet } from "@/app/api/partner/primeview-handoff/download/route";
import { POST as wooProvisionPost } from "@/app/api/ecommerce/woo-provision/route";
import { GET as wooPullFeedGet } from "@/app/api/ecommerce/woo-pull-feed/route";
import { POST as wooWebhookPost } from "@/app/api/webhooks/woocommerce/route";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

afterEach(() => {
  clearWooCredentialsCache();
  setPartnerPortalPolicyOverrideForTest(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Strike L — WS1: Permanent QBO Auth, Keep-Alive, Woo Deposit Ledger & Clover P: Fix", () => {
  it("sanitizes QBO env credentials, realm IDs, and connect secrets against quotes and CRLF", () => {
    expect(stripEnvQuotes('  "client-id-abc"\r\n')).toBe("client-id-abc");
    expect(stripEnvQuotes(" 'secret-xyz'\n ")).toBe("secret-xyz");

    vi.stubEnv("QBO_EXPECTED_REALM_ID", ' "9341457777873239"\r\n ');
    expect(isAllowedQboRealmId(' "9341457777873239"\r\n')).toBe(true);
    expect(isAllowedQboRealmId("99999")).toBe(false);

    vi.stubEnv("QBO_CONNECT_SECRET", ' "top-secret-connect"\r\n ');
    expect(isValidQboConnectSecret("top-secret-connect\r\n")).toBe(true);
    expect(isValidQboConnectSecret("wrong")).toBe(false);
  });

  it("never reports QBO as Expired solely because 60m access_token passed expires_at when refresh_token exists", () => {
    const pastAccess = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const activeWithRefresh = deriveQboConnectionStatus({
      expiresAt: pastAccess,
      hasRefreshToken: true,
      now: new Date(),
    });
    expect(activeWithRefresh).toBe("Connected");
    expect(activeWithRefresh).not.toBe("Expired");

    const trulyFailed = deriveQboConnectionStatus({
      expiresAt: pastAccess,
      hasRefreshToken: true,
      now: new Date(),
      refreshFailed: true,
    });
    expect(trulyFailed).toBe("Expired");
  });

  it("posts ccpatio:qbo-oauth-complete to window.opener and calls window.close() with navigation fallback", () => {
    const html = renderQboOAuthSuccessHtml({
      returnHref: "/embed/admin/master-catalog",
    });
    expect(html).toContain(QBO_OAUTH_COMPLETE_MESSAGE_TYPE);
    expect(html).toContain("window.opener");
    expect(html).toContain("window.close()");

    const stripSrc = readRepoFile(
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
    );
    expect(stripSrc).toContain("QBO_OAUTH_COMPLETE_MESSAGE_TYPE");
  });

  it("registers qbo-token-keepalive (*/45 * * * *), FOR UPDATE mutex lock, and ?minorversion=75", () => {
    expect(QBO_KEEPALIVE_REFRESH_WINDOW_MS).toBe(20 * 60 * 1000);
    const inngestRoute = readRepoFile("src/app/api/inngest/route.ts");
    const inngestFns = readRepoFile("src/inngest/functions.ts");
    const refreshSrc = readRepoFile("src/server/integrations/qbo/token-refresh.ts");
    const probeSrc = readRepoFile("src/server/integrations/qbo/live-token-probe.ts");

    expect(inngestRoute).toContain("qboTokenKeepalive");
    expect(inngestFns).toContain('id: "qbo-token-keepalive"');
    expect(inngestFns).toContain("*/45 * * * *");
    expect(refreshSrc).toContain('pg_advisory_xact_lock');
    expect(refreshSrc).toContain('.for("update")');
    expect(probeSrc).toContain("minorversion=75");
  });

  it("fail-closes deposit accounts when env ids are missing (no Undeposited Funds auto-discovery) and parks QBO errors in ledger_triage without failing saga", async () => {
    const discovered = pickDepositAccountsFromChart(
      [
        {
          id: "41",
          name: "Payments to Deposit",
          fullyQualifiedName: "Payments to Deposit",
          accountType: "Other Current Asset",
          accountSubType: "UndepositedFunds",
          active: true,
        },
        {
          id: "88",
          name: "Customer Deposits",
          fullyQualifiedName: "Customer Deposits",
          accountType: "Other Current Liability",
          accountSubType: "TrustAccountsLiabilities",
          active: true,
        },
      ],
      {},
    );
    expect(discovered.clearingAccountId).toBeNull();
    expect(discovered.customerDepositsAccountId).toBeNull();

    const picked = pickDepositAccountsFromChart([], {
      QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "88",
    });
    expect(picked.clearingAccountId).toBe("41");
    expect(picked.customerDepositsAccountId).toBe("88");

    vi.stubEnv("WOO_LEDGER_MODE", "live");
    vi.stubEnv("QBO_LEDGER_MODE", "live");
    // PR #13.1: lane flags alone never POST; ORDER_PIPELINE_MODE=live is the single master.
    vi.stubEnv("ORDER_PIPELINE_MODE", "log");
    expect(canPostToQbo("woo")).toBe(false);
    vi.stubEnv("ORDER_PIPELINE_MODE", "live");
    vi.stubEnv("QBO_LEDGER_KILL_SWITCH", "");
    expect(canPostToQbo("woo")).toBe(true);

    const parked: unknown[] = [];
    const postedReceipts: unknown[] = [];
    const sagaSteps: string[] = [];
    const mockStore = {
      setStatus: async (_type: string, _id: string, _status: string, opts?: { currentStep?: string }) => {
        if (opts?.currentStep) sagaSteps.push(opts.currentStep);
      },
    };
    const sampleOrder = {
      id: 7711,
      total: "1595.00",
      shipping_total: "395.00",
      total_tax: "0.00",
      currency: "USD",
      date_paid: "2026-11-29T12:00:00Z",
      transaction_id: "tx-7711",
      billing: {
        first_name: "Jane",
        last_name: "Patio",
        email: "jane@example.com",
      },
      line_items: [{ id: 1, name: "Chair", quantity: 1, sku: "FIN-TEST", total: "1200.00" }],
    };

    // PR #13.1 Path B dual watermark: #7711 (<= WOO_LIVE_MIN_ORDER_ID floor 30885) never POSTs.
    vi.stubEnv("WOO_LIVE_CUTOVER_AT_ISO", "2026-11-01T00:00:00.000Z");
    const legacyPosts: unknown[] = [];
    const belowFloor = await runWooLedgerLeg({
      order: { ...sampleOrder, date_created_gmt: "2026-11-29T11:59:00" },
      orderNo: "WOO-7711",
      mode: "live",
      qboMode: "live",
      store: mockStore as never,
      qboDeps: {
        resolveAccounts: async () => ({
          clearingAccountId: "41",
          clearingAccountName: "Payments to Deposit",
          customerDepositsAccountId: "88",
          customerDepositsAccountName: "Customer Deposits",
        }),
        findOrCreateCustomer: async () => ({ id: "501", displayName: "Jane Patio" }),
        findExistingByDocNumber: async () => null,
        postJournalEntry: async (payload) => {
          legacyPosts.push(payload);
          return { journalEntryId: "never", docNumber: null };
        },
        recordPostedReceipt: async () => undefined,
        recordTriageReceipt: async () => undefined,
      },
    });
    expect(belowFloor).toMatchObject({
      marker: WOO_LEDGER_TRIAGED_STEP,
      admissionReason: "woo_order_id_at_or_below_WOO_LIVE_MIN_ORDER_ID",
    });
    expect(legacyPosts).toHaveLength(0);

    // Happy path: an admitted post-cutover order, idempotent DocNumber = WOO-DEP-31711
    const okRes = await runWooLedgerLeg({
      order: { ...sampleOrder, id: 31711, date_created_gmt: "2026-11-29T11:59:00" },
      orderNo: "WOO-31711",
      mode: "live",
      qboMode: "live",
      store: mockStore as never,
      qboDeps: {
        resolveAccounts: async () => ({
          clearingAccountId: "41",
          clearingAccountName: "Payments to Deposit",
          customerDepositsAccountId: "88",
          customerDepositsAccountName: "Customer Deposits",
        }),
        findOrCreateCustomer: async () => ({ id: "501", displayName: "Jane Patio" }),
        findExistingByDocNumber: async () => null,
        postJournalEntry: async (payload) => {
          expect(payload.DocNumber).toBe("WOO-DEP-31711");
          return { journalEntryId: "je-9001", docNumber: "WOO-DEP-31711" };
        },
        recordPostedReceipt: async (rec) => {
          postedReceipts.push(rec);
        },
        recordTriageReceipt: async (t) => {
          parked.push(t);
        },
      },
    });
    expect(okRes).toMatchObject({
      mode: "live",
      dryRun: false,
      marker: WOO_LEDGER_POSTED_STEP,
      qboJournalEntryId: "je-9001",
    });
    expect(postedReceipts).toHaveLength(1);
    expect(parked).toHaveLength(0);

    // Defense-in-depth: QBO throws -> parks in ledger_triage and NEVER throws!
    const triageRes = await runWooLedgerLeg({
      order: sampleOrder,
      orderNo: "WOO-7711",
      mode: "live",
      qboMode: "live",
      store: mockStore as never,
      qboDeps: {
        resolveAccounts: async () => {
          throw new Error("Intuit 503 Maintenance");
        },
        findOrCreateCustomer: async () => ({ id: "501", displayName: "Jane Patio" }),
        findExistingByDocNumber: async () => null,
        postJournalEntry: async () => ({ journalEntryId: "unused", docNumber: null }),
        recordPostedReceipt: async () => undefined,
        recordTriageReceipt: async (t) => {
          parked.push(t);
        },
      },
    });
    expect(triageRes.marker).toBe(WOO_LEDGER_TRIAGED_STEP);
    expect(parked).toHaveLength(1);
  });

  it("passes barePaymentId (never P:...) to fetchCloverPaymentHydration and skips Woo gateway payments in clover-sync.ts", () => {
    const cloverSrc = readRepoFile("src/inngest/clover-sync.ts");
    expect(cloverSrc).toContain("fetchCloverPaymentHydration(merchantId, barePaymentId)");
    expect(cloverSrc).not.toContain("fetchCloverPaymentHydration(merchantId, paymentId)");
    expect(cloverSrc).toContain("isWooCommerceCloverOrder");
    expect(cloverSrc).toContain("isPreCutoverPayment");
    expect(cloverSrc).toContain("PRE_CUTOVER_TRIAGE_REASON");
  });
});

describe("Strike L — WS2: 24/7 Autonomous Zero-Touch Katana Sync & Lock Self-Heal", () => {
  it("registers katana-autonomous-heartbeat (*/15 * * * *) + ccpatio/katana.sync.requested and 3m lock expiry", async () => {
    const inngestRoute = readRepoFile("src/app/api/inngest/route.ts");
    const inngestFns = readRepoFile("src/inngest/functions.ts");
    const webhookSrc = readRepoFile("src/app/api/webhooks/katana/route.ts");

    expect(inngestRoute).toContain("katanaAutonomousHeartbeat");
    expect(inngestFns).toContain('id: "katana-autonomous-heartbeat"');
    expect(inngestFns).toContain("*/15 * * * *");
    expect(inngestFns).toContain("ccpatio/katana.sync.requested");
    expect(webhookSrc).toContain("KATANA_SYNC_REQUESTED_EVENT");
    expect(webhookSrc).not.toContain("@/lib/katana");

    expect(SHOWROOM_SYNC_LOCK_TTL_MS).toBe(3 * 60 * 1000);
    expect(HUB_SYNC_FRESH_MS).toBe(195 * 60 * 1000); // Phase 1 F6: 180m cron + 15m grace

    const nowMs = Date.now();
    expect(
      isKatanaSyncLockExpired(new Date(nowMs - 4 * 60 * 1000), nowMs),
    ).toBe(true);
    expect(
      isKatanaSyncLockExpired(new Date(nowMs - 60 * 1000), nowMs),
    ).toBe(false);

    vi.stubEnv("DOWNSTREAM_MUTATIONS", "false");
    const flushNoop = await flushStagedKatanaFinishAlignments();
    expect(flushNoop).toMatchObject({ downstreamMutations: false, flushed: 0 });
  });

  it("computes dynamic wall-clock rate-limit tokens (60.00 after 60s idle, never stale 2.00) and 45m Healthy lamp", () => {
    expect(KATANA_BUCKET_CAPACITY).toBe(60);
    const nowMs = 1_700_000_060_000;
    const sixtySecAgo = new Date(1_700_000_000_000);
    expect(
      computeKatanaEffectiveTokens({
        storedTokens: 2,
        updatedAt: sixtySecAgo,
        nowMs,
      }),
    ).toBe(60);
    expect(
      computeExecutiveKatanaTokens({
        storedTokens: 2,
        updatedAt: sixtySecAgo,
        nowMs,
      }),
    ).toBe(60);

    const thirtyMinAgo = new Date(nowMs - 30 * 60 * 1000);
    expect(
      deriveKatanaStackLamp({
        lastSyncedAt: thirtyMinAgo,
        nowMs,
      }),
    ).toBe("Healthy");
  });
});

describe("Strike L — WS3: Catalog, BOM, Swatches, Variation Batch Safety, Plugin v1.5.5 & Shipping", () => {
  it("accepts all 32 canonical finishes in isWebSellable and swaps RM-FAB-GENERIC on throw-pillow add-on MOs", async () => {
    for (const f of ECOMMERCE_32_FINISHES) {
      expect(
        isWebSellable({
          sku: f.sku,
          attributes: {},
        }),
      ).toBe(true);
    }

    const records = new Map<string, SkuRecord>([
      [
        "FIN-SOFA-TEST",
        {
          sku: "FIN-SOFA-TEST",
          itemType: "finished_good",
          isActive: true,
          syncToWoo: true,
          katanaVariantId: 1001,
          attributes: { web_sellable: true },
          hasCatalogRow: true,
          hasActiveListing: true,
        },
      ],
      [
        "FIN-SQB-MIS-21X21",
        {
          sku: "FIN-SQB-MIS-21X21",
          itemType: "finished_good",
          isActive: true,
          syncToWoo: true,
          katanaVariantId: 2002,
          attributes: { web_sellable: true },
          hasCatalogRow: true,
          hasActiveListing: true,
          isStorefrontAddon: true,
        },
      ],
      [
        "FAB-CAN-WHI",
        {
          sku: "FAB-CAN-WHI",
          itemType: "raw_material",
          isActive: true,
          syncToWoo: false,
          katanaVariantId: 3003,
          attributes: {},
          hasCatalogRow: false,
          hasActiveListing: false,
        },
      ],
      [
        "PWD-WHITE",
        {
          sku: "PWD-WHITE",
          itemType: "raw_material",
          isActive: true,
          syncToWoo: false,
          katanaVariantId: 4004,
          attributes: {},
          hasCatalogRow: false,
          hasActiveListing: false,
        },
      ],
      [
        "RM-FAB-GENERIC",
        {
          sku: "RM-FAB-GENERIC",
          itemType: "raw_material",
          isActive: true,
          syncToWoo: false,
          katanaVariantId: 23178514,
          attributes: {},
          hasCatalogRow: false,
          hasActiveListing: false,
        },
      ],
      [
        "RM-PWD-GENERIC",
        {
          sku: "RM-PWD-GENERIC",
          itemType: "raw_material",
          isActive: true,
          syncToWoo: false,
          katanaVariantId: 9999,
          attributes: {},
          hasCatalogRow: false,
          hasActiveListing: false,
        },
      ],
    ]);

    const parsed = parseWooOrderWebhook({
      id: 8801,
      status: "processing",
      currency: "USD",
      date_paid: "2026-11-29T12:00:00Z",
      total: "2190.00",
      line_items: [
        {
          id: 1,
          name: "Test Sofa",
          product_id: 10,
          variation_id: 0,
          quantity: 1,
          sku: "FIN-SOFA-TEST",
          total: "2190.00",
          meta_data: [
            { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
            { key: "Cushion Fabric", value: "Canvas White" },
            { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
            { key: "Frame Finish", value: "White" },
            {
              key: "_ccpatio_addons_selected_json",
              value: JSON.stringify([
                { addonSku: "FIN-SQB-MIS-21X21", label: '21" Pillow', qty: 2, unitPriceDelta: 95 },
              ]),
            },
          ],
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const res = await resolveWooOrder(
      parsed.data,
      {
        lookupSkus: async () => records,
        resolveAliases: async () => new Map(),
        isThirdParty: async () => false,
        recipeSkus: async (sku: string) => {
          if (sku === "FIN-SOFA-TEST") return ["RM-FAB-GENERIC", "RM-PWD-GENERIC"];
          if (sku === "FIN-SQB-MIS-21X21") return ["RM-FAB-GENERIC"];
          return [];
        },
      },
      { requireKatanaIds: true },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const pillowLine = res.lines.find((l) => l.spec.sku === "FIN-SQB-MIS-21X21");
      expect(pillowLine).toBeDefined();
      expect(pillowLine?.finishes).toEqual([
        expect.objectContaining({
          slot: "fabric",
          sku: "FAB-CAN-WHI",
          placeholderSku: "RM-FAB-GENERIC",
          mode: "swap",
        }),
      ]);
    }
  });

  it("maps all 32 finish display names, preserves STN-DKT-AUR1.2 decimal SKUs, separates White powder from Canvas White, and dedupes matching APF + _ccpatio_* meta", () => {
    expect("Aura 15 (STN-DKT-AUR1.2)".match(EMBEDDED_FINISH_SKU_RE)?.[1]?.toUpperCase()).toBe(
      "STN-DKT-AUR1.2",
    );
    expect(resolveFinishValueToSku("Aura (STN-DKT-AUR1.2)", "dekton")).toBe("DKT-AURA");
    expect(resolveFinishValueToSku("Aura (STN-DKT-AUR1.2)", "dekton")).not.toBe("DKT-AUR1");
    expect(resolveFinishValueToSku("White", "powder_coat")).toBe("PWD-WHITE");
    expect(resolveFinishValueToSku("Black", "powder_coat")).toBe("PWD-BLACK");
    expect(resolveFinishValueToSku("Canvas White", "fabric")).toBe("FAB-CAN-WHI");
    expect(resolveFinishValueToSku("White", "fabric")).not.toBe("FAB-CAN-WHI");
    expect(resolveFinishValueToSku("Black", "fabric")).not.toBe("FAB-CAN-BLK");

    for (const def of ECOMMERCE_32_FINISHES) {
      const slot =
        def.category === "dekton"
          ? "dekton"
          : def.category === "powder"
            ? "powder_coat"
            : "fabric";
      expect(resolveFinishValueToSku(def.displayName, slot)).toBeTruthy();
    }

    const parsed = parseWooOrderWebhook({
      id: 8802,
      status: "processing",
      currency: "USD",
      line_items: [
        {
          id: 1,
          name: "Chair",
          product_id: 1,
          variation_id: 0,
          quantity: 1,
          sku: "FIN-CHAIR-1",
          meta_data: [
            { key: "Select Cushion Fabric", value: "Canvas White (+$0.00)" },
            { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
            { key: "Select Powder Coat", value: "White" },
            { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
          ],
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const extracted = extractWooLineSpecs(parsed.data);
      expect(extracted.issues).toHaveLength(0);
      expect(extracted.specs[0]?.finishes).toEqual({
        fabric: "FAB-CAN-WHI",
        powder_coat: "PWD-WHITE",
      });
    }
  });

  it("includes global attribute IDs on variations, splits update vs create, preserves multi-image WP galleries, and filters swatches by surface_profile", () => {
    const dektonFiltered = filterSwatchesBySurfaceProfile("Dekton Tabletop + Frame", {
      fabricJson: '[{"sku":"FAB-CAN-WHI"}]',
      powderJson: '[{"sku":"PWD-WHITE"}]',
      dektonJson: '[{"sku":"DKT-AURA"}]',
    });
    expect(dektonFiltered).toEqual({
      fabricSwatchesJson: "[]",
      powderSwatchesJson: '[{"sku":"PWD-WHITE"}]',
      dektonSwatchesJson: '[{"sku":"DKT-AURA"}]',
    });

    const parent: HubParentInput = {
      wooProductId: "500",
      sku: "FIN-TBL-PARENT",
      name: "Dekton Dining Table",
      status: "publish",
      productType: "variable",
      surfaceProfile: "Dekton Tabletop + Frame",
      heroImageUrl: "https://cdn.example.com/single-thumb.jpg",
      existingImages: [
        { id: 1, src: "https://wp.example.com/1.jpg" },
        { id: 2, src: "https://wp.example.com/2.jpg" },
        { id: 3, src: "https://wp.example.com/3.jpg" },
      ],
      fabricSwatchesJson: '[{"sku":"FAB-CAN-WHI"}]',
      powderSwatchesJson: '[{"sku":"PWD-WHITE"}]',
      dektonSwatchesJson: '[{"sku":"DKT-AURA"}]',
      globalAttributeIds: {
        "Select Size": 11,
        "Select Configuration": 14,
      },
      existingVariationIdsBySku: {
        "FIN-TBL-72": 901,
      },
      variations: [
        {
          sku: "FIN-TBL-72",
          regularPrice: 3200,
          weightLb: 110,
          lengthIn: 76,
          widthIn: 40,
          heightIn: 18,
          sizeLabel: '72" × 36"',
          configLabel: "Dining Height",
        },
        {
          sku: "FIN-TBL-84",
          regularPrice: 3600,
          weightLb: 125,
          lengthIn: 88,
          widthIn: 40,
          heightIn: 18,
          sizeLabel: '84" × 36"',
          configLabel: "Counter Height",
        },
      ],
    };

    const built = buildSurgicalWooPayload(
      parent,
      { weightUnit: "lb", dimensionUnit: "in" },
      { includeCopy: false },
    );
    // Phase 5.1: a single Hub hero replaces only slot 0 — the other WP gallery
    // attachments are preserved by id (the hero is no longer dropped).
    expect(built.product.images).toEqual([
      { src: "https://cdn.example.com/single-thumb.jpg" },
      { id: 2 },
      { id: 3 },
    ]);
    expect(built.variationBatch.update).toHaveLength(1);
    expect(built.variationBatch.update[0]).toMatchObject({
      id: 901,
      sku: "FIN-TBL-72",
      attributes: [
        { id: 11, name: "Select Size", option: '72" × 36"' },
        { id: 14, name: "Select Configuration", option: "Dining Height" },
      ],
    });
    expect(built.variationBatch.create).toHaveLength(1);
    expect(built.variationBatch.create[0]).toMatchObject({
      sku: "FIN-TBL-84",
      attributes: [
        { id: 11, name: "Select Size", option: '84" × 36"' },
        { id: 14, name: "Select Configuration", option: "Counter Height" },
      ],
    });

    const metaMap = new Map(
      (built.product.meta_data as Array<{ key: string; value: string }>).map((m) => [
        m.key,
        m.value,
      ]),
    );
    expect(metaMap.get("acf_fabric_swatches_json")).toBe("[]");
    expect(metaMap.get("acf_dekton_swatches_json")).toBe('[{"sku":"DKT-AURA"}]');

    expect(() =>
      assertNoWooVariationBatchErrors({
        create: [{ sku: "FIN-TBL-84", error: { code: "product_invalid_sku", message: "Duplicate SKU" } }],
      }),
    ).toThrow(/Duplicate SKU/);
  });

  it("ships ccpatio-hub-shipping.zip v1.7.0 with 12s timeout, wc_attribute_taxonomy_name_by_id, surface_profile swatch filter, and White powder guard", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.7.0");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.7.0");
    const php = buildCcpatioHubShippingPhp({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "sec",
      pullToken: "tok",
    });
    expect(php).toContain("'default' => '12'");
    expect(php).toContain("get_option( 'timeout_sec', 10 )");
    expect(php).toContain("ccpatio_hub_filter_swatches_by_profile");
    expect(php).toContain("ccpatio_hub_row_matches_slot");
    expect(php).toContain("'white'         => 'PWD-WHITE'");
    expect(php).not.toContain("wc_attribute_taxonomy_name( 'select-size' );\n                        $face_tax");
  });

  it("eliminates phantom 90-lb crates on add-ons, blocks >90\" crate co-stacking, uses closed-box umbrella dims, and stamps SHOWROOM PICKUP on Katana SO", () => {
    const alias = new Map<string, string>();
    const dims = new Map<string, CatalogDimRow>([
      [
        "FIN-SOFA-84",
        {
          globalSku: "FIN-SOFA-84",
          lengthIn: 84,
          widthIn: 36,
          heightIn: 32,
          weightLb: 120,
          shipMode: "ltl",
          ltlClass: "175",
        },
      ],
    ]);
    const cartResolved = resolveCartItems(
      [
        { sku: "FIN-SOFA-84", quantity: 1 },
        { sku: "ADD-QDR-COR", quantity: 2 },
        { sku: "ADD-PRO-COV", quantity: 1 },
        { sku: "FIN-SQB-MIS-21X21", quantity: 2 },
      ],
      alias,
      dims,
    );
    const packed = consolidatePallets(cartResolved);
    expect(packed.pallets).toHaveLength(1); // 0 extra pallets for foam + cover + pillows!
    expect(packed.pallets[0]?.contentWeightLb).toBe(120 + 0 + 8 + 8);

    // Closed-box umbrellas
    const umbResolved = resolveCartItems(
      [
        { sku: "FIN-MLN-UMB-108", quantity: 1 },
        { sku: "FIN-CAN-UMB-120", quantity: 1 },
      ],
      alias,
      new Map(),
    );
    expect(umbResolved[0]).toMatchObject({ lengthIn: 88, widthIn: 12, heightIn: 12, weightLb: 35 });
    expect(umbResolved[1]).toMatchObject({ lengthIn: 90, widthIn: 18, heightIn: 18, weightLb: 95 });

    // Oversized >90" crates never co-stack or clamp to 90"
    const oversizedPacked = consolidatePallets([
      {
        sku: "FIN-TBL-108",
        canonicalSku: "FIN-TBL-108",
        quantity: 1,
        lengthIn: 112,
        widthIn: 38,
        heightIn: 18,
        weightLb: 145,
        freightClass: "175",
        shipMode: "ltl",
        usedFallbackDims: false,
        volumeIn3: 112 * 38 * 18,
      },
      {
        sku: "FIN-OTT-30",
        canonicalSku: "FIN-OTT-30",
        quantity: 1,
        lengthIn: 32,
        widthIn: 32,
        heightIn: 18,
        weightLb: 35,
        freightClass: "175",
        shipMode: "ltl",
        usedFallbackDims: false,
        volumeIn3: 32 * 32 * 18,
      },
    ]);
    expect(oversizedPacked.pallets).toHaveLength(2);
    expect(oversizedPacked.pallets[0]?.lengthIn).toBe(112);
    expect(oversizedPacked.pallets[0]?.oversized).toBe(true);

    // Showroom Pickup Katana SO stamp
    const pickupOrder = parseWooOrderWebhook({
      id: 9105,
      status: "processing",
      currency: "USD",
      shipping_lines: [
        {
          id: 1,
          method_id: "ccpatio_hub_shipping",
          method_title: "Showroom Pickup — Scottsdale, AZ (15037 N Scottsdale Rd)",
          total: "0.00",
          meta_data: [{ key: "_ccpatio_rate_source", value: "showroom_pickup" }],
        },
      ],
      line_items: [{ id: 1, name: "Ottoman", product_id: 1, variation_id: 0, quantity: 1, sku: "FIN-OTT-30" }],
    });
    expect(pickupOrder.ok).toBe(true);
    if (pickupOrder.ok) {
      expect(extractWooShowroomPickupNote(pickupOrder.data)).toContain("SHOWROOM PICKUP — Scottsdale");
      const so = mapWooOrderToKatanaSalesOrder(pickupOrder.data);
      expect(so.additionalInfo).toContain("SHOWROOM PICKUP — Scottsdale, AZ");
    }
  });
});

describe("Strike L — WS4: Cutover Safety (ccpatiodev -> ccpatio.com) & Auth / Kill-Switch Hardening", () => {
  it("detects store host switch, resets woo_product_id + channel_sync, namespaces wooBaselineKey, and rejects x-wc-webhook-source mismatch", async () => {
    expect(normalizeWooHostname("https://www.CCPatio.com/wp-json/wc/v3")).toBe("ccpatio.com");
    expect(
      detectWooHostSwitch("https://ccpatiodev2.primeview.com", "https://ccpatio.com"),
    ).toEqual({
      switched: true,
      previousHost: "ccpatiodev2.primeview.com",
      nextHost: "ccpatio.com",
    });
    expect(
      detectWooHostSwitch("https://www.ccpatio.com", "https://ccpatio.com"),
    ).toEqual({
      switched: false,
      previousHost: "ccpatio.com",
      nextHost: "ccpatio.com",
    });

    let updatedNull = false;
    let deletedChannel = false;
    const mockDb = {
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          expect(vals.woo_product_id).toBeNull();
          return {
            where: async () => {
              updatedNull = true;
            },
          };
        },
      }),
      delete: () => ({
        where: async () => {
          deletedChannel = true;
        },
      }),
    };
    await resetWooStoreMappingsOnHostSwitch(mockDb as never);
    expect(updatedNull).toBe(true);
    expect(deletedChannel).toBe(true);

    expect(wooBaselineKey(1042)).toBe("woo-paid-baseline:1042");
    expect(wooBaselineKey(1042, "https://ccpatio.com/")).toBe(
      "woo-paid-baseline:ccpatio.com:1042",
    );

    // Webhook source mismatch -> 403 before touching DB
    vi.stubEnv("WOOCOMMERCE_WEBHOOK_SECRET", "wh-secret-cutover");
    setCachedWooCredentialsOverrideForTest({
      baseUrl: "https://ccpatio.com",
      consumerKey: "ck_prod",
      consumerSecret: "cs_prod",
      updatedByEmail: "rob@ccpatio.com",
      updatedAt: "2026-11-29T00:00:00Z",
    });
    const rawBody = JSON.stringify({ id: 1042, status: "processing", line_items: [] });
    const sig = createHmac("sha256", "wh-secret-cutover").update(rawBody, "utf8").digest("base64");
    const mismatchRes = await wooWebhookPost(
      new Request("https://hub.ccpatio.com/api/webhooks/woocommerce", {
        method: "POST",
        headers: {
          "x-wc-webhook-signature": sig,
          "x-wc-webhook-topic": "order.updated",
          "x-wc-webhook-source": "https://ccpatiodev2.primeview.com/",
        },
        body: rawBody,
      }),
    );
    expect(mismatchRes.status).toBe(403);
    expect(await mismatchRes.json()).toMatchObject({
      error: "source_host_mismatch",
      sourceHost: "ccpatiodev2.primeview.com",
      expectedHost: "ccpatio.com",
    });

    // No hardcoded ccpatiodev2.primeview.com in portal UI components
    expect(
      readRepoFile("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx"),
    ).not.toContain("ccpatiodev2.primeview.com");
    expect(
      readRepoFile("src/app/partner/primeview-handoff/PartnerHandoffClient.tsx"),
    ).not.toContain("ccpatiodev2.primeview.com");
  });

  it("redacts cost/vendor fields for partners, gates Training Hub + Catalog actions, and enforces fail-closed partner_portal_policy.enabled across API & refresh-token routes", async () => {
    // PR #17A: allowlisted Trusted Live Push / SuperAdmin emails elevate even with partner_ecommerce.
    expect(isPartnerSession({ email: "johns@primeview.com", ghl_role: "partner_ecommerce" })).toBe(false);
    expect(isPartnerSession({ email: "yardi@primeview.com", ghl_role: "partner_ecommerce" })).toBe(false);
    expect(isPartnerSession({ email: "vendor@example.com", ghl_role: "partner_ecommerce" })).toBe(true);
    expect(isPartnerSession({ email: "mia@ccpatio.com", ghl_role: null })).toBe(false);
    expect(isPartnerSession({ email: "ghl-embed@ccpatio.com", ghl_role: "ghl_embed" })).toBe(false);

    const redacted = redactListingForPartner({
      id: "1",
      baseCost: "420.00",
      cost: "485.00",
      thirdParty: {
        vendorName: "Secret Vendor",
        vendorSku: "SV-99",
        wholesaleCost: "390.00",
      },
    });
    expect(redacted.baseCost).toBeNull();
    expect(redacted.cost).toBeNull();
    expect(redacted.thirdParty).toEqual({
      vendorName: null,
      vendorSku: null,
      wholesaleCost: null,
    });

    const trainingPage = readRepoFile("src/app/embed/training/page.tsx");
    expect(trainingPage).toContain("resolveMasterCatalogEmbedAuth");
    expect(trainingPage).toContain("ExecutiveAuthGate");

    const actionsSrc = readRepoFile("src/app/embed/admin/master-catalog/actions.ts");
    expect(actionsSrc).toContain("Only CC Patio internal operators can update WooCommerce REST credentials.");
    expect(actionsSrc).toContain("redactListingForPartner");

    // Partner Kill-Switch paused -> blocks partner refresh-token, download, woo-provision, and partner-token pull-feed
    vi.stubEnv("GHL_EMBED_SECRET", "strike-l-embed-secret");
    vi.stubEnv("PRIMEVIEW_HANDOFF_TOKEN", "strike-l-partner-token");
    vi.stubEnv("WOO_SHIPPING_QUOTE_SECRET", "strike-l-ship-secret");
    setPartnerPortalPolicyOverrideForTest({
      ...DEFAULT_PARTNER_PORTAL_POLICY,
      enabled: false,
    });

    // Use a non-allowlisted partner email so the kill-switch still applies
    // (Trusted Live Push / SuperAdmin emails elevate under PR #17A).
    const partnerJwt = await signEmbedSessionToken("strike-l-embed-secret", undefined, {
      email: "agency@primeview.com",
      name: "Agency",
      role: "partner_ecommerce",
    });
    const internalJwt = await mintEmbedSessionToken("strike-l-embed-secret");

    const refreshBlocked = await refreshEmbedPost(
      new Request("https://hub.ccpatio.com/api/embed/refresh-token", {
        method: "POST",
        headers: { "x-ccpatio-embed-token": partnerJwt },
      }),
    );
    expect(refreshBlocked.status).toBe(403);

    const refreshInternalOk = await refreshEmbedPost(
      new Request("https://hub.ccpatio.com/api/embed/refresh-token", {
        method: "POST",
        headers: { "x-ccpatio-embed-token": internalJwt },
      }),
    );
    expect(refreshInternalOk.status).toBe(200);

    const downloadBlocked = await partnerDownloadGet(
      new Request(
        "https://hub.ccpatio.com/api/partner/primeview-handoff/download?token=strike-l-partner-token&artifact=finishes-json",
      ),
    );
    expect(downloadBlocked.status).toBe(403);

    const provBlocked = await wooProvisionPost(
      new Request("https://hub.ccpatio.com/api/ecommerce/woo-provision", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ccpatio-embed-token": partnerJwt,
        },
        body: JSON.stringify({ mode: "apply" }),
      }),
    );
    expect(provBlocked.status).toBe(401);

    const pullPartnerBlocked = await wooPullFeedGet(
      new Request(
        "https://hub.ccpatio.com/api/ecommerce/woo-pull-feed?token=strike-l-partner-token&limit=1",
      ),
    );
    expect(pullPartnerBlocked.status).toBe(401);

    // Fail-closed DB check when POSTGRES_URL is unset -> default enabled when no override
    setPartnerPortalPolicyOverrideForTest(null);
    vi.stubEnv("POSTGRES_URL", "");
    const fallbackNoDb = await loadPartnerPortalPolicy();
    expect(fallbackNoDb.enabled).toBe(true);
  });
});
