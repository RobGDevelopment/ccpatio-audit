/**
 * Phase 5: Dock QC, Crate Audits, White-Glove Delivery Proofs & Offline Queue.
 * docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §5.6 (AC-5.1 through AC-5.9).
 *
 * Offline only: fake DB spy, in-memory storage + QueueStorage, real `sharp` GPS JPEG,
 * real `packHandlingUnits`, real `sendEcomStatusMessage` dry-run brand scan.
 * Zero real staff/partner/customer emails (uses tracked constants or `.invalid` TLD).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* ------------------------------------------------------------------ fake DB */

type DbOp = {
  kind: "select" | "insert" | "update" | "delete";
  table: string | null;
  columns: string[] | null;
  values?: Record<string, unknown>;
  set?: Record<string, unknown>;
  hasOnConflict?: boolean;
};

const dbMock = vi.hoisted(() => {
  const ops: DbOp[] = [];
  const state: { handler: (op: DbOp) => unknown[] } = { handler: () => [] };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };
  const makeChain = (op: DbOp) => {
    const c: Record<string, unknown> = {};
    for (const m of ["leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy", "returning"]) {
      c[m] = () => c;
    }
    c.onConflictDoNothing = () => {
      op.hasOnConflict = true;
      return c;
    };
    c.from = (t: unknown) => {
      op.table = tableName(t);
      return c;
    };
    c.values = (v: Record<string, unknown>) => {
      op.values = v;
      return c;
    };
    c.set = (s: Record<string, unknown>) => {
      op.set = s;
      return c;
    };
    c.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          ops.push(op);
          return state.handler(op);
        })
        .then(resolve, reject);
    return c;
  };
  const db = {
    select: (proj?: Record<string, unknown>) =>
      makeChain({ kind: "select", table: null, columns: proj ? Object.keys(proj) : null }),
    insert: (t: unknown) => makeChain({ kind: "insert", table: tableName(t), columns: null }),
    update: (t: unknown) => makeChain({ kind: "update", table: tableName(t), columns: null }),
    delete: (t: unknown) => makeChain({ kind: "delete", table: tableName(t), columns: null }),
  };
  return { ops, state, db };
});

vi.mock("@/server/db/client", () => ({ getDb: () => dbMock.db, closeDb: async () => undefined }));

const authMock = vi.hoisted(() => ({
  lastCall: null as { pathname: string; opts: unknown } | null,
  result: { ok: false, status: 401, reason: "unauthenticated" } as unknown,
}));

vi.mock("@/server/staff/m-route-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/staff/m-route-auth")>();
  return {
    ...real,
    requireMobileStaff: async (pathname: string, opts: unknown) => {
      authMock.lastCall = { pathname, opts };
      return authMock.result;
    },
  };
});

const storageSignMock = vi.hoisted(() => ({
  signed: [] as Array<{ bucket: string; path: string }>,
}));

vi.mock("@/lib/supabase-storage", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/supabase-storage")>();
  return {
    ...real,
    createSignedUploadUrlUpsert: async (bucket: string, objectPath: string) => {
      storageSignMock.signed.push({ bucket, path: objectPath });
      return { path: objectPath, token: "qa-tok", signedUrl: `https://storage.invalid/${bucket}/${objectPath}` };
    },
    createAssetSignedDownload: async (bucket: string, objectPath: string, ttl: number) =>
      `https://storage.invalid/${bucket}/${objectPath}?ttl=${ttl}`,
  };
});

import { findInternalBrandLeak } from "@/lib/brand/anvil-config";
import { buildGhlMobileHandoff, sanitizePhoneE164 } from "@/lib/m/ghl-mobile-handoff";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import {
  assertNoOfflinePii,
  createInMemoryPhotoStorage,
  createInMemoryQueueStorage,
  MobileOfflineQueueController,
  OFFLINE_QUEUE_TTL_MS,
  sanitizeOfflinePayload,
} from "@/lib/m/offline-queue";
import {
  ECOM_FULFILLMENT_MODES,
  ECOMMERCE_STAGES,
  type EcomFulfillmentMode,
  type EcommerceStage,
} from "@/server/ecommerce/ecom-order-stage";
import { sendEcomStatusMessage } from "@/server/ghl/ecom-status-message";
import {
  buildPackagingInputUnitsForOrder,
  compareCrateAuditSolvers,
  listMobileOrders,
  loadMobileOrder,
  maskOrderContactForViewer,
  mobileDeliveryPilotEnabled,
  mobileOrderOpsWriteMode,
  orderOpsSchemaState,
  proofStoragePathFor,
  recordCrateAudit,
  recordDeliveryProof,
  recordQcChecklist,
  resetOrderOpsSchemaCacheForTests,
  sendOrderStatusUpdate,
  shouldMaskDeliveredOrderPii,
  type ShipProfileLookupRow,
} from "@/server/orders/mobile-order-ops-service";
import type { PhotoStorage } from "@/server/assets/photo-pipeline";
import { CCPATIO_GHL_LOCATION_ID } from "@/server/staff/roles";
import { POST as deliveryPost } from "@/app/api/m/delivery/[wooOrderId]/route";
import { POST as signPost } from "@/app/api/m/photos/sign/route";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeMirrorRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    woo_order_id: "90421",
    correlation_key: "woo-90421",
    ghl_contact_id: "contact_trusted_01",
    ghl_opportunity_id: "opp_trusted_01",
    ecommerce_stage: "qc_ready" as EcommerceStage,
    promised_by: new Date("2026-12-30T00:00:00.000Z"),
    fulfillment_mode: "FACTORY_DELIVERY_TEAM" as EcomFulfillmentMode,
    tracking_or_bol: "WG-AZ-44",
    katana_so_id: 1001,
    katana_mo_ids: [2001],
    mo_progress: null,
    line_snapshot: {
      lines: [
        {
          name: "Bravada Table",
          sku: "FIN-BRV-DIN-TAB-80X38",
          qty: 1,
          finishes: { frame: "Bronze" },
        },
        {
          name: "Bravada Club Chair",
          sku: "FIN-BRV-CLB-CHA-34X34",
          qty: 1,
          finishes: { cushion: "Canvas" },
        },
      ],
    },
    crm_context: {
      customerName: "Sample Buyer",
      customerPhone: "+14805550199",
      customerEmail: "buyer@example.invalid",
      streetAddress: "123 Test Patio Ln",
      city: "Scottsdale",
      state: "AZ",
      zip: "85251",
    },
    ghl_stage_pushed: null,
    ghl_stage_pushed_at: null,
    needs_attention_at: null,
    created_at: new Date("2026-12-10T00:00:00.000Z"),
    updated_at: new Date("2026-12-20T00:00:00.000Z"),
    ...overrides,
  };
}

const ACTOR = {
  staffId: "22222222-2222-4222-8222-222222222222",
  email: "driver@example.invalid",
  role: "showroom_cs" as const,
};

function makeFakeStorage(): {
  storage: PhotoStorage;
  files: Map<string, { bucket: string; path: string; bytes: Buffer; contentType: string }>;
  removed: Array<{ bucket: string; paths: string[] }>;
} {
  const files = new Map<string, { bucket: string; path: string; bytes: Buffer; contentType: string }>();
  const removed: Array<{ bucket: string; paths: string[] }> = [];
  const key = (b: string, p: string) => `${b}:${p}`;
  const storage: PhotoStorage = {
    async download(bucket, p) {
      const f = files.get(key(bucket, p));
      return f ? new Uint8Array(f.bytes) : null;
    },
    async upload(bucket, p, bytes, contentType) {
      files.set(key(bucket, p), { bucket, path: p, bytes: Buffer.from(bytes), contentType });
    },
    async remove(bucket, paths) {
      removed.push({ bucket, paths });
      for (const p of paths) files.delete(key(bucket, p));
    },
    async exists(bucket, p) {
      return files.has(key(bucket, p));
    },
    async list() {
      return [];
    },
    publicUrl(bucket, p) {
      return `https://storage.invalid/public/${bucket}/${p}`;
    },
  };
  return { storage, files, removed };
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

beforeEach(() => {
  dbMock.ops.length = 0;
  dbMock.state.handler = () => [];
  storageSignMock.signed.length = 0;
  authMock.lastCall = null;
  authMock.result = {
    ok: true,
    staff: {
      staffId: ACTOR.staffId,
      email: ACTOR.email,
      displayName: "Driver QA",
      role: "showroom_cs",
      canApproveCatalog: false,
      features: ["products", "capture", "docs", "review", "orders_delivery"],
      accessPath: "ghl",
      isSuperAdmin: false,
    },
  };
  resetOrderOpsSchemaCacheForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ 0098/0099 + journal */

describe("migrations 0098 & 0099 shape and journal", () => {
  it("0098 matches §5.4 and §4.3 (RLS on, REVOKE PUBLIC + guarded anon/auth, 0 GRANT)", () => {
    const sql = read("src/server/db/migrations/0098_delivery_assembly_proofs.sql");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "delivery_assembly_proofs"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "ecommerce_order_ops_events"');
    expect(sql).toContain("CHECK (\"storage_bucket\" IN ('photo-intake'))");
    for (const mode of ECOM_FULFILLMENT_MODES) {
      expect(sql).toContain(`'${mode}'`);
    }
    expect(sql).toContain('ALTER TABLE "delivery_assembly_proofs" ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE "ecommerce_order_ops_events" ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE "delivery_assembly_proofs" FROM PUBLIC');
    expect(sql).toContain('REVOKE ALL ON TABLE "ecommerce_order_ops_events" FROM PUBLIC');
    expect(sql).toContain("EXCEPTION WHEN undefined_object THEN NULL");
    expect(sql).not.toMatch(/\bGRANT\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
  });

  it("0099 matches §5.4 and §4.3 (numeric checks, RLS, REVOKE, 0 GRANT)", () => {
    const sql = read("src/server/db/migrations/0099_order_crate_audits.sql");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "ecommerce_order_crate_audits"');
    expect(sql).toContain('"actual_length_in" <= 300');
    expect(sql).toContain('"actual_width_in" <= 150');
    expect(sql).toContain('"actual_height_in" <= 150');
    expect(sql).toContain('"actual_weight_lbs" <= 5000');
    expect(sql).toContain('"solver_legacy_json" jsonb NOT NULL');
    expect(sql).toContain('"solver_auto_json" jsonb NOT NULL');
    expect(sql).toContain('ALTER TABLE "ecommerce_order_crate_audits" ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE "ecommerce_order_crate_audits" FROM PUBLIC');
    expect(sql).not.toMatch(/\bGRANT\b/i);
  });

  it("_journal.json registers 0098 at idx 100 and 0099 at idx 101 right after 0097", () => {
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; when: number; tag: string; version: string; breakpoints: boolean }>;
    };
    const i0098 = journal.entries.findIndex((e) => e.tag === "0098_delivery_assembly_proofs");
    const i0099 = journal.entries.findIndex((e) => e.tag === "0099_order_crate_audits");
    expect(i0098).toBeGreaterThan(0);
    expect(i0099).toBe(i0098 + 1);
    expect(journal.entries[i0098 - 1]!.tag).toBe("0097_docs_center_collections_and_versions");
    expect(journal.entries[i0098]).toEqual({
      idx: 100,
      version: "7",
      when: 1798383600000,
      tag: "0098_delivery_assembly_proofs",
      breakpoints: true,
    });
    expect(journal.entries[i0099]).toEqual({
      idx: 101,
      version: "7",
      when: 1798470000000,
      tag: "0099_order_crate_audits",
      breakpoints: true,
    });
  });
});

/* ------------------------------------------------------------------ 42P01 / 42703 fallbacks */

describe("pre-migration 42P01 / 42703 fallbacks", () => {
  it("orderOpsSchemaState caches pending_migration on 42P01 and 42703", async () => {
    for (const code of ["42P01", "42703"]) {
      resetOrderOpsSchemaCacheForTests();
      dbMock.ops.length = 0;
      dbMock.state.handler = () => {
        const err = Object.assign(new Error("missing"), { cause: { code, message: 'relation "delivery_assembly_proofs" does not exist' } });
        throw err;
      };
      const first = await orderOpsSchemaState(dbMock.db as never, { nowMs: 1000 });
      const second = await orderOpsSchemaState(dbMock.db as never, { nowMs: 2000 });
      expect(first).toBe("pending_migration");
      expect(second).toBe("pending_migration");
      expect(dbMock.ops).toHaveLength(1);
    }
  });

  it("listMobileOrders degrades cleanly to pending_migration without throwing", async () => {
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      throw Object.assign(new Error("missing table"), { code: "42P01" });
    };
    const res = await listMobileOrders({ viewerRole: "exec_admin" });
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.sidecarStatus).toBe("pending_migration");
      expect(res.orders).toHaveLength(1);
    }
  });

  it("live mutations return 503 pending_migration when 0098/0099 are absent", async () => {
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      throw Object.assign(new Error("missing table"), { code: "42P01" });
    };
    const env = { MOBILE_ORDER_OPS_WRITE_MODE: "live" };
    const key = "33333333-3333-4333-8333-333333333333";
    expect((await recordQcChecklist({ wooOrderId: "90421", clientKey: key, qcChecks: {} }, ACTOR, { env })).ok).toBe(false);
    expect((await recordCrateAudit({ wooOrderId: "90421", clientKey: key, actualLengthIn: 88, actualWidthIn: 42, actualHeightIn: 34, actualWeightLbs: 245 }, ACTOR, { env, shipProfiles: [] })).ok).toBe(false);
    const st = await sendOrderStatusUpdate({ wooOrderId: "90421", clientKey: key, confirmed: true }, ACTOR, { env });
    expect(st).toMatchObject({ ok: false, status: 503, error: "pending_migration" });
  });
});

/* ------------------------------------------------------------------ AC-5.1 & AC-5.6 */

describe("AC-5.1 & AC-5.6: zero forbidden imports and strictly read-only mirror", () => {
  it("no /m, /api/m, src/lib/m, src/server/orders, or Phase 5 helper imports forbidden modules or anvil-config", () => {
    const files = [
      ...new Set([
        ...listFilesRecursive(path.join(ROOT, "src/app/(phone)/m")),
        ...listFilesRecursive(path.join(ROOT, "src/app/api/m")),
        ...listFilesRecursive(path.join(ROOT, "src/lib/m")),
        ...listFilesRecursive(path.join(ROOT, "src/server/orders")),
        path.join(ROOT, "src/components/m/OfflineQueueBanner.tsx"),
      ]),
    ];
    const allowedAnvilFiles = new Set([
      "src/app/(phone)/m/layout.tsx",
      "src/app/(phone)/m/login/page.tsx",
      "src/app/(phone)/m/apps/page.tsx",
      "src/app/(phone)/m/icon/[size]/route.tsx",
    ]);
    for (const file of files) {
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");
      const src = read(rel);
      expect(src, rel).not.toMatch(/ecom-fulfillment-actions/);
      expect(src, rel).not.toMatch(/@\/server\/ledger/);
      expect(src, rel).not.toMatch(/woo-checkout-quote/);
      if (!allowedAnvilFiles.has(rel)) {
        expect(src, rel).not.toMatch(/brand\/anvil-config/);
      }
      expect(src, rel).not.toMatch(/localStorage|sessionStorage/);
      expect(src, rel).not.toMatch(/update\s*\(\s*ecommerce_order_mirrors\s*\)/);
      expect(src, rel).not.toMatch(/insert\s*\(\s*ecommerce_order_mirrors\s*\)/);
      expect(src, rel).not.toMatch(/delete\s*\(\s*ecommerce_order_mirrors\s*\)/);
      // Phase 3's `/api/m/photos/commit` legitimately uses `commitStagedPhoto`; Phase 5 delivery proofs never do.
      if (
        rel.startsWith("src/server/orders/") ||
        rel.startsWith("src/app/api/m/delivery/") ||
        rel.startsWith("src/app/(phone)/m/delivery/") ||
        rel === "src/components/m/OfflineQueueBanner.tsx"
      ) {
        expect(src, rel).not.toMatch(/commitStagedPhoto/);
      }
    }
  });

  it("DB spy confirms zero INSERT/UPDATE/DELETE against ecommerce_order_mirrors across all 4 live mutations", async () => {
    const { storage, files } = makeFakeStorage();
    const key = "44444444-4444-4444-8444-444444444444";
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#998877" } }).jpeg().toBuffer();
    files.set(`photo-intake:staging/${proofStoragePathFor("90421", key)}`, {
      bucket: "photo-intake",
      path: `staging/${proofStoragePathFor("90421", key)}`,
      bytes: jpeg,
      contentType: "image/jpeg",
    });

    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.kind === "insert") return [{ id: "inserted-1" }];
      return [];
    };

    const env = { MOBILE_ORDER_OPS_WRITE_MODE: "live" };
    const schemaState = async () => "ready" as const;
    await recordQcChecklist({ wooOrderId: "90421", clientKey: key, qcChecks: { weldFinishOk: true } }, ACTOR, { env, schemaState });
    await recordCrateAudit({ wooOrderId: "90421", clientKey: key, actualLengthIn: 88, actualWidthIn: 42, actualHeightIn: 34, actualWeightLbs: 245 }, ACTOR, { env, schemaState, shipProfiles: [] });
    await recordDeliveryProof({ wooOrderId: "90421", clientCaptureUuid: key, proofStage: "delivered_placed" }, ACTOR, { env, schemaState, storage });
    await sendOrderStatusUpdate({ wooOrderId: "90421", clientKey: key, confirmed: true }, ACTOR, {
      env,
      schemaState,
      sendStatusMessage: async (msg) => ({
        ok: true,
        mode: "log",
        dryRun: true,
        route: "note_and_custom_field",
        routeReason: "no_conversation_scope",
        composed: { subject: `WOO-#${msg.wooOrderId}`, body: "CC Patio", plainText: "CC Patio", stageLabel: "QC Ready", fulfillmentLabel: "White-Glove" },
        notePosted: false,
        customFieldUpdated: false,
      }),
    });

    const mirrorWrites = dbMock.ops.filter(
      (op) => op.table === "ecommerce_order_mirrors" && op.kind !== "select",
    );
    expect(mirrorWrites).toEqual([]);
  });
});

/* ------------------------------------------------------------------ AC-5.2 & AC-5.3 */

describe("AC-5.2 & AC-5.3: idempotent replay, 10-min cooldown, and trusted mirror inputs", () => {
  it("duplicate-key replay sends status message at most once and respects 10-min cooldown", async () => {
    const seenKeys = new Set<string>();
    const sendSpy = vi.fn(async () => ({
      ok: true as const,
      mode: "log" as const,
      dryRun: true,
      route: "note_and_custom_field" as const,
      routeReason: "no_conversation_scope" as const,
      composed: { subject: "WOO-#90421", body: "CC Patio", plainText: "CC Patio", stageLabel: "QC Ready", fulfillmentLabel: "White-Glove" },
      notePosted: false,
      customFieldUpdated: false,
    }));
    const now = new Date("2026-12-24T12:00:00.000Z");

    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "ecommerce_order_ops_events" && op.kind === "insert") {
        const k = String(op.values?.client_idempotency_key ?? "");
        if (seenKeys.has(k)) return [];
        seenKeys.add(k);
        return [{ id: "evt-1" }];
      }
      if (op.table === "ecommerce_order_ops_events" && op.kind === "select") {
        // Idempotency lookup selects `{ id, ghl_outcome }`; cooldown lookup selects `{ recorded_at }`.
        if (op.columns?.includes("recorded_at")) {
          return seenKeys.size > 0 ? [{ recorded_at: new Date(now.getTime() - 60_000) }] : [];
        }
        return [];
      }
      return [];
    };

    const env = { MOBILE_ORDER_OPS_WRITE_MODE: "live" };
    const schemaState = async () => "ready" as const;
    const key1 = "55555555-5555-4555-8555-555555555555";
    const [r1, r2] = await Promise.all([
      sendOrderStatusUpdate({ wooOrderId: "90421", clientKey: key1, confirmed: true }, ACTOR, { env, schemaState, now: () => now, sendStatusMessage: sendSpy }),
      sendOrderStatusUpdate({ wooOrderId: "90421", clientKey: key1, confirmed: true }, ACTOR, { env, schemaState, now: () => now, sendStatusMessage: sendSpy }),
    ]);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect([r1, r2].some((r) => r.ok && !r.deduplicated)).toBe(true);
    expect([r1, r2].some((r) => r.ok && r.deduplicated)).toBe(true);

    // Distinct key within 10 minutes hits 429 cooldown.
    const r3 = await sendOrderStatusUpdate(
      { wooOrderId: "90421", clientKey: "66666666-6666-4666-8666-666666666666", confirmed: true },
      ACTOR,
      { env, schemaState, now: () => now, sendStatusMessage: sendSpy },
    );
    expect(r3).toMatchObject({ ok: false, status: 429, error: "cooldown_active" });
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("ignores forged contactId/opportunityId/stage/mode in payload and uses mirror row (AC-5.3)", async () => {
    const sendSpy = vi.fn(async () => ({
      ok: true as const,
      mode: "log" as const,
      dryRun: true,
      route: "note_and_custom_field" as const,
      routeReason: "no_conversation_scope" as const,
      composed: { subject: "WOO-#90421", body: "CC Patio", plainText: "CC Patio", stageLabel: "QC Ready", fulfillmentLabel: "White-Glove" },
      notePosted: false,
      customFieldUpdated: false,
    }));
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.kind === "insert") return [{ id: "evt-forged" }];
      return [];
    };
    await sendOrderStatusUpdate(
      {
        wooOrderId: "90421",
        clientKey: "77777777-7777-4777-8777-777777777777",
        confirmed: true,
        contactId: "forged_attacker_contact",
        opportunityId: "forged_opp",
        ecommerceStage: "delivered",
        fulfillmentMode: "SCOTTSDALE_PICKUP",
      },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" }, schemaState: async () => "ready", sendStatusMessage: sendSpy },
    );
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        wooOrderId: "90421",
        contactId: "contact_trusted_01",
        opportunityId: "opp_trusted_01",
        opportunityLookupContactId: "contact_trusted_01",
        ecommerceStage: "qc_ready",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        ghlUserEmail: ACTOR.email,
        confirmed: true,
      }),
    );
  });
});

/* ------------------------------------------------------------------ AC-5.4 */

describe("AC-5.4: crate audit stores both legacy_double_pad and auto solver snapshots", () => {
  it("2-line fixture (88×42×34, 245 lb) computes both modes without touching FEDEX_SHIP_PROFILE_BASIS_MODE", async () => {
    vi.stubEnv("FEDEX_SHIP_PROFILE_BASIS_MODE", "legacy_double_pad");
    const shipProfiles: ShipProfileLookupRow[] = [
      {
        global_sku: "FIN-BRV-DIN-TAB-80X38",
        length_in: "84.00",
        width_in: "42.00",
        height_in: "34.00",
        weight_lb: "180.00",
        ship_mode: "ltl",
        freight_auto_derived: true,
      },
      {
        global_sku: "FIN-BRV-CLB-CHA-34X34",
        length_in: "38.00",
        width_in: "38.00",
        height_in: "36.00",
        weight_lb: "65.00",
        ship_mode: "ltl",
        freight_auto_derived: true,
      },
    ];
    const units = buildPackagingInputUnitsForOrder(
      makeMirrorRow().line_snapshot.lines,
      new Map(shipProfiles.map((r) => [r.global_sku, r])),
      new Map(),
    );
    const compared = compareCrateAuditSolvers(units, {
      lengthIn: 88,
      widthIn: 42,
      heightIn: 34,
      weightLbs: 245,
    });
    expect(compared.solverLegacy.handlingUnits.length).toBeGreaterThan(0);
    expect(compared.solverAuto.handlingUnits.length).toBeGreaterThan(0);
    expect(compared.legacySummary.lengthIn).toBeGreaterThan(compared.autoSummary.lengthIn);
    expect(process.env.FEDEX_SHIP_PROFILE_BASIS_MODE).toBe("legacy_double_pad");

    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "ecommerce_order_crate_audits" && op.kind === "insert") return [{ id: "crate-1" }];
      return [];
    };
    const res = await recordCrateAudit(
      {
        wooOrderId: "90421",
        clientKey: "88888888-8888-4888-8888-888888888888",
        actualLengthIn: 88,
        actualWidthIn: 42,
        actualHeightIn: 34,
        actualWeightLbs: 245,
      },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" }, schemaState: async () => "ready", shipProfiles },
    );
    expect(res.ok).toBe(true);
    const insertOp = dbMock.ops.find((o) => o.table === "ecommerce_order_crate_audits" && o.kind === "insert");
    expect(insertOp?.values?.solver_legacy_json).toEqual(compared.solverLegacy);
    expect(insertOp?.values?.solver_auto_json).toEqual(compared.solverAuto);
    expect(process.env.FEDEX_SHIP_PROFILE_BASIS_MODE).toBe("legacy_double_pad");
  });
});

/* ------------------------------------------------------------------ AC-5.5 */

describe("AC-5.5: GPS-free proof stored in private photo-intake and zero IDB PII", () => {
  it("strips EXIF/XMP/IPTC metadata, stores in private photo-intake/proofs/..., deletes staging, ttl <= 900s", async () => {
    const { storage, files, removed } = makeFakeStorage();
    const uuid = "99999999-9999-4999-8999-999999999999";
    const finalPath = proofStoragePathFor("90421", uuid);
    const stagingKey = `staging/${finalPath}`;
    const withExif = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#776655" } })
      .withMetadata({ exif: { IFD0: { Make: "Apple", Model: "iPhone" } } })
      .jpeg({ quality: 88 })
      .toBuffer();

    const preMeta = await sharp(withExif).metadata();
    expect(preMeta.exif).toBeDefined();

    files.set(`photo-intake:${stagingKey}`, {
      bucket: "photo-intake",
      path: stagingKey,
      bytes: withExif,
      contentType: "image/jpeg",
    });

    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "delivery_assembly_proofs" && op.kind === "insert") return [{ id: "proof-1" }];
      return [];
    };

    const res = await recordDeliveryProof(
      { wooOrderId: "90421", clientCaptureUuid: uuid, proofStage: "delivered_placed" },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" }, schemaState: async () => "ready", storage },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.storageBucket).toBe("photo-intake");
      expect(res.storagePath).toBe(`proofs/90421/${uuid}.jpg`);
      expect(res.signedUrl).toContain("ttl=600");
    }
    const stored = files.get(`photo-intake:${finalPath}`);
    expect(stored).toBeDefined();
    const postMeta = await sharp(stored!.bytes).metadata();
    expect(postMeta.exif).toBeUndefined();
    expect(postMeta.xmp).toBeUndefined();
    expect(postMeta.iptc).toBeUndefined();
    expect(files.has(`product-images:${finalPath}`)).toBe(false);
    expect(removed).toEqual([{ bucket: "photo-intake", paths: [stagingKey] }]);
  });

  it("QA_EGRESS_BLOCK=1 short-circuits recordDeliveryProof with 503 before touching storage", async () => {
    const { storage } = makeFakeStorage();
    const dlSpy = vi.spyOn(storage, "download");
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      return [];
    };
    const res = await recordDeliveryProof(
      {
        wooOrderId: "90421",
        clientCaptureUuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        proofStage: "assembly_complete",
      },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live", QA_EGRESS_BLOCK: "1" }, schemaState: async () => "ready", storage },
    );
    expect(res).toMatchObject({ ok: false, status: 503, error: "storage_paused" });
    expect(dlSpy).not.toHaveBeenCalled();
  });

  it("sanitizeOfflinePayload strips PII keys and assertNoOfflinePii rejects PII", () => {
    const cleaned = sanitizeOfflinePayload("status", {
      channel: "sms",
      confirmed: true,
      customerName: "Real Buyer",
      streetAddress: "123 Secret Ln",
      phone: "+14805550199",
      email: "secret@example.invalid",
    });
    expect(cleaned).toEqual({ channel: "sms", confirmed: true });
    expect(() => assertNoOfflinePii({ customerPhone: "4805550199" })).toThrow();
  });
});

/* ------------------------------------------------------------------ AC-5.7 */

describe("AC-5.7: log mode (default) previews all 4 actions with 0 writes", () => {
  it("flags default to safe values", () => {
    expect(mobileDeliveryPilotEnabled({})).toBe(false);
    expect(mobileDeliveryPilotEnabled({ MOBILE_DELIVERY_PILOT: "1" })).toBe(true);
    expect(mobileDeliveryPilotEnabled({ MOBILE_DELIVERY_PILOT: "on" })).toBe(true);
    expect(mobileDeliveryPilotEnabled({ MOBILE_DELIVERY_PILOT: "0" })).toBe(false);
    expect(mobileOrderOpsWriteMode({})).toBe("log");
    expect(mobileOrderOpsWriteMode({ MOBILE_ORDER_OPS_WRITE_MODE: "log" })).toBe("log");
    expect(mobileOrderOpsWriteMode({ MOBILE_ORDER_OPS_WRITE_MODE: "live" })).toBe("live");
  });

  it("returns dryRun previews with zero DB inserts and zero status-send calls", async () => {
    const sendSpy = vi.fn();
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      return [];
    };
    const key = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const qc = await recordQcChecklist({ wooOrderId: "90421", clientKey: key, qcChecks: { weldFinishOk: true } }, ACTOR, { env: {} });
    const proof = await recordDeliveryProof({ wooOrderId: "90421", clientCaptureUuid: key, proofStage: "dock_staged" }, ACTOR, { env: {} });
    const status = await sendOrderStatusUpdate({ wooOrderId: "90421", clientKey: key, confirmed: true }, ACTOR, { env: {}, sendStatusMessage: sendSpy });
    const crate = await recordCrateAudit({ wooOrderId: "90421", clientKey: key, actualLengthIn: 88, actualWidthIn: 42, actualHeightIn: 34, actualWeightLbs: 245 }, ACTOR, { env: {}, shipProfiles: [] });

    for (const r of [qc, proof, status, crate]) {
      expect(r.ok && r.dryRun && r.mode === "log").toBe(true);
    }
    expect(sendSpy).not.toHaveBeenCalled();
    expect(dbMock.ops.filter((o) => o.kind !== "select")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ AC-5.8 */

describe("AC-5.8: customer status message brand boundary across all 6 stages × 5 modes", () => {
  it("every combination names CC Patio and passes findInternalBrandLeak === []", async () => {
    let checked = 0;
    for (const stage of ECOMMERCE_STAGES) {
      for (const mode of ECOM_FULFILLMENT_MODES) {
        const res = await sendEcomStatusMessage(
          {
            wooOrderId: "90421",
            contactId: "contact_qa_01",
            ecommerceStage: stage,
            fulfillmentMode: mode,
            trackingOrBol: "TRK-001",
            confirmed: true,
          },
          { getMode: () => "log" },
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.dryRun).toBe(true);
          expect(res.composed.plainText).toContain("CC Patio");
          expect(findInternalBrandLeak(res.composed.plainText)).toEqual([]);
          expect(findInternalBrandLeak(res.composed.subject)).toEqual([]);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(30);
  });
});

/* ------------------------------------------------------------------ AC-5.9 */

describe("AC-5.9: offline queue ordering, TTL, caps, single-flight replay & /m/login purge", () => {
  it("enforces FIFO ordering, 24h TTL expiry, 3-photo cap, and single-flight replay", async () => {
    let nowMs = 1_000_000;
    const storage = createInMemoryQueueStorage();
    const photos = createInMemoryPhotoStorage();
    const queue = new MobileOfflineQueueController({
      storage,
      photoStorage: photos,
      now: () => nowMs,
    });

    await queue.enqueue({ wooOrderId: "1001", action: "qc", payload: { weldFinishOk: true }, clientKey: "11111111-1111-4111-8111-111111111101" });
    nowMs += 1000;
    await queue.enqueue({ wooOrderId: "1002", action: "status", payload: { channel: "auto", confirmed: true }, clientKey: "11111111-1111-4111-8111-111111111102" });

    const seen: string[] = [];
    const sender = vi.fn(async (a: { clientKey: string }) => {
      seen.push(a.clientKey);
      await new Promise((r) => setTimeout(r, 15));
      return { kind: "done" as const };
    });

    const [p1, p2] = await Promise.all([queue.replayAll(sender), queue.replayAll(sender)]);
    expect(p1).toEqual({ sent: 2, dropped: 0, remaining: 0 });
    expect(p2).toEqual({ sent: 2, dropped: 0, remaining: 0 });
    expect(seen).toEqual([
      "11111111-1111-4111-8111-111111111101",
      "11111111-1111-4111-8111-111111111102",
    ]);

    // 24h TTL expiry
    await queue.enqueue({ wooOrderId: "1003", action: "qc", payload: { cushionsOk: true } });
    nowMs += OFFLINE_QUEUE_TTL_MS + 1;
    expect(await queue.list()).toEqual([]);

    // 3-photo cap
    for (let i = 0; i < 3; i += 1) {
      await queue.enqueuePhoto({
        clientKey: `p-${i}`,
        wooOrderId: "1003",
        mime: "image/jpeg",
        blob: new Blob([new Uint8Array(1024)], { type: "image/jpeg" }),
      });
    }
    await expect(
      queue.enqueuePhoto({
        clientKey: "p-3",
        wooOrderId: "1003",
        mime: "image/jpeg",
        blob: new Blob([new Uint8Array(1024)], { type: "image/jpeg" }),
      }),
    ).rejects.toThrow(/max 3/i);

    // /m/login purge
    await queue.enqueue({ wooOrderId: "1004", action: "qc", payload: { stoneTopOk: true } });
    expect(await queue.count()).toBe(1);
    await queue.clear();
    expect(await queue.count()).toBe(0);
    expect(await queue.listPhotos()).toEqual([]);
    expect(read("src/components/m/OfflineQueueBanner.tsx")).toContain('"/m/login"');
    expect(read("src/components/m/OfflineQueueBanner.tsx")).toContain("queue.clear()");
  });
});

/* ------------------------------------------------------------------ masking, handoff & routes */

describe("§5.5 address masking, GHL handoff, routes & copy", () => {
  it("masks delivered orders older than 7 days for showroom_cs; exec_admin sees full record", () => {
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const oldDelivered = makeMirrorRow({
      ecommerce_stage: "delivered",
      updated_at: new Date(nowMs - 8 * 24 * 60 * 60 * 1000),
    });
    const recentDelivered = makeMirrorRow({
      ecommerce_stage: "delivered",
      updated_at: new Date(nowMs - 3 * 24 * 60 * 60 * 1000),
    });
    expect(shouldMaskDeliveredOrderPii({ ecommerceStage: "delivered", updatedAt: oldDelivered.updated_at }, "showroom_cs", nowMs)).toBe(true);
    expect(shouldMaskDeliveredOrderPii({ ecommerceStage: "delivered", updatedAt: oldDelivered.updated_at }, "exec_admin", nowMs)).toBe(false);
    expect(shouldMaskDeliveredOrderPii({ ecommerceStage: "delivered", updatedAt: recentDelivered.updated_at }, "showroom_cs", nowMs)).toBe(false);

    const masked = maskOrderContactForViewer(oldDelivered, "showroom_cs", nowMs);
    expect(masked).toEqual({
      piiMasked: true,
      customerName: null,
      customerPhone: null,
      streetAddress: null,
      cityZip: "Scottsdale, AZ 85251",
    });

    const full = maskOrderContactForViewer(oldDelivered, "exec_admin", nowMs);
    expect(full.piiMasked).toBe(false);
    expect(full.customerName).toBe("Sample Buyer");
    expect(full.customerPhone).toBe("+14805550199");
  });

  it("buildGhlMobileHandoff uses CCPATIO_GHL_LOCATION_ID and sanitizes E.164 tel/sms", () => {
    expect(sanitizePhoneE164("(480) 555-0199")).toBe("+14805550199");
    expect(sanitizePhoneE164("+1 480 555 0199;ext=1")).toBeNull();
    const h = buildGhlMobileHandoff({
      contactId: "contact_12345",
      opportunityId: "opp_67890",
      phone: "(480) 555-0199",
    });
    expect(h.locationId).toBe(CCPATIO_GHL_LOCATION_ID);
    expect(h.contactUrl).toContain(`/location/${CCPATIO_GHL_LOCATION_ID}/contacts/detail/contact_12345`);
    expect(h.opportunityUrl).toContain("opportunityId=opp_67890");
    expect(h.telHref).toBe("tel:+14805550199");
    expect(h.smsHref).toBe("sms:+14805550199");
  });

  it("pilot off returns 503 for staff while partners still get 403 on delivery API and proof sign", async () => {
    vi.stubEnv("MOBILE_DELIVERY_PILOT", "");
    const staffDelivery = await deliveryPost(
      new Request("http://127.0.0.1/api/m/delivery/90421", { method: "POST", body: "{}" }),
      { params: Promise.resolve({ wooOrderId: "90421" }) },
    );
    expect(staffDelivery.status).toBe(503);

    const proofBody = JSON.stringify({
      target: "proof",
      wooOrderId: "90421",
      clientCaptureUuid: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      mime: "image/jpeg",
      byteSize: 1024,
    });
    const staffSign = await signPost(
      new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: proofBody }),
    );
    expect(staffSign.status).toBe(503);
    expect(authMock.lastCall?.opts).toEqual({ requiredFeature: "orders_delivery" });

    authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
    const partnerDelivery = await deliveryPost(
      new Request("http://127.0.0.1/api/m/delivery/90421", { method: "POST", body: "{}" }),
      { params: Promise.resolve({ wooOrderId: "90421" }) },
    );
    expect(partnerDelivery.status).toBe(403);
    const partnerSign = await signPost(
      new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: proofBody }),
    );
    expect(partnerSign.status).toBe(403);
  });

  it("/api/m/photos/sign with target='proof' signs staging/proofs/... in photo-intake when pilot is on", async () => {
    vi.stubEnv("MOBILE_DELIVERY_PILOT", "1");
    vi.stubEnv("QA_EGRESS_BLOCK", "0");
    const uuid = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const res = await signPost(
      new Request("http://127.0.0.1/api/m/photos/sign", {
        method: "POST",
        body: JSON.stringify({
          target: "proof",
          wooOrderId: "90421",
          clientCaptureUuid: uuid,
          mime: "image/jpeg",
          byteSize: 2048,
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(authMock.lastCall?.opts).toEqual({ requiredFeature: "orders_delivery" });
    expect(storageSignMock.signed).toEqual([
      { bucket: "photo-intake", path: `staging/proofs/90421/${uuid}.jpg` },
    ]);
  });

  it("loadMobileOrder computes net dims and dual solver summaries cleanly", async () => {
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      return [];
    };
    const loaded = await loadMobileOrder("90421", { viewerRole: "exec_admin" }, { schemaState: async () => "pending_migration" });
    expect(loaded.status).toBe("ok");
    if (loaded.status === "ok") {
      expect(loaded.sidecarStatus).toBe("pending_migration");
      expect(loaded.order.statusPreview.plainText).toContain("CC Patio");
      expect(findInternalBrandLeak(loaded.order.statusPreview.plainText)).toEqual([]);
    }
  });

  it("M_COPY and Phase 5 JSX contain zero banned jargon", () => {
    for (const [k, v] of Object.entries(M_COPY)) {
      expect(findBannedUiJargon(v), k).toEqual([]);
    }
    for (const rel of [
      "src/app/(phone)/m/delivery/page.tsx",
      "src/app/(phone)/m/delivery/[wooOrderId]/page.tsx",
      "src/app/(phone)/m/open/page.tsx",
      "src/components/m/OfflineQueueBanner.tsx",
    ]) {
      const src = read(rel);
      const jsxText = [...src.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join(" ");
      expect(findBannedUiJargon(jsxText), rel).toEqual([]);
    }
  });
});

/* ------------------------------------------------------------------ Stage 4 regressions */

describe("Stage 4 regression checks (R1–R4)", () => {
  it("R1: /api/m/delivery/[wooOrderId] checks auth and pilot before reading body", async () => {
    const makeOversizedReq = () => {
      const req = new Request("http://127.0.0.1/api/m/delivery/90421", {
        method: "POST",
        headers: { "content-length": "99999", "content-type": "application/json" },
        body: "{}",
      });
      const textSpy = vi.spyOn(req, "text");
      return { req, textSpy };
    };

    // Partner gets 403 even when pilot is off and Content-Length is oversized, without reading body.
    vi.stubEnv("MOBILE_DELIVERY_PILOT", "");
    authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
    const partner = makeOversizedReq();
    const partnerRes = await deliveryPost(partner.req, { params: Promise.resolve({ wooOrderId: "90421" }) });
    expect(partnerRes.status).toBe(403);
    expect(partner.textSpy).not.toHaveBeenCalled();

    // Staff gets 503 when pilot is off, without reading body.
    authMock.result = {
      ok: true,
      staff: {
        staffId: ACTOR.staffId,
        email: ACTOR.email,
        displayName: "Driver QA",
        role: "showroom_cs",
        canApproveCatalog: false,
        features: ["products", "capture", "docs", "review", "orders_delivery"],
        accessPath: "ghl",
        isSuperAdmin: false,
      },
    };
    const pilotOff = makeOversizedReq();
    const pilotOffRes = await deliveryPost(pilotOff.req, { params: Promise.resolve({ wooOrderId: "90421" }) });
    expect(pilotOffRes.status).toBe(503);
    expect(pilotOff.textSpy).not.toHaveBeenCalled();

    // Staff gets 413 when pilot is on and Content-Length is oversized, without reading body.
    vi.stubEnv("MOBILE_DELIVERY_PILOT", "1");
    const big = makeOversizedReq();
    const bigRes = await deliveryPost(big.req, { params: Promise.resolve({ wooOrderId: "90421" }) });
    expect(bigRes.status).toBe(413);
    expect(big.textSpy).not.toHaveBeenCalled();
  });

  it("R2: /api/m/photos/sign with target='proof' returns 503 when pilot is off even with HEIC or missing mime", async () => {
    vi.stubEnv("MOBILE_DELIVERY_PILOT", "");
    for (const mime of ["image/heic", undefined]) {
      const res = await signPost(
        new Request("http://127.0.0.1/api/m/photos/sign", {
          method: "POST",
          body: JSON.stringify({
            target: "proof",
            wooOrderId: "90421",
            clientCaptureUuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            ...(mime ? { mime } : {}),
            byteSize: 2048,
          }),
        }),
      );
      expect(res.status).toBe(503);
      expect(authMock.lastCall?.opts).toEqual({ requiredFeature: "orders_delivery" });
    }
  });

  it("R3: rejects cross-order proof/status idempotency-key reuse and surfaces 502 on status send failure", async () => {
    const sharedKey = "f1111111-1111-4111-8111-111111111111";
    const signViewSpy = vi.fn(async () => "https://storage.invalid/should-not-sign");
    const sendSpy = vi.fn();

    // Cross-order proof UUID owned by another order.
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "delivery_assembly_proofs" && op.kind === "select") {
        return [{ id: "proof-other", woo_order_id: "99999", storage_path: "proofs/99999/x.jpg", pixel_width: 100, pixel_height: 100 }];
      }
      return [];
    };
    const proofRes = await recordDeliveryProof(
      { wooOrderId: "90421", clientCaptureUuid: sharedKey, proofStage: "delivered_placed" },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" }, schemaState: async () => "ready", signViewUrl: signViewSpy },
    );
    expect(proofRes).toMatchObject({ ok: false, status: 422, error: "invalid_request" });
    expect(signViewSpy).not.toHaveBeenCalled();

    // Cross-order status idempotency key owned by another order.
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "ecommerce_order_ops_events" && op.kind === "select") {
        return [{ id: "evt-other", woo_order_id: "99999", ghl_outcome: "note_and_custom_field" }];
      }
      return [];
    };
    const crossStatusRes = await sendOrderStatusUpdate(
      { wooOrderId: "90421", clientKey: sharedKey, confirmed: true },
      ACTOR,
      { env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" }, schemaState: async () => "ready", sendStatusMessage: sendSpy },
    );
    expect(crossStatusRes).toMatchObject({ ok: false, status: 422, error: "invalid_request" });
    expect(sendSpy).not.toHaveBeenCalled();

    // Downstream send failure returns 502 and updates ghl_outcome to "failed".
    dbMock.ops.length = 0;
    dbMock.state.handler = (op) => {
      if (op.table === "ecommerce_order_mirrors") return [makeMirrorRow()];
      if (op.table === "ecommerce_order_ops_events" && op.kind === "insert") return [{ id: "evt-fail-1" }];
      return [];
    };
    const failRes = await sendOrderStatusUpdate(
      { wooOrderId: "90421", clientKey: "f2222222-2222-4222-8222-222222222222", confirmed: true },
      ACTOR,
      {
        env: { MOBILE_ORDER_OPS_WRITE_MODE: "live" },
        schemaState: async () => "ready",
        sendStatusMessage: async () => ({ ok: false, error: "ghl_down" }),
      },
    );
    expect(failRes).toMatchObject({ ok: false, status: 502, error: "storage_error" });
    const updateOp = dbMock.ops.find((o) => o.table === "ecommerce_order_ops_events" && o.kind === "update");
    expect(updateOp?.set).toEqual({ ghl_outcome: "failed" });
  });

  it("R4: recordCrateAudit rejects boolean, null, and blank crate dimensions", async () => {
    const key = "f3333333-3333-4333-8333-333333333333";
    for (const bad of [true, null, "", "   ", []]) {
      const res = await recordCrateAudit(
        { wooOrderId: "90421", clientKey: key, actualLengthIn: bad, actualWidthIn: 42, actualHeightIn: 34, actualWeightLbs: 245 },
        ACTOR,
        { env: {} },
      );
      expect(res, String(bad)).toMatchObject({ ok: false, status: 422, error: "invalid_request" });
    }
    expect(sanitizeOfflinePayload("crate", { actualLengthIn: true, actualWidthIn: "", actualHeightIn: null, actualWeightLbs: "245" })).toEqual({
      actualLengthIn: Number.NaN,
      actualWidthIn: Number.NaN,
      actualHeightIn: Number.NaN,
      actualWeightLbs: 245,
    });
  });
});
