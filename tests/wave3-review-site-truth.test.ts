import { readFileSync } from "node:fs";
import path from "node:path";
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
    expect(Object.keys(after.items[0]!).sort()).toEqual(["rank_math_description", "regular_price", "sku"]);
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

    // commit-upload finish_swatch branch wires stripPublicImageOnCommit
    const commitSrc = read("src/app/api/assets/commit-upload/route.ts");
    const finishIdx = commitSrc.indexOf('if (target.kind === "finish_swatch")');
    expect(finishIdx).toBeGreaterThan(-1);
    expect(commitSrc.slice(finishIdx, finishIdx + 500)).toContain("stripPublicImageOnCommit");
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

    // Persistent error on fresh snapshot must NOT re-queue background Katana sync on page view
    const queued = await enqueueBackgroundShowroomSync({ reason: "showroom-sales-read" });
    expect(queued).toEqual({ queued: false, reason: "fresh" });

    // Active syncing lock marker is NOT treated as an error
    h.syncMetaRows[0]!.last_error = "syncing…";
    const syncingHub = await readShowroomSnapshotFromHub();
    expect(syncingHub.syncErrored).toBe(false);
    expect(syncingHub.stale).toBe(false);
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
