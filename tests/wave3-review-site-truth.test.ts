import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { katana_showroom_snapshot, katana_sync_meta, portal_audit_log } from "@/server/db/schema";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const h = vi.hoisted(() => ({
  syncMetaRows: [] as Array<{ id: string; last_synced_at: Date | null; last_error: string | null; row_count: number }>,
  snapshotRows: [] as Array<Record<string, unknown>>,
  auditRows: [] as Array<Record<string, unknown>>,
  lastAuditWhere: null as unknown,
  lastAuditLimit: null as number | null,
  storageObjects: new Map<string, { bytes: Uint8Array; contentType?: string }>(),
  removedObjects: [] as string[],
  upsertCalls: [] as Array<{ bucket: string; path: string; bytes: Buffer; contentType: string }>,
  listingUpdates: [] as Array<Record<string, unknown>>,
  writtenAudits: [] as Array<Record<string, unknown>>,
  dbExecuteCalls: 0,
  embedFetchCalls: [] as Array<{ url: string; init?: RequestInit }>,
  salesActionCalls: 0,
  salesActionResult: null as Record<string, unknown> | null,
}));

vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    execute: async () => {
      h.dbExecuteCalls += 1;
      return [];
    },
    select: () => {
      let table: unknown = null;
      let whereClause: unknown = null;
      let limitVal: number | null = null;
      const q: Record<string, unknown> = {
        from: (t: unknown) => {
          table = t;
          return q;
        },
        where: (w: unknown) => {
          whereClause = w;
          return q;
        },
        orderBy: () => q,
        limit: (n: number) => {
          limitVal = n;
          return q;
        },
        then: (resolve: (rows: unknown[]) => void) => {
          if (table === katana_sync_meta) return resolve(h.syncMetaRows);
          if (table === katana_showroom_snapshot) return resolve(h.snapshotRows);
          if (table === portal_audit_log) {
            h.lastAuditWhere = whereClause;
            h.lastAuditLimit = limitVal;
            return resolve(h.auditRows);
          }
          return resolve([]);
        },
      };
      return q;
    },
    insert: () => ({
      values: (vals: Record<string, unknown>) => {
        h.writtenAudits.push(vals);
        return {
          returning: async () => [{ id: "audit-row-1" }],
          onConflictDoUpdate: async () => [],
        };
      },
    }),
    update: () => ({
      set: (s: Record<string, unknown>) => ({
        where: async () => {
          h.listingUpdates.push(s);
        },
      }),
    }),
  }),
}));

vi.mock("@/lib/supabase-storage", () => ({
  getStorageObjectInfo: async (_bucket: string, objectPath: string) => {
    const hit = h.storageObjects.get(objectPath);
    if (!hit) return null;
    return { size: hit.bytes.byteLength, contentType: hit.contentType ?? "image/jpeg" };
  },
  getPublicObjectUrl: (bucket: string, objectPath: string) =>
    `https://cdn.test/storage/v1/object/public/${bucket}/${objectPath}`,
  getVaultStorage: () => ({
    download: async (_bucket: string, objectPath: string) => {
      const hit = h.storageObjects.get(objectPath);
      if (!hit) throw new Error(`Missing ${objectPath}`);
      return { bytes: hit.bytes, contentType: hit.contentType ?? null };
    },
    remove: async (_bucket: string, objectPath: string) => {
      h.removedObjects.push(objectPath);
      h.storageObjects.delete(objectPath);
    },
  }),
  getSupabaseAdmin: () => ({
    storage: {
      from: (bucket: string) => ({
        upload: async (objectPath: string, bytes: Buffer, opts: { upsert?: boolean; contentType?: string }) => {
          h.upsertCalls.push({
            bucket,
            path: objectPath,
            bytes,
            contentType: opts.contentType ?? "application/octet-stream",
          });
          h.storageObjects.set(objectPath, { bytes: new Uint8Array(bytes), contentType: opts.contentType });
          return { error: null };
        },
      }),
    },
  }),
}));

vi.mock("@/server/assets/asset-studio-auth", () => ({
  authenticateAssetStudioRequest: async () => ({ ok: true, actor: "qa-admin" }),
}));

vi.mock("@/components/embed/EmbedSessionProvider", () => ({
  useEmbedSession: () => ({
    embedToken: "test-embed-token",
    embedFetch: async (url: string, init?: RequestInit) => {
      h.embedFetchCalls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  }),
}));

vi.mock("@/app/showroom/actions", () => ({
  loadShowroomSalesInventoryAction: async () => {
    h.salesActionCalls += 1;
    return (
      h.salesActionResult ?? {
        ok: true,
        cards: [],
        rows: [],
        syncedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        stale: true,
        warning: null,
        elapsedMs: 1,
        badge: {
          tone: "red",
          ageMs: 5 * 60 * 1000,
          label: "Hub synced",
          statusLabel: "Snapshot Stale — Refresh",
          showRefreshButton: true,
          shouldQueueBackgroundSync: false,
        },
        syncErrored: true,
        backgroundSyncQueued: false,
        tabCounts: {},
        certifiedTotalCount: 0,
      }
    );
  },
  listActiveShowroomHolds: async () => ({ ok: true, holds: [] }),
  resolveShowroomHoldActor: async () => ({ ok: true, name: "QA Rep" }),
}));

import {
  WOO_SITE_TRUTH_MAX_PARENTS,
  WOO_SITE_TRUTH_REQUEST_DELAY_MS,
  WOO_SITE_TRUTH_SNAPSHOT_ACTION_TYPE,
  WOO_SITE_TRUTH_SNAPSHOT_CRON,
  WOO_SITE_TRUTH_SNAPSHOT_ENTITY_TYPE,
  resolveWooSiteTruthSnapshotMode,
  runWooSiteTruthSnapshot,
  wooSiteTruthSnapshot,
} from "@/inngest/woo-site-truth-snapshot";
import {
  PUBLIC_IMAGE_EXIF_SWEEP_MAX_DEPTH,
  PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS,
  PUBLIC_IMAGE_EXIF_SWEEP_MIN_AGE_MS,
  PUBLIC_IMAGE_SWEEP_TARGETS,
  publicImageExifSweeper,
  resolvePublicImageExifSweepMode,
  runPublicImageExifSweep,
  type StorageListEntry,
} from "@/inngest/public-image-exif-sweeper";
import { listPortalAuditEntries } from "@/server/ecommerce/portal-audit-log";
import {
  SNAPSHOT_MAX_AGE_MS,
  buildReviewQueue,
  loadReviewQueue,
  proposalLengthOk,
  resolveReviewSiteTruthSource,
  siteTruthFromHarvest,
  siteTruthFromSnapshot,
  type HubReviewRow,
} from "@/server/ecommerce/catalog-review-queue";
import { stripPublicImageOnCommit } from "@/server/assets/public-image-commit";
import { resolveIntakeCommitTarget } from "@/server/ecommerce/intake-upload-policy";
import {
  enqueueBackgroundShowroomSync,
  isSyncErrorMarker,
  readShowroomSnapshotFromHub,
} from "@/server/stock/showroom-snapshot";
import { resolveHubSyncBadge } from "@/server/stock/hub-sync-freshness";
import { POST as intakeCommitPost } from "@/app/api/ecommerce/intake-upload-commit/route";
import { SalesStockView } from "@/app/showroom/stock/SalesStockView";

async function makeGpsJpeg(width = 64, height = 48): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 120, g: 130, b: 140 } },
  })
    .jpeg({ quality: 85 })
    .withExif({
      IFD0: { Make: "TestCam", Model: "T1", Orientation: "6" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "33/1 29/1 40/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "111/1 55/1 0/1",
      },
    })
    .toBuffer();
}

async function makeCleanPng(width = 16, height = 16): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 50, g: 100, b: 150 } },
  })
    .png()
    .toBuffer();
}

function sampleHubRow(over: Partial<HubReviewRow> = {}): HubReviewRow {
  return {
    listingId: "lst-1",
    globalSku: "FIN-BRV-SOF",
    wooSku: null,
    productName: "Bravada Sofa",
    storefrontDisplayTitle: "Bravada Sofa",
    slug: "bravada-sofa",
    collectionLabel: "Bravada",
    drawingSection: "Sofas",
    productArchetype: null,
    marketingDescription: "Powder-coated aluminum frame sofa with quick-dry outdoor cushions.",
    seoDescription: "Bravada Sofa by CC Patio with welded aluminum frame and weatherproof Sunbrella cushions.",
    aluminumMsrp: "2500",
    operatorLockedFields: [],
    overallWidthIn: "84",
    overallDepthIn: "36",
    overallHeightIn: "32",
    diameterIn: null,
    legacyLength: null,
    legacyDepth: null,
    legacyHeight: null,
    shipLengthIn: "88",
    shipWidthIn: "40",
    shipHeightIn: "36",
    freightAutoDerived: true,
    ...over,
  };
}

beforeEach(() => {
  h.syncMetaRows = [];
  h.snapshotRows = [];
  h.auditRows = [];
  h.lastAuditWhere = null;
  h.lastAuditLimit = null;
  h.storageObjects.clear();
  h.removedObjects = [];
  h.upsertCalls = [];
  h.listingUpdates = [];
  h.writtenAudits = [];
  h.dbExecuteCalls = 0;
  h.embedFetchCalls = [];
  h.salesActionCalls = 0;
  h.salesActionResult = null;
});

describe("1. WooCommerce site truth snapshot cron", () => {
  it("gates behind WOO_SITE_TRUTH_SNAPSHOT_MODE (default off) and registers after sentinelSeoDailyProbe", () => {
    expect(resolveWooSiteTruthSnapshotMode({})).toBe("off");
    expect(resolveWooSiteTruthSnapshotMode({ WOO_SITE_TRUTH_SNAPSHOT_MODE: " LOG " })).toBe("log");
    expect(resolveWooSiteTruthSnapshotMode({ WOO_SITE_TRUTH_SNAPSHOT_MODE: "live" })).toBe("live");
    expect(resolveWooSiteTruthSnapshotMode({ WOO_SITE_TRUTH_SNAPSHOT_MODE: "invalid" })).toBe("off");
    expect(WOO_SITE_TRUTH_SNAPSHOT_CRON).toBe("30 12 * * *");
    expect(wooSiteTruthSnapshot).toBeDefined();

    const fns = read("src/inngest/functions.ts");
    expect(fns).toMatch(/sentinelDailyPhase1Sweep,\n\s+sentinelSeoDailyProbe,\n\s+wooSiteTruthSnapshot,\n\s+publicImageExifSweeper,/);
    const src = read("src/inngest/woo-site-truth-snapshot.ts");
    expect(src).toContain("AbortSignal.timeout(WOO_SITE_TRUTH_TIMEOUT_MS)");
    expect(src).toContain("WOO_SITE_TRUTH_TIMEOUT_MS = 8000");
    expect(src).toContain('mode: "skip"');
    expect(src).toContain("retries: 2");
  });

  it("off mode makes zero HTTP calls and zero audit writes", async () => {
    const fetchSpy = vi.fn();
    const writeAudit = vi.fn();
    const res = await runWooSiteTruthSnapshot({
      env: {},
      fetch: fetchSpy as unknown as typeof fetch,
      writeAudit,
    });
    expect(res).toMatchObject({ ok: true, mode: "off", requestCount: 0, persisted: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("live mode fetches paginated parents (max 200), variations for variable parents only, waits 400ms, and writes one non-undoable audit row", async () => {
    const calls: Array<{ url: string; method?: string; hasSignal: boolean }> = [];
    const sleeps: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method, hasSignal: init?.signal instanceof AbortSignal });
      if (url.includes("/products?")) {
        if (url.includes("page=1")) {
          // 50 parents on page 1 -> forces page 2 fetch
          const batch = [
            {
              id: 101,
              sku: "VAR-PARENT",
              type: "variable",
              regular_price: "",
              price: "1999",
              meta_data: [{ key: "rank_math_description", value: "Variable parent meta" }],
            },
            ...Array.from({ length: 49 }, (_, i) => ({
              id: 200 + i,
              sku: `SMP-${i}`,
              type: "simple",
              regular_price: "500.00",
              price: "500.00",
              meta_data: [{ key: "rank_math_description", value: `Simple ${i} meta` }],
            })),
          ];
          return new Response(JSON.stringify(batch), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/products/101/variations?")) {
        return new Response(
          JSON.stringify([
            {
              id: 1001,
              sku: "VAR-CHILD-1",
              regular_price: "2100.00",
              price: "2100.00",
              meta_data: [{ key: "rank_math_description", value: "Child 1 meta" }],
            },
          ]),
          { status: 200 },
        );
      }
      return new Response("[]", { status: 200 });
    });

    const auditCalls: Array<Record<string, unknown>> = [];
    const res = await runWooSiteTruthSnapshot({
      env: { WOO_SITE_TRUTH_SNAPSHOT_MODE: "live" },
      config: { baseUrl: "https://woo.invalid", consumerKey: "ck", consumerSecret: "cs" },
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      now: () => new Date("2026-12-27T12:30:00.000Z"),
      writeAudit: async (entry) => {
        auditCalls.push(entry as unknown as Record<string, unknown>);
        return { id: "snap-audit-1" };
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("live");
    expect(res.fetchedParents).toBe(50);
    expect(res.fetchedVariations).toBe(1);
    expect(res.itemCount).toBe(51);
    expect(res.requestCount).toBe(3);
    expect(res.persisted).toBe(true);
    expect(res.auditId).toBe("snap-audit-1");

    expect(calls.every((c) => c.method === "GET" && c.hasSignal)).toBe(true);
    expect(decodeURIComponent(calls[0]!.url)).toContain("_fields=id,sku,regular_price,price,meta_data,type");
    expect(calls[2]!.url).toContain("/products/101/variations?");
    expect(sleeps).toEqual([WOO_SITE_TRUTH_REQUEST_DELAY_MS, WOO_SITE_TRUTH_REQUEST_DELAY_MS]);

    expect(auditCalls).toHaveLength(1);
    const written = auditCalls[0]!;
    expect(written.actionType).toBe(WOO_SITE_TRUTH_SNAPSHOT_ACTION_TYPE);
    expect(written.entityType).toBe(WOO_SITE_TRUTH_SNAPSHOT_ENTITY_TYPE);
    expect(written.undoable).toBe(false);
    const after = written.afterState as { generatedAt: string; items: Array<Record<string, unknown>> };
    expect(after.generatedAt).toBe("2026-12-27T12:30:00.000Z");
    expect(Object.keys(after.items[0]!).sort()).toEqual([
      "is_variation",
      "parent_id",
      "rank_math_description",
      "regular_price",
      "sku",
      "woo_id",
    ]);
  });

  it("caps parent fetch at 200 parents even when more pages exist and skips DB write in log mode", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const m = /page=(\d+)/.exec(url);
      const page = Number(m?.[1] ?? 1);
      const batch = Array.from({ length: 50 }, (_, i) => ({
        id: page * 100 + i,
        sku: `SKU-${page}-${i}`,
        type: "simple",
        regular_price: "100",
        meta_data: [],
      }));
      return new Response(JSON.stringify(batch), { status: 200 });
    });
    const writeAudit = vi.fn();
    const res = await runWooSiteTruthSnapshot({
      env: { WOO_SITE_TRUTH_SNAPSHOT_MODE: "log" },
      config: { baseUrl: "https://woo.invalid", consumerKey: "ck", consumerSecret: "cs" },
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      writeAudit,
    });
    expect(res.fetchedParents).toBe(WOO_SITE_TRUTH_MAX_PARENTS);
    expect(res.requestCount).toBe(4);
    expect(res.persisted).toBe(false);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe("2. Activity Log SQL exclusion", () => {
  it("excludes woo_site_truth_snapshot unless explicitly filtered", async () => {
    const src = read("src/server/ecommerce/portal-audit-log.ts");
    expect(src).toContain('if (filters.actionType !== "woo_site_truth_snapshot")');
    expect(src).toContain('ne(portal_audit_log.action_type, "woo_site_truth_snapshot")');

    const dialect = new PgDialect();
    await listPortalAuditEntries();
    const defaultSql = dialect.sqlToQuery(h.lastAuditWhere as SQL);
    expect(defaultSql.sql).toMatch(/action_type.*<>\s*\$1/);
    expect(defaultSql.params).toContain("woo_site_truth_snapshot");

    await listPortalAuditEntries({ actionType: "product_saved" });
    const filteredSql = dialect.sqlToQuery(h.lastAuditWhere as SQL);
    expect(filteredSql.sql).toMatch(/action_type.*<>\s*\$1/);
    expect(filteredSql.params).toEqual(["woo_site_truth_snapshot", "product_saved"]);

    await listPortalAuditEntries({ actionType: "woo_site_truth_snapshot" });
    const explicitSql = dialect.sqlToQuery(h.lastAuditWhere as SQL);
    expect(explicitSql.sql).not.toContain("<>");
    expect(explicitSql.sql).toMatch(/action_type.*=\s*\$1/);
    expect(explicitSql.params).toEqual(["woo_site_truth_snapshot"]);
  });
});

describe("3. siteTruthFromSnapshot and REVIEW_SITE_TRUTH_SOURCE gating", () => {
  it("keeps siteTruthFromHarvest byte-identical in behaviour (seoMetaAvailable: false)", () => {
    const res = siteTruthFromHarvest(null);
    expect(res.seoMetaAvailable).toBe(false);
    expect(res.items.size).toBe(0);
    expect(res.generatedAt).toBeNull();
  });

  it("sets seoMetaAvailable true only when >= 80% of items carry a non-empty description", () => {
    const fourOfFive = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        { sku: "A", regular_price: "100", rank_math_description: "Desc A" },
        { sku: "B", regular_price: "200", rank_math_description: "Desc B" },
        { sku: "C", regular_price: "300", rank_math_description: "Desc C" },
        { sku: "D", regular_price: "400", rank_math_description: "Desc D" },
        { sku: "E", regular_price: "500", rank_math_description: "   " },
      ],
    });
    expect(fourOfFive.seoMetaAvailable).toBe(true);
    expect(fourOfFive.items.get("A")?.price).toBe(100);

    const threeOfFive = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        { sku: "A", regular_price: "100", rank_math_description: "Desc A" },
        { sku: "B", regular_price: "200", rank_math_description: "Desc B" },
        { sku: "C", regular_price: "300", rank_math_description: "Desc C" },
        { sku: "D", regular_price: "400", rank_math_description: null },
        { sku: "E", regular_price: "500", rank_math_description: "" },
      ],
    });
    expect(threeOfFive.seoMetaAvailable).toBe(false);

    const q = buildReviewQueue({ hubRows: [sampleHubRow({ globalSku: "A", aluminumMsrp: "300" })], site: fourOfFive });
    expect(q.available.seo_woo_blank).toBe(true);
    expect(q.available.price_major).toBe(true);
    expect(q.cards.price_major).toHaveLength(1);
  });

  it("loadReviewQueue selects harvest by default and falls back to harvest when snapshot is missing or > 36h old", async () => {
    expect(resolveReviewSiteTruthSource({})).toBe("harvest");
    expect(resolveReviewSiteTruthSource({ REVIEW_SITE_TRUTH_SOURCE: "snapshot" })).toBe("snapshot");

    const nowMs = Date.parse("2026-12-28T12:00:00.000Z");
    const harvestLoad = vi.fn(() => ({ generatedAt: "harvest-ts", tab2Conflicts: [], tab3CatalogRows: [] }) as never);
    const loadDecided = async () => new Set<string>();
    const loadHubRows = async () => [sampleHubRow()];

    // Default harvest mode does not call loadSnapshot
    const snapSpy = vi.fn(async () => null);
    const defRes = await loadReviewQueue({ loadHubRows, loadHarvest: harvestLoad, loadSnapshot: snapSpy, loadDecided, nowMs });
    expect(defRes.status).toBe("ok");
    if (defRes.status === "ok") expect(defRes.harvestGeneratedAt).toBe("harvest-ts");
    expect(snapSpy).not.toHaveBeenCalled();

    // Snapshot missing -> falls back to harvest
    const missingRes = await loadReviewQueue({
      env: { REVIEW_SITE_TRUTH_SOURCE: "snapshot" },
      loadHubRows,
      loadHarvest: harvestLoad,
      loadSnapshot: async () => null,
      loadDecided,
      nowMs,
    });
    if (missingRes.status === "ok") expect(missingRes.harvestGeneratedAt).toBe("harvest-ts");

    // Snapshot > 36h old -> falls back to harvest
    const staleGeneratedAt = new Date(nowMs - SNAPSHOT_MAX_AGE_MS - 1000).toISOString();
    const staleRes = await loadReviewQueue({
      env: { REVIEW_SITE_TRUTH_SOURCE: "snapshot" },
      loadHubRows,
      loadHarvest: harvestLoad,
      loadSnapshot: async () => ({
        generatedAt: staleGeneratedAt,
        items: [{ sku: "FIN-BRV-SOF", regular_price: "2500", rank_math_description: "Meta" }],
      }),
      loadDecided,
      nowMs,
    });
    if (staleRes.status === "ok") expect(staleRes.harvestGeneratedAt).toBe("harvest-ts");

    // Fresh snapshot -> uses snapshot
    const freshGeneratedAt = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const freshRes = await loadReviewQueue({
      env: { REVIEW_SITE_TRUTH_SOURCE: "snapshot" },
      loadHubRows,
      loadHarvest: harvestLoad,
      loadSnapshot: async () => ({
        generatedAt: freshGeneratedAt,
        items: [{ sku: "FIN-BRV-SOF", regular_price: "2500", rank_math_description: "Meta" }],
      }),
      loadDecided,
      nowMs,
    });
    if (freshRes.status === "ok") {
      expect(freshRes.harvestGeneratedAt).toBe(freshGeneratedAt);
      expect(freshRes.queue.available.seo_woo_blank).toBe(true);
    }
  });

  it("layers fresh snapshot price + SEO onto harvest truth without losing dims_* or body_copy_duplicate counts, and populates seo_woo_* consistently", async () => {
    const nowMs = Date.parse("2026-12-28T12:00:00.000Z");
    const freshGeneratedAt = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const sharedBody =
      "Powder-coated aluminum frame crafted for desert sun, coastal salt air, and commercial hospitality patios.";
    const harvest = {
      generatedAt: "2026-12-20T00:00:00.000Z",
      tab3CatalogRows: [{ globalSku: "SKU-CRATE", livePrice: 900 }],
      tab2Conflicts: [
        { globalSku: "SKU-CRATE", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '40" x 40" x 32"', stagingValue: null },
        { globalSku: "SKU-HEIGHT", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '36" x 36" x 36"', stagingValue: null },
        { globalSku: "SKU-TYPO", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '36" x 28" x 32"', stagingValue: null },
        { globalSku: "SKU-CRATE", field: "marketing_description", hubValue: "a", liveValue: sharedBody, stagingValue: null },
        { globalSku: "SKU-HEIGHT", field: "marketing_description", hubValue: "b", liveValue: sharedBody, stagingValue: null },
      ],
    };
    const hubRows: HubReviewRow[] = [
      sampleHubRow({
        globalSku: "SKU-CRATE",
        listingId: "l-1",
        productName: "Bravada Dining Chair",
        storefrontDisplayTitle: "Bravada Dining Chair",
        overallWidthIn: "36",
        overallDepthIn: "36",
        overallHeightIn: "32",
        aluminumMsrp: "1000",
        seoDescription: "Clean Hub SEO description for Bravada Dining Chair.",
      }),
      sampleHubRow({
        globalSku: "SKU-HEIGHT",
        listingId: "l-2",
        productName: "Bravada Lounge Chair",
        storefrontDisplayTitle: "Bravada Lounge Chair",
        overallWidthIn: "36",
        overallDepthIn: "36",
        overallHeightIn: "32",
        aluminumMsrp: "1200",
        seoDescription: "Clean Hub SEO description for Bravada Lounge Chair.",
      }),
      sampleHubRow({
        globalSku: "SKU-TYPO",
        listingId: "l-3",
        productName: "Bravada Side Table",
        storefrontDisplayTitle: "Bravada Side Table",
        overallWidthIn: "36",
        overallDepthIn: "36",
        overallHeightIn: "32",
        aluminumMsrp: "600",
        seoDescription: "Clean Hub SEO description for Bravada Side Table.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-A",
        listingId: "l-4",
        productName: "Bravada Coffee Table",
        storefrontDisplayTitle: "Bravada Coffee Table",
        aluminumMsrp: "800",
        seoDescription: "Clean Hub SEO description for Bravada Coffee Table.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-B",
        listingId: "l-5",
        productName: "Bravada End Table",
        storefrontDisplayTitle: "Bravada End Table",
        aluminumMsrp: "700",
        seoDescription: "Clean Hub SEO description for Bravada End Table.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-C",
        listingId: "l-6",
        productName: "Bravada Chaise",
        storefrontDisplayTitle: "Bravada Chaise",
        aluminumMsrp: "1800",
        seoDescription: "Clean Hub SEO description for Bravada Chaise.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-D",
        listingId: "l-7",
        productName: "Bravada Ottoman",
        storefrontDisplayTitle: "Bravada Ottoman",
        aluminumMsrp: "500",
        seoDescription: "Clean Hub SEO description for Bravada Ottoman.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-E",
        listingId: "l-8",
        productName: "Bravada Loveseat",
        storefrontDisplayTitle: "Bravada Loveseat",
        aluminumMsrp: "2100",
        seoDescription: "Clean Hub SEO description for Bravada Loveseat.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-F",
        listingId: "l-9",
        productName: "Bravada Bar Stool",
        storefrontDisplayTitle: "Bravada Bar Stool",
        aluminumMsrp: "750",
        seoDescription: "Clean Hub SEO description for Bravada Bar Stool.",
      }),
      sampleHubRow({
        globalSku: "SKU-CLEAN-G",
        listingId: "l-10",
        productName: "Bravada Bench",
        storefrontDisplayTitle: "Bravada Bench",
        aluminumMsrp: "1100",
        seoDescription: "Clean Hub SEO description for Bravada Bench.",
      }),
    ];

    const harvestRes = await loadReviewQueue({
      env: { REVIEW_SITE_TRUTH_SOURCE: "harvest" },
      loadHubRows: async () => hubRows,
      loadHarvest: () => harvest as never,
      loadDecided: async () => new Set<string>(),
      nowMs,
    });
    const snapshotRes = await loadReviewQueue({
      env: { REVIEW_SITE_TRUTH_SOURCE: "snapshot" },
      loadHubRows: async () => hubRows,
      loadHarvest: () => harvest as never,
      loadSnapshot: async () => ({
        generatedAt: freshGeneratedAt,
        // 9 of 10 carry non-empty rank_math_description (90% >= 80% -> seoMetaAvailable: true)
        // SKU-CRATE is blank, SKU-HEIGHT is ellipsis-truncated, SKU-TYPO updated price to 750
        items: [
          { sku: "SKU-CRATE", regular_price: "1000", rank_math_description: "   " },
          { sku: "SKU-HEIGHT", regular_price: "1200", rank_math_description: "Bravada Lounge Chair built for outdoor living..." },
          { sku: "SKU-TYPO", regular_price: "750", rank_math_description: "Bravada Side Table in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-A", regular_price: "800", rank_math_description: "Bravada Coffee Table in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-B", regular_price: "700", rank_math_description: "Bravada End Table in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-C", regular_price: "1800", rank_math_description: "Bravada Chaise in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-D", regular_price: "500", rank_math_description: "Bravada Ottoman in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-E", regular_price: "2100", rank_math_description: "Bravada Loveseat in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-F", regular_price: "750", rank_math_description: "Bravada Bar Stool in welded powder-coated aluminum." },
          { sku: "SKU-CLEAN-G", regular_price: "1100", rank_math_description: "Bravada Bench in welded powder-coated aluminum." },
        ],
      }),
      loadDecided: async () => new Set<string>(),
      nowMs,
    });

    expect(harvestRes.status).toBe("ok");
    expect(snapshotRes.status).toBe("ok");
    if (harvestRes.status !== "ok" || snapshotRes.status !== "ok") return;

    // Parity: dims_* and body_copy_duplicate preserve identical counts & SKUs across harvest and layered snapshot
    for (const bucket of ["dims_site_crate", "dims_crate_plus4", "dims_height_plus4", "dims_typo", "body_copy_duplicate"] as const) {
      expect(snapshotRes.queue.cards[bucket].map((c) => c.globalSku)).toEqual(
        harvestRes.queue.cards[bucket].map((c) => c.globalSku),
      );
      expect(snapshotRes.queue.cards[bucket].length).toBeGreaterThan(0);
    }

    // Snapshot price layered onto harvest: SKU-TYPO 600 vs 750 -> price_major
    expect(snapshotRes.queue.cards.price_major.map((c) => c.globalSku)).toEqual(["SKU-TYPO"]);

    // seo_woo_blank & seo_woo_ellipsis availability + generated cards are 100% consistent
    expect(harvestRes.queue.available.seo_woo_blank).toBe(false);
    expect(harvestRes.queue.cards.seo_woo_blank).toHaveLength(0);
    expect(harvestRes.queue.available.seo_woo_ellipsis).toBe(false);
    expect(harvestRes.queue.cards.seo_woo_ellipsis).toHaveLength(0);

    expect(snapshotRes.queue.available.seo_woo_blank).toBe(true);
    expect(snapshotRes.queue.available.seo_woo_ellipsis).toBe(true);
    expect(snapshotRes.queue.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["SKU-CRATE"]);
    expect(snapshotRes.queue.cards.seo_woo_ellipsis.map((c) => c.globalSku)).toEqual(["SKU-HEIGHT"]);
    expect(snapshotRes.queue.cards.seo_woo_blank[0]!.before).toBeNull();
    expect(proposalLengthOk(snapshotRes.queue.cards.seo_woo_blank[0]!.proposed)).toBe(true);
    expect(snapshotRes.queue.cards.seo_woo_ellipsis[0]!.before).toContain("...");
    expect(proposalLengthOk(snapshotRes.queue.cards.seo_woo_ellipsis[0]!.proposed)).toBe(true);
  });
});

describe("4. Public image commit EXIF strip + wiring", () => {
  it("strips GPS/EXIF/orientation in place via upsert and leaves clean/non-image objects intact", async () => {
    const gps = await makeGpsJpeg();
    expect((await sharp(gps).metadata()).exif).toBeTruthy();

    h.storageObjects.set("finishes/fab-a/thumb-abc123.jpg", { bytes: gps, contentType: "image/jpeg" });
    const stripped = await stripPublicImageOnCommit({
      bucket: "product-images",
      path: "finishes/fab-a/thumb-abc123.jpg",
    });
    expect(stripped.ok).toBe(true);
    if (!stripped.ok) return;
    expect(stripped.kind).toBe("stripped");
    expect(h.upsertCalls).toHaveLength(1);
    const meta = await sharp(stripped.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();

    // Clean PNG skips re-upload
    const cleanPng = await makeCleanPng();
    h.upsertCalls = [];
    const cleanRes = await stripPublicImageOnCommit({
      bucket: "product-images",
      path: "finishes/fab-a/thumb-clean.png",
      bytes: cleanPng,
    });
    expect(cleanRes).toMatchObject({ ok: true, kind: "clean" });
    expect(h.upsertCalls).toHaveLength(0);

    // Non-image (.glb magic) skips sharp and upsert
    const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
    const glbRes = await stripPublicImageOnCommit({
      bucket: "cad-models",
      path: "products/fin-a/glb-112233.glb",
      bytes: glb,
    });
    expect(glbRes).toMatchObject({ ok: true, kind: "not_image" });
  });

  it("fails closed (removes object + returns 502/422) on missing or corrupt images", async () => {
    const missing = await stripPublicImageOnCommit({
      bucket: "product-images",
      path: "finishes/fab-a/missing.jpg",
    });
    expect(missing).toMatchObject({ ok: false, status: 502 });
    expect(h.removedObjects).toContain("finishes/fab-a/missing.jpg");

    // Corrupt JPEG magic bytes
    const corrupt = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    h.storageObjects.set("finishes/fab-a/corrupt.jpg", { bytes: corrupt });
    const badRes = await stripPublicImageOnCommit({
      bucket: "product-images",
      path: "finishes/fab-a/corrupt.jpg",
      bytes: corrupt,
    });
    expect(badRes).toMatchObject({ ok: false, status: 422 });
    expect(h.removedObjects).toContain("finishes/fab-a/corrupt.jpg");
  });

  it("intake-upload-commit strips EXIF on intake/renders/ and intake/finish/ and updates hash", async () => {
    const gps = await makeGpsJpeg();
    const renderPath = "intake/renders/FIN-A/1766400000000-abc123.jpg";
    h.storageObjects.set(renderPath, { bytes: gps, contentType: "image/jpeg" });

    const target = resolveIntakeCommitTarget({ bucket: "product-images", path: renderPath });
    expect(target).toMatchObject({ ok: true, prefix: "intake/renders/" });

    const res = await intakeCommitPost(
      new Request("http://127.0.0.1/api/ecommerce/intake-upload-commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bucket: "product-images", path: renderPath }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; sha256: string; publicUrl: string };
    expect(json.ok).toBe(true);
    expect(h.upsertCalls).toHaveLength(1);
    expect(json.publicUrl).toContain(`?v=${json.sha256.slice(0, 8)}`);
    const landed = h.storageObjects.get(renderPath)!.bytes;
    expect((await sharp(landed).metadata()).exif).toBeUndefined();

    // commit-upload delegates BOTH finish_swatch and product_3d (cad-models) to stripPublicImageOnCommit
    // with zero duplicated inline stripImageMasterMetadata block
    const commitSrc = read("src/app/api/assets/commit-upload/route.ts");
    const finishIdx = commitSrc.indexOf('if (target.kind === "finish_swatch")');
    expect(finishIdx).toBeGreaterThan(-1);
    expect(commitSrc.slice(finishIdx, finishIdx + 500)).toContain("stripPublicImageOnCommit");
    const cadIdx = commitSrc.indexOf('target.bucket === "cad-models"');
    expect(cadIdx).toBeGreaterThan(-1);
    expect(commitSrc.slice(cadIdx, cadIdx + 550)).toContain("stripPublicImageOnCommit");
    expect(commitSrc).not.toContain("stripImageMasterMetadata");
  });
});

describe("5. Hourly public image EXIF sweeper", () => {
  it("gates behind PUBLIC_IMAGE_EXIF_SWEEP_MODE, enforces bounds, and registers after wooSiteTruthSnapshot", () => {
    expect(resolvePublicImageExifSweepMode({})).toBe("off");
    expect(resolvePublicImageExifSweepMode({ PUBLIC_IMAGE_EXIF_SWEEP_MODE: "log" })).toBe("log");
    expect(resolvePublicImageExifSweepMode({ PUBLIC_IMAGE_EXIF_SWEEP_MODE: "LIVE" })).toBe("live");
    expect(PUBLIC_IMAGE_EXIF_SWEEP_MAX_DEPTH).toBe(4);
    expect(PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS).toBe(500);
    expect(PUBLIC_IMAGE_SWEEP_TARGETS.length).toBeGreaterThan(0);
    expect(publicImageExifSweeper).toBeDefined();

    const sweeperSrc = read("src/inngest/public-image-exif-sweeper.ts");
    expect(sweeperSrc).not.toMatch(/\.remove\(/);
    expect(sweeperSrc).toContain("upsert: true");
  });

  it("strips EXIF in place only for images >1h old in live mode, skips .glb/.usdz/.pdf and recent files, zero deletes", async () => {
    const gps = await makeGpsJpeg();
    const clean = await makeCleanPng();
    const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
    const oldStamp = new Date(nowMs - PUBLIC_IMAGE_EXIF_SWEEP_MIN_AGE_MS - 60_000).toISOString();
    const freshStamp = new Date(nowMs - 5 * 60_000).toISOString();

    const files = new Map<string, Uint8Array>([
      ["finishes/fab-a/old-gps.jpg", gps],
      ["finishes/fab-a/old-clean.png", clean],
      ["finishes/fab-a/new-gps.jpg", gps],
      ["products/fin-a/model.glb", new Uint8Array([0x67, 0x6c, 0x54, 0x46])],
      ["products/fin-a/model.usdz", new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
      ["products/fin-a/spec.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46])],
    ]);
    const upserted: string[] = [];

    const listMock = async (_bucket: string, dir: string): Promise<StorageListEntry[]> => {
      if (dir === "finishes") return [{ id: null, name: "fab-a" }];
      if (dir === "finishes/fab-a") {
        return [
          { id: "1", name: "old-gps.jpg", updated_at: oldStamp },
          { id: "2", name: "old-clean.png", updated_at: oldStamp },
          { id: "3", name: "new-gps.jpg", updated_at: freshStamp },
        ];
      }
      if (dir === "products") return [{ id: null, name: "fin-a" }];
      if (dir === "products/fin-a") {
        return [
          { id: "4", name: "model.glb", updated_at: oldStamp },
          { id: "5", name: "model.usdz", updated_at: oldStamp },
          { id: "6", name: "spec.pdf", updated_at: oldStamp },
        ];
      }
      return [];
    };

    const logRes = await runPublicImageExifSweep({
      env: { PUBLIC_IMAGE_EXIF_SWEEP_MODE: "log" },
      nowMs,
      list: listMock,
      download: async (_b, p) => files.get(p)!,
      upsert: async (_b, p) => {
        upserted.push(p);
        return { error: null };
      },
    });
    expect(logRes).toEqual({
      ok: true,
      mode: "log",
      scanned: 6,
      stripped: 0,
      wouldStrip: 1,
      clean: 1,
      skipped: 4,
      errors: 0,
    });
    expect(upserted).toHaveLength(0);

    const liveRes = await runPublicImageExifSweep({
      env: { PUBLIC_IMAGE_EXIF_SWEEP_MODE: "live" },
      nowMs,
      list: listMock,
      download: async (_b, p) => files.get(p)!,
      upsert: async (_b, p, bytes) => {
        upserted.push(p);
        files.set(p, new Uint8Array(bytes));
        return { error: null };
      },
    });
    expect(liveRes).toEqual({
      ok: true,
      mode: "live",
      scanned: 6,
      stripped: 1,
      wouldStrip: 0,
      clean: 1,
      skipped: 4,
      errors: 0,
    });
    expect(upserted).toEqual(["finishes/fab-a/old-gps.jpg"]);
    expect((await sharp(files.get("finishes/fab-a/old-gps.jpg")!).metadata()).exif).toBeUndefined();
  });

  it("caps sweep at 500 objects and depth <= 4", async () => {
    const clean = await makeCleanPng();
    const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
    const oldStamp = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();

    const batch = Array.from({ length: 600 }, (_, i) => ({
      id: `f-${i}`,
      name: `img-${i}.png`,
      updated_at: oldStamp,
    }));

    const res = await runPublicImageExifSweep({
      env: { PUBLIC_IMAGE_EXIF_SWEEP_MODE: "log" },
      nowMs,
      list: async (_b, dir, opts) => {
        if (dir === "finishes") {
          return [{ id: null, name: "deep1" }, ...batch.slice(opts.offset, opts.offset + opts.limit)];
        }
        if (dir === "finishes/deep1") return [{ id: null, name: "deep2" }];
        if (dir === "finishes/deep1/deep2") return [{ id: null, name: "deep3" }];
        if (dir === "finishes/deep1/deep2/deep3") {
          return [{ id: null, name: "deep4-too-deep" }];
        }
        return [];
      },
      download: async () => clean,
      upsert: async () => ({ error: null }),
    });
    expect(res.scanned).toBe(PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS);
  });
});

describe("6. Honest Katana stock badge", () => {
  it("detects real sync errors while ignoring syncing... lock markers", () => {
    expect(isSyncErrorMarker(null)).toBe(false);
    expect(isSyncErrorMarker("")).toBe(false);
    expect(isSyncErrorMarker("   ")).toBe(false);
    expect(isSyncErrorMarker("syncing in background...")).toBe(false);
    expect(isSyncErrorMarker("Syncing…")).toBe(false);
    expect(isSyncErrorMarker("Katana rate limit exceeded")).toBe(true);
    expect(isSyncErrorMarker("Snapshot write error")).toBe(true);
  });

  it("readShowroomSnapshotFromHub marks fresh snapshots with sanitized rate-limit errors as syncErrored + stale, and enqueueBackgroundShowroomSync stays age-only", async () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
    h.syncMetaRows = [
      {
        id: "showroom_inventory",
        last_synced_at: fiveMinAgo,
        last_error: "Katana API rate limit (429) — no token available after 2000ms",
        row_count: 10,
      },
    ];

    const hub = await readShowroomSnapshotFromHub();
    expect(hub.error).toBeNull();
    expect(hub.syncErrored).toBe(true);
    expect(hub.stale).toBe(true);

    const badge = resolveHubSyncBadge(hub.lastSyncedAt, Date.now(), {
      syncError: hub.syncErrored ? "sync_failed" : null,
    });
    expect(badge.tone).toBe("red");
    expect(badge.showRefreshButton).toBe(true);
    expect(badge.shouldQueueBackgroundSync).toBe(false);

    // Persistent error on fresh snapshot must NOT re-queue background Katana sync on page view
    const queued = await enqueueBackgroundShowroomSync({ reason: "showroom-sales-read" });
    expect(queued).toEqual({ queued: false, reason: "fresh" });

    // Active syncing lock marker is NOT treated as an error
    h.syncMetaRows[0]!.last_error = "syncing…";
    const syncingHub = await readShowroomSnapshotFromHub();
    expect(syncingHub.syncErrored).toBe(false);
    expect(syncingHub.stale).toBe(false);
  });

  it("fresh lastSyncedAt + syncError never auto-POSTs or shows background-sync pill on mount in SalesStockView, while manual Refresh still works", async () => {
    const nowMs = Date.now();
    const freshIso = new Date(nowMs - 5 * 60 * 1000).toISOString();
    const badge = resolveHubSyncBadge(freshIso, nowMs, { syncError: "sync_failed" });
    expect(badge.tone).toBe("red");
    expect(badge.showRefreshButton).toBe(true);
    expect(badge.shouldQueueBackgroundSync).toBe(false);

    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://hub.test/embed/showroom",
    });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    try {
      const SalesStockViewComp = SalesStockView as React.ComponentType<
        NonNullable<React.ComponentProps<typeof SalesStockView>>
      >;
      const rendered = render(
        React.createElement(SalesStockViewComp, {
          initialCards: [],
          initialSyncedAt: freshIso,
          initialBadge: badge,
          initialSyncError: "sync_failed",
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(h.embedFetchCalls).toHaveLength(0);
      expect(rendered.queryByTestId("katana-background-sync-pill")).toBeNull();
      const badgeEl = rendered.getByTestId("hub-synced-badge");
      expect(badgeEl.getAttribute("data-tone")).toBe("red");

      // Manual Refresh button still works
      const refreshBtn = rendered.getByTestId("hub-sync-refresh");
      await act(async () => {
        fireEvent.click(refreshBtn);
        await Promise.resolve();
      });
      expect(h.embedFetchCalls).toHaveLength(1);
      expect(h.embedFetchCalls[0]!.url).toBe("/api/katana/showroom-inventory");
      expect(h.embedFetchCalls[0]!.init?.method).toBe("POST");
    } finally {
      cleanup();
      dom.window.close();
      Object.assign(globalThis, prevGlobals);
    }
  });

  it("wires syncError into all 9 desktop/API/server callers while keeping enqueueBackgroundShowroomSync age-only", () => {
    const callers = [
      "src/app/api/embed/katana-inventory/route.ts",
      "src/app/api/katana/showroom-inventory/route.ts",
      "src/app/embed/admin/master-catalog/actions.ts",
      "src/app/showroom/stock/SalesStockView.tsx",
      "src/server/showroom/stock.ts",
      "src/server/stock/showroom-snapshot.ts",
    ];
    for (const file of callers) {
      expect(read(file), file).toContain("syncError:");
    }
    const snap = read("src/server/stock/showroom-snapshot.ts");
    const enqueueStart = snap.indexOf("export async function enqueueBackgroundShowroomSync");
    const enqueueBlock = snap.slice(enqueueStart, enqueueStart + 500);
    expect(enqueueBlock).toContain("resolveHubSyncBadge(hub.lastSyncedAt)");
    expect(enqueueBlock).not.toContain("syncError:");
  });
});

describe("7. Wave 3 PR #1 §4.3 hygiene checks", () => {
  it("contains zero server-only imports and zero console.log/debug/debugger in new files", () => {
    const files = [
      "src/inngest/woo-site-truth-snapshot.ts",
      "src/inngest/public-image-exif-sweeper.ts",
      "src/server/assets/public-image-commit.ts",
    ];
    for (const rel of files) {
      const txt = read(rel);
      expect(txt, rel).not.toMatch(/import\s+["']server-only["']/);
      expect(txt, rel).not.toMatch(/\bconsole\.(log|debug)\b|\bdebugger\b/);
    }
  });
});

type SnapshotRow = {
  sku: string;
  regular_price?: string | number | null;
  rank_math_description?: string | null;
  woo_id?: number | null;
  parent_id?: number | null;
  is_variation?: boolean;
};

const parentRow = (sku: string, wooId: number, description: string | null, price = "1000"): SnapshotRow => ({
  sku,
  regular_price: price,
  rank_math_description: description,
  woo_id: wooId,
  parent_id: null,
  is_variation: false,
});

const variationRow = (
  sku: string,
  wooId: number,
  parentId: number,
  description: string | null,
  price = "1000",
): SnapshotRow => ({
  sku,
  regular_price: price,
  rank_math_description: description,
  woo_id: wooId,
  parent_id: parentId,
  is_variation: true,
});

/** `described` of `total` parents carry a description; `variationsPerParent` blank variations each. */
function taggedPayload(described: number, total: number, variationsPerParent = 0) {
  const items: SnapshotRow[] = [];
  for (let i = 0; i < total; i += 1) {
    const id = 1000 + i;
    items.push(parentRow(`PAR-${i}`, id, i < described ? `Parent ${i} description.` : null));
    for (let v = 0; v < variationsPerParent; v += 1) {
      items.push(variationRow(`PAR-${i}-V${v}`, 50_000 + i * 10 + v, id, null));
    }
  }
  return { generatedAt: "2026-12-27T12:30:00.000Z", items };
}

const SEO_BUCKETS = ["seo_woo_blank", "seo_woo_ellipsis"] as const;
const NON_SEO_BUCKETS = [
  "seo_hub_truncated",
  "body_copy_duplicate",
  "msrp_blank_aluminum",
  "price_rounding",
  "price_major",
  "dims_site_crate",
  "dims_crate_plus4",
  "dims_height_plus4",
  "dims_typo",
] as const;

describe("8. Parent-only SEO coverage gate, variation inheritance, and one SEO card per Woo parent", () => {
  it("opens at 54 of 81 parents, ignores variations in the ratio, and stays closed for 0 of 81, no parents, or an empty snapshot", () => {
    const real = siteTruthFromSnapshot(taggedPayload(54, 81, 2));
    expect(real.items.size).toBe(81 * 3);
    expect(real.seoMetaAvailable).toBe(true);

    expect(siteTruthFromSnapshot(taggedPayload(0, 81, 2)).seoMetaAvailable).toBe(false);
    expect(siteTruthFromSnapshot({ generatedAt: "2026-12-27T12:30:00.000Z", items: [] }).seoMetaAvailable).toBe(false);
    expect(siteTruthFromSnapshot(null).seoMetaAvailable).toBe(false);

    // Variations only (no parent rows): no parents to measure, so the gate stays closed even though
    // every variation carries a description.
    const variationsOnly = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        variationRow("ORPHAN-A", 9001, 900, "Variation description A."),
        variationRow("ORPHAN-B", 9002, 900, "Variation description B."),
      ],
    });
    expect(variationsOnly.seoMetaAvailable).toBe(false);

    // Described variations do not lift a parent ratio below 50%.
    const below = taggedPayload(40, 81, 0);
    for (let i = 0; i < 81; i += 1) {
      below.items.push(variationRow(`PAR-${i}-DESC`, 70_000 + i, 1000 + i, "Variation's own description."));
    }
    expect(siteTruthFromSnapshot(below).seoMetaAvailable).toBe(false);
  });

  it("uses a 0.50 boundary: 49 of 100 parents stays closed and 50 of 100 opens", () => {
    expect(siteTruthFromSnapshot(taggedPayload(49, 100, 1)).seoMetaAvailable).toBe(false);
    expect(siteTruthFromSnapshot(taggedPayload(50, 100, 1)).seoMetaAvailable).toBe(true);
    expect(siteTruthFromSnapshot(taggedPayload(1, 2)).seoMetaAvailable).toBe(true);
    expect(siteTruthFromSnapshot(taggedPayload(0, 1)).seoMetaAvailable).toBe(false);
  });

  it("tags every snapshot item and passes the parent description down to variations without their own, with no extra requests", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method });
      if (url.includes("/products?")) {
        return new Response(
          JSON.stringify([
            {
              id: 301,
              sku: "SOFA",
              type: "variable",
              regular_price: "",
              price: "2400",
              meta_data: [{ key: "rank_math_description", value: "Sofa parent description." }],
            },
            { id: 302, sku: "TABLE", type: "simple", regular_price: "900", meta_data: [] },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/products/301/variations?")) {
        return new Response(
          JSON.stringify([
            { id: 3011, sku: "SOFA-72", regular_price: "2400", meta_data: [] },
            {
              id: 3012,
              sku: "SOFA-84",
              regular_price: "2600",
              meta_data: [{ key: "rank_math_description", value: "Sofa 84 own description." }],
            },
            { id: 3013, sku: "SOFA-96", regular_price: "2800", meta_data: [{ key: "rank_math_description", value: "  " }] },
          ]),
          { status: 200 },
        );
      }
      return new Response("[]", { status: 200 });
    });
    const auditCalls: Array<Record<string, unknown>> = [];
    const res = await runWooSiteTruthSnapshot({
      env: { WOO_SITE_TRUTH_SNAPSHOT_MODE: "live" },
      config: { baseUrl: "https://woo.invalid", consumerKey: "ck", consumerSecret: "cs" },
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      now: () => new Date("2026-12-27T12:30:00.000Z"),
      writeAudit: async (entry) => {
        auditCalls.push(entry as unknown as Record<string, unknown>);
        return { id: "snap-audit-2" };
      },
    });
    expect(res.requestCount).toBe(2);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    const items = (auditCalls[0]!.afterState as { items: SnapshotRow[] }).items;
    const bySku = new Map(items.map((i) => [i.sku, i]));
    expect(bySku.get("SOFA")).toEqual({
      sku: "SOFA",
      regular_price: "2400",
      rank_math_description: "Sofa parent description.",
      woo_id: 301,
      parent_id: null,
      is_variation: false,
    });
    expect(bySku.get("TABLE")).toMatchObject({ woo_id: 302, parent_id: null, is_variation: false, rank_math_description: null });
    expect(bySku.get("SOFA-72")).toEqual({
      sku: "SOFA-72",
      regular_price: "2400",
      rank_math_description: "Sofa parent description.",
      woo_id: 3011,
      parent_id: 301,
      is_variation: true,
    });
    expect(bySku.get("SOFA-84")).toMatchObject({ rank_math_description: "Sofa 84 own description.", parent_id: 301, is_variation: true });
    expect(bySku.get("SOFA-96")).toMatchObject({ rank_math_description: "Sofa parent description.", parent_id: 301, is_variation: true });

    const site = siteTruthFromSnapshot({ generatedAt: "2026-12-27T12:30:00.000Z", items });
    // 1 of 2 parents described = 0.50 -> open.
    expect(site.seoMetaAvailable).toBe(true);
    expect(site.items.get("SOFA-72")?.seoDescription).toBe("Sofa parent description.");
    expect(site.items.get("SOFA-84")?.seoDescription).toBe("Sofa 84 own description.");
  });

  it("the reader also passes a parent's description down to a tagged variation stored blank", () => {
    const site = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        parentRow("CHAIR", 400, "Chair parent description."),
        variationRow("CHAIR-ARM", 4001, 400, null),
        variationRow("CHAIR-SIDE", 4002, 400, "   "),
      ],
    });
    expect(site.seoMetaAvailable).toBe(true);
    expect(site.items.get("CHAIR-ARM")?.seoDescription).toBe("Chair parent description.");
    expect(site.items.get("CHAIR-SIDE")?.seoDescription).toBe("Chair parent description.");
    const q = buildReviewQueue({
      hubRows: [
        sampleHubRow({ globalSku: "CHAIR-ARM", listingId: "l-arm" }),
        sampleHubRow({ globalSku: "CHAIR-SIDE", listingId: "l-side" }),
      ],
      site,
    });
    expect(q.cards.seo_woo_blank).toHaveLength(0);
    expect(q.cards.seo_woo_ellipsis).toHaveLength(0);
  });

  it("reads untagged (older) snapshot payloads with the earlier all-SKU 80% rule, so they never newly open the gate", async () => {
    // 3 of 5 = 0.60: above the new parent floor but below the earlier rule; it must stay closed.
    const untagged = {
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        { sku: "A", regular_price: "100", rank_math_description: "Desc A" },
        { sku: "B", regular_price: "200", rank_math_description: "Desc B" },
        { sku: "C", regular_price: "300", rank_math_description: "Desc C" },
        { sku: "D", regular_price: "400", rank_math_description: null },
        { sku: "E", regular_price: "500", rank_math_description: null },
      ],
    };
    const legacy = siteTruthFromSnapshot(untagged);
    expect(legacy.seoMetaAvailable).toBe(false);
    expect(legacy.items.get("A")?.price).toBe(100);
    expect(legacy.items.get("A")?.seoGroupKey).toBe("sku:A");
    expect(legacy.items.get("A")?.seoIsParent).toBe(true);

    // The measured real payload shape: 54 of 262 SKUs described reads 0.206 and stays closed.
    const realShape: SnapshotRow[] = taggedPayload(54, 81, 0).items.map((i) => ({
      sku: i.sku,
      regular_price: i.regular_price,
      rank_math_description: i.rank_math_description,
    }));
    for (let i = 0; i < 181; i += 1) realShape.push({ sku: `VAR-${i}`, regular_price: "1000", rank_math_description: null });
    expect(realShape).toHaveLength(262);
    expect(siteTruthFromSnapshot({ generatedAt: "2026-12-27T12:30:00.000Z", items: realShape }).seoMetaAvailable).toBe(false);

    // A partly tagged payload is read as untagged: the same 3 of 5 stays closed.
    const partlyTagged: { generatedAt: string; items: SnapshotRow[] } = {
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        parentRow("A", 1, "Desc A"),
        parentRow("B", 2, "Desc B"),
        parentRow("C", 3, "Desc C"),
        parentRow("D", 4, null),
        { sku: "E", regular_price: "500", rank_math_description: null },
      ],
    };
    expect(siteTruthFromSnapshot(partlyTagged).seoMetaAvailable).toBe(false);
    // Fully tagged, the same 3 of 5 parents (0.60) opens.
    partlyTagged.items[4] = parentRow("E", 5, null);
    expect(siteTruthFromSnapshot(partlyTagged).seoMetaAvailable).toBe(true);
    // A variation without a usable parent id, or a parent without its own id, is not a valid tag.
    expect(
      siteTruthFromSnapshot({
        generatedAt: "2026-12-27T12:30:00.000Z",
        items: [parentRow("A", 1, "Desc A"), { ...variationRow("A-1", 11, 1, null), parent_id: 0 }],
      }).items.get("A")?.seoGroupKey,
    ).toBe("sku:A");
    expect(
      siteTruthFromSnapshot({
        generatedAt: "2026-12-27T12:30:00.000Z",
        items: [{ ...parentRow("A", 1, "Desc A"), woo_id: null }],
      }).items.get("A")?.seoGroupKey,
    ).toBe("sku:A");

    // The stored-row loader keeps older rows untagged and keeps tags on newer rows.
    const nowMs = Date.parse("2026-12-28T12:00:00.000Z");
    const loadOnce = async (items: unknown[]) => {
      h.auditRows = [
        { createdAt: new Date(nowMs - 60_000), afterState: { generatedAt: new Date(nowMs - 60_000).toISOString(), items } },
      ];
      return loadReviewQueue({
        env: { REVIEW_SITE_TRUTH_SOURCE: "snapshot" },
        loadHubRows: async () => [sampleHubRow({ globalSku: "D", aluminumMsrp: "400" })],
        loadHarvest: () => null,
        loadDecided: async () => new Set<string>(),
        nowMs,
      });
    };
    const fromOldRow = await loadOnce(untagged.items);
    expect(fromOldRow.status).toBe("ok");
    if (fromOldRow.status === "ok") {
      expect(fromOldRow.queue.available.seo_woo_blank).toBe(false);
      expect(fromOldRow.queue.cards.seo_woo_blank).toHaveLength(0);
    }
    const fromNewRow = await loadOnce([
      parentRow("A", 1, "Desc A"),
      parentRow("B", 2, "Desc B"),
      parentRow("C", 3, "Desc C"),
      parentRow("D", 4, null),
      parentRow("E", 5, null),
    ]);
    expect(fromNewRow.status).toBe("ok");
    if (fromNewRow.status === "ok") {
      expect(fromNewRow.queue.available.seo_woo_blank).toBe(true);
      expect(fromNewRow.queue.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["D"]);
    }
  });

  it("raises exactly one card for a 3-size parent with no description: the parent's Hub row, else the lead variation row", () => {
    const items = [
      parentRow("SOFA", 500, null),
      variationRow("SOFA-96", 5003, 500, null),
      variationRow("SOFA-72", 5001, 500, null),
      variationRow("SOFA-84", 5002, 500, null),
      parentRow("OTHER", 501, "Other parent description."),
    ];
    const site = siteTruthFromSnapshot({ generatedAt: "2026-12-27T12:30:00.000Z", items });
    expect(site.seoMetaAvailable).toBe(true);

    const variationRows = ["SOFA-96", "SOFA-84", "SOFA-72"].map((sku, i) =>
      sampleHubRow({
        globalSku: sku,
        listingId: `l-${sku}`,
        productName: `Sofa ${sku}`,
        storefrontDisplayTitle: `Sofa ${sku}`,
        aluminumMsrp: String(1000 + i),
      }),
    );
    const withParent = buildReviewQueue({
      hubRows: [...variationRows, sampleHubRow({ globalSku: "SOFA", listingId: "l-SOFA" })],
      site,
    });
    expect(withParent.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["SOFA"]);
    expect(withParent.cards.seo_woo_blank[0]!.listingId).toBe("l-SOFA");
    expect(withParent.cards.seo_woo_blank[0]!.before).toBeNull();

    const variationsOnly = buildReviewQueue({ hubRows: variationRows, site });
    expect(variationsOnly.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["SOFA-72"]);
    expect(variationsOnly.cards.seo_woo_blank[0]!.listingId).toBe("l-SOFA-72");
    // The rule does not depend on Hub row order.
    expect(
      buildReviewQueue({ hubRows: [...variationRows].reverse(), site }).cards.seo_woo_blank.map((c) => c.globalSku),
    ).toEqual(["SOFA-72"]);

    // An ellipsis parent description likewise yields one informational card for the whole family.
    const ellipsis = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        parentRow("SOFA", 500, "Sofa built for desert patios and long summers..."),
        variationRow("SOFA-72", 5001, 500, null),
        variationRow("SOFA-84", 5002, 500, null),
        variationRow("SOFA-96", 5003, 500, null),
      ],
    });
    const ellipsisQ = buildReviewQueue({ hubRows: variationRows, site: ellipsis });
    expect(ellipsisQ.cards.seo_woo_blank).toHaveLength(0);
    expect(ellipsisQ.cards.seo_woo_ellipsis.map((c) => c.globalSku)).toEqual(["SOFA-72"]);
    expect(ellipsisQ.cards.seo_woo_ellipsis[0]!.before).toBe("Sofa built for desert patios and long summers...");

    // A described parent never yields a blank card for any of its variations.
    const described = siteTruthFromSnapshot({
      generatedAt: "2026-12-27T12:30:00.000Z",
      items: [
        parentRow("SOFA", 500, "Sofa parent description."),
        variationRow("SOFA-72", 5001, 500, null),
        variationRow("SOFA-84", 5002, 500, null),
        variationRow("SOFA-96", 5003, 500, null),
      ],
    });
    const describedQ = buildReviewQueue({ hubRows: variationRows, site: described });
    expect(describedQ.cards.seo_woo_blank).toHaveLength(0);
    expect(describedQ.cards.seo_woo_ellipsis).toHaveLength(0);
  });

  it("gives a harvest-only SKU no SEO card while it keeps its non-SEO cards", () => {
    const harvestSite = siteTruthFromHarvest({
      generatedAt: "2026-12-20T00:00:00.000Z",
      tab3CatalogRows: [{ globalSku: "HARVEST-ONLY", livePrice: 900 }],
      tab2Conflicts: [],
    } as never);
    const site = siteTruthFromSnapshot(
      {
        generatedAt: "2026-12-27T12:30:00.000Z",
        items: [parentRow("IN-SNAP", 600, null), parentRow("IN-SNAP-B", 601, "Described.")],
      },
      harvestSite,
    );
    expect(site.seoMetaAvailable).toBe(true);
    expect(site.items.get("HARVEST-ONLY")?.seoGroupKey).toBeUndefined();
    const q = buildReviewQueue({
      hubRows: [
        sampleHubRow({ globalSku: "HARVEST-ONLY", listingId: "l-h", aluminumMsrp: "1000" }),
        sampleHubRow({ globalSku: "IN-SNAP", listingId: "l-s", aluminumMsrp: "1000" }),
      ],
      site,
    });
    expect(q.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["IN-SNAP"]);
    expect(q.cards.seo_woo_ellipsis).toHaveLength(0);
    // The harvest-only SKU keeps its harvest price check: Hub 1000 vs website 900 is a major gap.
    expect(q.cards.price_major.map((c) => c.globalSku)).toEqual(["HARVEST-ONLY"]);
  });

  it("leaves every non-SEO bucket identical across harvest, untagged snapshot, and tagged snapshot sources", async () => {
    const nowMs = Date.parse("2026-12-28T12:00:00.000Z");
    const freshGeneratedAt = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const sharedBody =
      "Powder-coated aluminum frame crafted for desert sun, coastal salt air, and commercial hospitality patios.";
    const harvest = {
      generatedAt: "2026-12-20T00:00:00.000Z",
      tab3CatalogRows: [
        { globalSku: "SKU-CRATE", livePrice: 1000 },
        { globalSku: "SKU-HEIGHT", livePrice: 1200 },
        { globalSku: "SKU-TYPO", livePrice: 750 },
        { globalSku: "SKU-ROUND", livePrice: 820 },
      ],
      tab2Conflicts: [
        { globalSku: "SKU-CRATE", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '40" x 40" x 32"', stagingValue: null },
        { globalSku: "SKU-HEIGHT", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '36" x 36" x 36"', stagingValue: null },
        { globalSku: "SKU-TYPO", field: "dimensions", hubValue: '36" x 36" x 32"', liveValue: '36" x 28" x 32"', stagingValue: null },
        { globalSku: "SKU-CRATE", field: "marketing_description", hubValue: "a", liveValue: sharedBody, stagingValue: null },
        { globalSku: "SKU-HEIGHT", field: "marketing_description", hubValue: "b", liveValue: sharedBody, stagingValue: null },
      ],
    };
    const dims = { overallWidthIn: "36", overallDepthIn: "36", overallHeightIn: "32" };
    const hubRows: HubReviewRow[] = [
      sampleHubRow({ globalSku: "SKU-CRATE", listingId: "l-1", aluminumMsrp: "1000", ...dims }),
      sampleHubRow({ globalSku: "SKU-HEIGHT", listingId: "l-2", aluminumMsrp: "1200", ...dims }),
      sampleHubRow({ globalSku: "SKU-TYPO", listingId: "l-3", aluminumMsrp: "600", ...dims }),
      sampleHubRow({ globalSku: "SKU-ROUND", listingId: "l-4", aluminumMsrp: "800" }),
      sampleHubRow({ globalSku: "SKU-NOMSRP", listingId: "l-5", aluminumMsrp: null, wooSku: "SKU-NOMSRP" }),
      sampleHubRow({ globalSku: "SKU-TRUNC", listingId: "l-6", seoDescription: "Bravada Sofa cut off mid sentence and never..." }),
    ];
    const tagged: SnapshotRow[] = [
      parentRow("SKU-CRATE", 1, null, "1000"),
      parentRow("SKU-HEIGHT", 2, "Bravada Lounge Chair built for outdoor living...", "1200"),
      parentRow("SKU-TYPO", 3, "Bravada Side Table in welded powder-coated aluminum.", "750"),
      parentRow("SKU-ROUND", 4, "Bravada Round Table in welded powder-coated aluminum.", "820"),
    ];
    const untagged: SnapshotRow[] = tagged.map((i) => ({
      sku: i.sku,
      regular_price: i.regular_price,
      rank_math_description: i.rank_math_description,
    }));
    const run = (env: Record<string, string>, items: SnapshotRow[] = []) =>
      loadReviewQueue({
        env,
        loadHubRows: async () => hubRows,
        loadHarvest: () => harvest as never,
        loadSnapshot: async () => ({ generatedAt: freshGeneratedAt, items }),
        loadDecided: async () => new Set<string>(),
        nowMs,
      });
    const harvestRes = await run({ REVIEW_SITE_TRUTH_SOURCE: "harvest" });
    const untaggedRes = await run({ REVIEW_SITE_TRUTH_SOURCE: "snapshot" }, untagged);
    const taggedRes = await run({ REVIEW_SITE_TRUTH_SOURCE: "snapshot" }, tagged);
    expect(harvestRes.status).toBe("ok");
    expect(untaggedRes.status).toBe("ok");
    expect(taggedRes.status).toBe("ok");
    if (harvestRes.status !== "ok" || untaggedRes.status !== "ok" || taggedRes.status !== "ok") return;

    for (const bucket of NON_SEO_BUCKETS) {
      const base = harvestRes.queue.cards[bucket].map((c) => c.cardId);
      expect(untaggedRes.queue.cards[bucket].map((c) => c.cardId), bucket).toEqual(base);
      expect(taggedRes.queue.cards[bucket].map((c) => c.cardId), bucket).toEqual(base);
    }
    expect(harvestRes.queue.cards.dims_site_crate.length).toBeGreaterThan(0);
    expect(harvestRes.queue.cards.dims_height_plus4.length + harvestRes.queue.cards.dims_typo.length).toBeGreaterThan(0);
    expect(harvestRes.queue.cards.body_copy_duplicate).toHaveLength(1);
    expect(harvestRes.queue.cards.price_rounding.map((c) => c.globalSku)).toEqual(["SKU-ROUND"]);
    expect(harvestRes.queue.cards.price_major.map((c) => c.globalSku)).toEqual(["SKU-TYPO"]);
    expect(harvestRes.queue.cards.msrp_blank_aluminum.map((c) => c.globalSku)).toEqual(["SKU-NOMSRP"]);
    expect(harvestRes.queue.cards.seo_hub_truncated.map((c) => c.globalSku)).toEqual(["SKU-TRUNC"]);

    // SEO buckets: closed on harvest; the tagged parent-only gate (3 of 4) opens with one card per page.
    for (const bucket of SEO_BUCKETS) {
      expect(harvestRes.queue.available[bucket]).toBe(false);
      expect(harvestRes.queue.cards[bucket]).toHaveLength(0);
      expect(taggedRes.queue.available[bucket]).toBe(true);
    }
    expect(taggedRes.queue.cards.seo_woo_blank.map((c) => c.globalSku)).toEqual(["SKU-CRATE"]);
    expect(taggedRes.queue.cards.seo_woo_ellipsis.map((c) => c.globalSku)).toEqual(["SKU-HEIGHT"]);
  });
});
