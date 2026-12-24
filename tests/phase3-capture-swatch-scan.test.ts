/**
 * Phase 3: Full-resolution camera capture, HEIC sniff, quality floors, ADR-3.2
 * planned-key compatibility, insert-only swatch staging, lazy barcode fallback,
 * 1:1 AR markup & stand-in suppression, photo-first /m/products ordering, and
 * [sku] detail route security.
 *
 * Offline only: real sharp, in-memory PhotoStorage/VaultStorage, fake DB.
 * Zero literal staff/partner emails.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => {
  const ops: Array<{ kind: string; table: string | null; values?: Record<string, unknown>; set?: Record<string, unknown> }> = [];
  const selectQueue = new Map<string, unknown[][]>();
  const certifiedRows = new Map<string, { id: string; status: string; updated_at: string }>();
  const failInsertTables = new Set<string>();

  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };

  const makeChain = (op: { kind: string; table: string | null; values?: Record<string, unknown>; set?: Record<string, unknown> }) => {
    const c: Record<string, unknown> = {};
    for (const m of ["leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy", "for", "onConflictDoNothing", "onConflictDoUpdate"]) {
      c[m] = () => c;
    }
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
    c.returning = () => c;
    c.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          ops.push(op);
          if (op.kind === "insert" && op.table !== null && failInsertTables.has(op.table)) {
            throw new Error(`duplicate key value violates unique constraint "${op.table}_internal_uidx"`);
          }
          if (op.kind === "select") {
            const q = selectQueue.get(op.table ?? "") ?? [];
            return q.length > 0 ? q.shift() : [];
          }
          if (op.kind === "insert" && op.table === "finish_intake") {
            const now = new Date("2026-12-24T12:00:00Z");
            return [
              {
                id: "intake-new-1",
                source_key: op.values?.source_key ?? "m-capture:test",
                category_folder: op.values?.category_folder ?? "Fabrics",
                original_filename: op.values?.original_filename ?? "mobile-swatch.jpg",
                raw_reference_url: op.values?.raw_reference_url ?? null,
                texture_2048_url: null,
                thumb_512_url: null,
                source_width: op.values?.source_width ?? null,
                source_height: op.values?.source_height ?? null,
                crop_x: null,
                crop_y: null,
                crop_side_px: null,
                crop_x_norm: null,
                crop_y_norm: null,
                crop_side_norm: null,
                material_class: op.values?.material_class ?? null,
                display_name: op.values?.display_name ?? null,
                vendor_sku: op.values?.vendor_sku ?? null,
                material_description: null,
                pattern_mode: op.values?.pattern_mode ?? null,
                repeat_w_in: op.values?.repeat_w_in ?? null,
                repeat_h_in: op.values?.repeat_h_in ?? null,
                proposed_sku: op.values?.proposed_sku ?? null,
                canonical_sku: null,
                status: op.values?.status ?? "pending",
                texture_sha256: null,
                raw_source_file: op.values?.raw_source_file ?? null,
                certified_at: null,
                certified_by: null,
                created_at: now,
                updated_at: now,
              },
            ];
          }
          if (op.kind === "insert" && op.table === "product_assets") {
            return [{ id: "asset-gallery-1" }];
          }
          return [];
        })
        .then(resolve, reject);
    return c;
  };

  const db: Record<string, unknown> = {
    select: () => makeChain({ kind: "select", table: null }),
    insert: (t: unknown) => makeChain({ kind: "insert", table: tableName(t) }),
    update: (t: unknown) => makeChain({ kind: "update", table: tableName(t) }),
    delete: (t: unknown) => makeChain({ kind: "delete", table: tableName(t) }),
    execute: async () => [],
  };
  db.transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);

  return {
    ops,
    selectQueue,
    certifiedRows,
    failInsertTables,
    db,
    queue(table: string, rows: unknown[]) {
      const q = selectQueue.get(table) ?? [];
      q.push(rows);
      selectQueue.set(table, q);
    },
    reset() {
      ops.length = 0;
      selectQueue.clear();
      failInsertTables.clear();
    },
  };
});

const authMock = vi.hoisted(() => ({
  result: {
    ok: true as const,
    staff: {
      staffId: "staff-1",
      email: "editor@ccpatio.com",
      displayName: "Editor",
      role: "exec_admin" as const,
      canApproveCatalog: true,
      features: ["products", "capture", "docs", "review", "orders_delivery", "feeds_sentinel"] as string[],
      accessPath: "protected" as const,
      isSuperAdmin: true,
    },
  } as Record<string, unknown>,
  createSignedUploadCalls: 0,
}));

/**
 * Stage 4: pass-through wrapper around the REAL `commitStagedPhoto`. Route-level tests can
 * record its input or substitute a failure; every other caller runs the real pipeline.
 */
const pipelineMock = vi.hoisted(() => ({
  lastInput: null as Record<string, unknown> | null,
  override: null as null | ((input: Record<string, unknown>) => Promise<unknown>),
}));

vi.mock("@/server/assets/photo-pipeline", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/assets/photo-pipeline")>();
  return {
    ...real,
    commitStagedPhoto: async (input: Parameters<typeof real.commitStagedPhoto>[0]) => {
      pipelineMock.lastInput = input as unknown as Record<string, unknown>;
      if (pipelineMock.override) {
        return pipelineMock.override(input as unknown as Record<string, unknown>);
      }
      return real.commitStagedPhoto(input);
    },
  };
});

vi.mock("@/server/db/client", () => ({
  getDb: () => dbMock.db,
  closeDb: async () => undefined,
}));

vi.mock("@/server/assets/finish-assets", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/assets/finish-assets")>();
  return {
    ...real,
    ensureFinishAssetProvenanceColumns: async () => undefined,
  };
});

vi.mock("@/server/staff/m-route-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/staff/m-route-auth")>();
  return {
    ...real,
    requireMobileStaff: async () => authMock.result,
  };
});

vi.mock("@/lib/supabase-storage", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/supabase-storage")>();
  return {
    ...real,
    createSignedUploadUrlUpsert: async (_bucket: string, storagePath: string) => {
      authMock.createSignedUploadCalls += 1;
      return {
        path: storagePath,
        token: "test-token",
        signedUrl: `https://storage.phase3.invalid/upload/${encodeURIComponent(storagePath)}`,
      };
    },
  };
});

import {
  detectHeicBrand,
  evaluateDownsampledQuality,
  minPixelsFor,
  PRODUCT_FLOOR_ADVISORY,
  PRODUCT_WARN_PIXELS,
  qualityGateMode,
  SWATCH_MACRO_FLOOR,
  validateSwatchSpec,
} from "@/lib/camera/quality-thresholds";
import { HEIC_UNSUPPORTED_MESSAGE } from "@/lib/image-upload";
import { findBannedUiJargon, isMobileSkuParam, M_COPY, MOBILE_SKU_PARAM_REGEX } from "@/lib/m/m-copy";
import {
  commitStagedPhoto,
  PHOTO_INTAKE_BUCKET,
  PHOTO_MASTER_BUCKET,
  PHOTO_MAX_BYTES,
  photoMasterTooLargeMessage,
  photoTooSmallMessage,
  stagingKeyFor,
  type PhotoStorage,
} from "@/server/assets/photo-pipeline";
import { stageMobileSwatchIntake } from "@/server/ecommerce/finish-intake";
import { confirmAssetCore, KIND_POLICY, planAssetUpload, type VaultStorage } from "@/server/pim/asset-vault";
import { STAND_IN_3D_ENTRIES, standInByWooId } from "@/server/sentinel/standIns";
import { POST as signPost } from "@/app/api/m/photos/sign/route";
import { POST as commitPost } from "@/app/api/m/photos/commit/route";
import {
  buildScannedProductHref,
  detectWithBarcodeFallback,
} from "@/components/m/BarcodeScannerModal";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS } from "@/server/staff/roles";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const INTERNAL_EDITOR_EMAIL =
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.find((a) => a.email.endsWith("@ccpatio.com"))?.email ??
  "internal-editor@ccpatio.com";

function memoryPhotoStorage(seed: Record<string, Uint8Array> = {}) {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>(
    Object.entries(seed).map(([k, bytes]) => [k, { bytes }]),
  );
  const removed: string[] = [];
  const storage: PhotoStorage = {
    async download(bucket, p) {
      return objects.get(`${bucket}/${p}`)?.bytes ?? null;
    },
    async upload(bucket, p, bytes, contentType) {
      objects.set(`${bucket}/${p}`, { bytes, contentType });
    },
    async remove(bucket, paths) {
      for (const p of paths) {
        removed.push(`${bucket}/${p}`);
        objects.delete(`${bucket}/${p}`);
      }
    },
    async exists(bucket, p) {
      return objects.has(`${bucket}/${p}`);
    },
    async list() {
      return [];
    },
    publicUrl(bucket, p) {
      return `https://sb.phase3.invalid/storage/v1/object/public/${bucket}/${p}`;
    },
  };
  return { objects, removed, storage };
}

function makeHeicBuffer(brand: string): Uint8Array {
  const buf = new Uint8Array(24);
  buf[3] = 24;
  // "ftyp"
  buf[4] = 0x66;
  buf[5] = 0x74;
  buf[6] = 0x79;
  buf[7] = 0x70;
  for (let i = 0; i < 4; i += 1) {
    buf[8 + i] = brand.charCodeAt(i);
  }
  return buf;
}

async function makeGpsJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 160, g: 140, b: 120 } } })
    .jpeg({ quality: 75 })
    .withExif({
      IFD0: { Make: "Phase3Phone", Model: "TestCam" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "33/1 29/1 40/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "111/1 55/1 33/1",
      },
    })
    .withXmp(
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="33,29.67N"/></rdf:RDF></x:xmpmeta>`,
    )
    .toBuffer();
}

beforeAll(() => {
  vi.stubEnv("QA_EGRESS_BLOCK", "");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  dbMock.reset();
  authMock.createSignedUploadCalls = 0;
  authMock.result = {
    ok: true,
    staff: {
      staffId: "staff-1",
      email: INTERNAL_EDITOR_EMAIL,
      displayName: "Exec",
      role: "exec_admin",
      canApproveCatalog: true,
      features: ["products", "capture", "docs", "review", "orders_delivery", "feeds_sentinel"],
      accessPath: "protected",
      isSuperAdmin: true,
    },
  };
  vi.stubEnv("QA_EGRESS_BLOCK", "");
  vi.stubEnv("CAMERA_QUALITY_GATE_MODE", "");
  pipelineMock.lastInput = null;
  pipelineMock.override = null;
});

describe("quality thresholds & ISO-BMFF HEIC brand sniff (AC-3.2, AC-3.3)", () => {
  it.each(["heic", "heix", "hevc", "hevx", "mif1", "msf1"])(
    "detectHeicBrand recognizes ftyp%s",
    (brand) => {
      expect(detectHeicBrand(makeHeicBuffer(brand))).toBe(true);
    },
  );

  it("rejects short buffers and non-HEIC ftyp boxes", () => {
    expect(detectHeicBrand(new Uint8Array(8))).toBe(false);
    expect(detectHeicBrand(makeHeicBuffer("isom"))).toBe(false);
    expect(detectHeicBrand(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
  });

  it("qualityGateMode defaults to advisory_only and flips only on exact enforce", () => {
    expect(qualityGateMode({})).toBe("advisory_only");
    expect(qualityGateMode({ CAMERA_QUALITY_GATE_MODE: "ENFORCE" })).toBe("advisory_only");
    expect(qualityGateMode({ CAMERA_QUALITY_GATE_MODE: "enforce" })).toBe("enforce");
    expect(minPixelsFor("gallery_slot", "advisory_only")).toBe(PRODUCT_FLOOR_ADVISORY);
    expect(minPixelsFor("gallery_slot", "enforce")).toBe(PRODUCT_WARN_PIXELS);
    expect(minPixelsFor("swatch", "enforce")).toBe(SWATCH_MACRO_FLOOR);
  });

  it("evaluates 512x384 downsample quality in under 150 ms", () => {
    const w = 512;
    const h = 384;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const checker = ((x >> 3) + (y >> 3)) & 1 ? 180 : 90;
        rgba[i] = checker;
        rgba[i + 1] = checker;
        rgba[i + 2] = checker;
        rgba[i + 3] = 255;
      }
    }
    const res = evaluateDownsampledQuality({
      width: w,
      height: h,
      rgba,
      nativeWidth: 3464,
      nativeHeight: 2600,
      target: "gallery_slot",
      mode: "advisory_only",
    });
    expect(res.elapsedMs).toBeLessThan(150);
    expect(res.belowFloor).toBe(false);
    expect(res.belowWarn).toBe(true);
    expect(res.warnings.some((wMsg) => wMsg.includes("12 MP"))).toBe(true);
  });

  it("validateSwatchSpec validates solid vs repeat dimensions", () => {
    const okSolid = validateSwatchSpec({
      displayName: "Sunbrella Canvas Coal",
      materialClass: "sunbrella",
      vendorSku: "4043",
      sampleWidthIn: 6,
      sampleHeightIn: 6,
      patternMode: "solid",
      repeatWIn: 12,
      repeatHIn: 12,
    });
    expect(okSolid.ok).toBe(true);
    if (okSolid.ok) {
      expect(okSolid.value.repeatWIn).toBeNull();
      expect(okSolid.value.repeatHIn).toBeNull();
    }
    expect(
      validateSwatchSpec({
        displayName: "Stripe",
        materialClass: "sunbrella",
        sampleWidthIn: 6,
        sampleHeightIn: 6,
        patternMode: "repeat",
        repeatWIn: null,
        repeatHIn: null,
      }).ok,
    ).toBe(false);
  });
});

describe("photo pipeline HEIC guard, pixel floors & GPS stripping (AC-3.1, AC-3.2, AC-3.3)", () => {
  it("raw HEIC renamed .jpg returns 415 BEFORE sharp runs and removes staging", async () => {
    const sharpSpy = vi.spyOn(sharp.prototype, "metadata");
    const masterPath = "showroom/FIN-BRV-CLB-CHA-34X34/1700000000000-abcdef.jpg";
    const stagingKey = stagingKeyFor(masterPath);
    const { storage, objects, removed } = memoryPhotoStorage({
      [`${PHOTO_INTAKE_BUCKET}/${stagingKey}`]: makeHeicBuffer("heic"),
    });

    const res = await commitStagedPhoto({ masterPath, storage, minPixels: PRODUCT_FLOOR_ADVISORY });
    expect(res).toEqual({ ok: false, status: 415, error: HEIC_UNSUPPORTED_MESSAGE });
    expect(sharpSpy).not.toHaveBeenCalled();
    expect(removed).toContain(`${PHOTO_INTAKE_BUCKET}/${stagingKey}`);
    expect(objects.has(`${PHOTO_INTAKE_BUCKET}/${stagingKey}`)).toBe(false);
    sharpSpy.mockRestore();
  });

  it("enforces 6 MP advisory floor and 12 MP strict floor with staging cleanup", async () => {
    // 2.07 MP (1920 x 1080)
    const small = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: "#999" } })
      .jpeg({ quality: 70 })
      .toBuffer();
    const p1 = "showroom/FIN-BRV-CLB-CHA-34X34/1700000000001-abcdef.jpg";
    const s1 = memoryPhotoStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(p1)}`]: small });
    const r1 = await commitStagedPhoto({ masterPath: p1, storage: s1.storage, minPixels: minPixelsFor("gallery_slot", "advisory_only") });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.status).toBe(422);
    expect(s1.removed).toContain(`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(p1)}`);

    // 9 MP (3000 x 3000) — passes advisory, fails enforce
    const nineMp = await sharp({ create: { width: 3000, height: 3000, channels: 3, background: "#888" } })
      .jpeg({ quality: 50 })
      .toBuffer();
    const p2 = "showroom/FIN-BRV-CLB-CHA-34X34/1700000000002-abcdef.jpg";
    const s2 = memoryPhotoStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(p2)}`]: nineMp });
    const r2 = await commitStagedPhoto({ masterPath: p2, storage: s2.storage, minPixels: minPixelsFor("gallery_slot", "advisory_only") });
    expect(r2.ok).toBe(true);

    const p3 = "showroom/FIN-BRV-CLB-CHA-34X34/1700000000003-abcdef.jpg";
    const s3 = memoryPhotoStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(p3)}`]: nineMp });
    const r3 = await commitStagedPhoto({ masterPath: p3, storage: s3.storage, minPixels: minPixelsFor("gallery_slot", "enforce") });
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.status).toBe(422);
    expect(s3.removed).toContain(`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(p3)}`);
  });

  it("4032x3024 GPS-tagged JPEG commits cleanly with zero EXIF/XMP/IPTC on master", async () => {
    const raw = await makeGpsJpeg(4032, 3024);
    const masterPath = "showroom/FIN-BRV-CLB-CHA-34X34/1700000000004-abcdef.jpg";
    const { storage, objects, removed } = memoryPhotoStorage({
      [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(masterPath)}`]: raw,
    });
    const res = await commitStagedPhoto({
      masterPath,
      storage,
      minPixels: minPixelsFor("gallery_slot", "enforce"),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const masterBytes = objects.get(`${PHOTO_MASTER_BUCKET}/${masterPath}`)?.bytes;
    expect(masterBytes).toBeDefined();
    const meta = await sharp(Buffer.from(masterBytes!)).metadata();
    expect(meta.width).toBe(4032);
    expect(meta.height).toBe(3024);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(removed).toContain(`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(masterPath)}`);
  });
});

describe("ADR-3.2 planned-key compatibility (planAssetUpload -> commitStagedPhoto -> confirmAssetCore)", () => {
  it("gallery key minted by planAssetUpload passes both commitStagedPhoto and confirmAssetCore", async () => {
    const sku = "FIN-BRV-CLB-CHA-34X34";
    dbMock.queue("sku_mappings", [{ sku }]);
    dbMock.queue("product_assets", []);

    const planned = await planAssetUpload({
      globalSku: sku,
      kind: "gallery",
      filename: "mobile-front.jpg",
    });
    expect(planned.path).toMatch(new RegExp(`^${sku}/gallery/1-[a-f0-9]{16}\\.jpg$`));

    const jpeg = await makeGpsJpeg(3000, 2200); // 6.6 MP
    const mem = memoryPhotoStorage({
      [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(planned.path)}`]: jpeg,
    });

    const committed = await commitStagedPhoto({
      masterPath: planned.path,
      storage: mem.storage,
      minPixels: PRODUCT_FLOOR_ADVISORY,
      naming: { slug: sku, viewLabel: "front" },
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;

    const vaultStorage: VaultStorage = {
      async download(bucket, p) {
        const hit = mem.objects.get(`${bucket}/${p}`);
        if (!hit) throw new Error("not found");
        return { bytes: hit.bytes, contentType: hit.contentType ?? "image/jpeg" };
      },
      async remove(bucket, p) {
        await mem.storage.remove(bucket, [p]);
      },
      publicUrl(bucket, p) {
        return mem.storage.publicUrl(bucket, p);
      },
    };

    dbMock.queue("sku_mappings", [{ sku }]);
    dbMock.queue("product_assets", [{ sort: 0 }]);

    const confirmed = await confirmAssetCore(
      {
        globalSku: sku,
        kind: "gallery",
        storagePath: planned.path,
        originalFilename: "mobile-front.jpg",
        altText: "Bravada Club Chair front",
      },
      vaultStorage,
    );
    expect(confirmed.id).toBe("asset-gallery-1");
    expect(confirmed.storagePath).toBe(planned.path);
  });
});

describe("stageMobileSwatchIntake insert-only contract (AC-3.4)", () => {
  it("inserts a pending m-capture:<uuid> row and never updates certified rows", async () => {
    dbMock.certifiedRows.set("cert-1", {
      id: "cert-1",
      status: "certified",
      updated_at: "2026-12-01T00:00:00.000Z",
    });

    const staged = await stageMobileSwatchIntake({
      rawReferenceUrl: "https://sb.phase3.invalid/storage/v1/object/public/product-images/finishes/mobile-intake/1.jpg",
      displayName: "Sunbrella Canvas Flax",
      materialClass: "sunbrella",
      vendorSku: "4040",
      patternMode: "repeat",
      repeatWIn: 12,
      repeatHIn: 18,
      sourceWidth: 2048,
      sourceHeight: 1536,
      actor: INTERNAL_EDITOR_EMAIL,
    });

    expect(staged.status).toBe("pending");
    expect(staged.sourceKey).toMatch(/^m-capture:[0-9a-f-]{36}$/i);
    expect(staged.patternMode).toBe("striped");
    expect(dbMock.ops.filter((o) => o.kind === "update" || o.kind === "delete")).toEqual([]);
    expect(dbMock.certifiedRows.get("cert-1")?.updated_at).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("/api/m/photos/sign and /api/m/photos/commit security & QA egress guards", () => {
  it("blocks partners and missing capture grant with 403 and unauthenticated with 401", async () => {
    authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
    const pSign = await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: "{}" }));
    expect(pSign.status).toBe(403);
    const pCommit = await commitPost(new Request("http://127.0.0.1/api/m/photos/commit", { method: "POST", body: "{}" }));
    expect(pCommit.status).toBe(403);

    authMock.result = { ok: false, status: 403, reason: "feature_not_granted", feature: "capture" };
    const fSign = await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: "{}" }));
    expect(fSign.status).toBe(403);

    authMock.result = { ok: false, status: 401, reason: "unauthenticated" };
    const uSign = await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: "{}" }));
    expect(uSign.status).toBe(401);
  });

  it("refuses > 4 KB JSON, > 50 MB byteSize, and HEIC/GIF MIME", async () => {
    const bigBody = JSON.stringify({ target: "swatch", pad: "x".repeat(5000) });
    expect((await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: bigBody }))).status).toBe(413);

    const over50 = JSON.stringify({ target: "swatch", mime: "image/jpeg", byteSize: PHOTO_MAX_BYTES + 1 });
    expect((await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: over50 }))).status).toBe(413);

    const heicMime = JSON.stringify({ target: "swatch", mime: "image/heic", byteSize: 1000 });
    const heicRes = await signPost(new Request("http://127.0.0.1/api/m/photos/sign", { method: "POST", body: heicMime }));
    expect(heicRes.status).toBe(415);
    expect((await heicRes.json()).message).toBe(HEIC_UNSUPPORTED_MESSAGE);
  });

  it("returns 503 storage_paused when QA_EGRESS_BLOCK=1 with zero storage calls", async () => {
    vi.stubEnv("QA_EGRESS_BLOCK", "1");
    const res = await signPost(
      new Request("http://127.0.0.1/api/m/photos/sign", {
        method: "POST",
        body: JSON.stringify({ target: "swatch", mime: "image/jpeg", byteSize: 1024 }),
      }),
    );
    expect(res.status).toBe(503);
    expect(authMock.createSignedUploadCalls).toBe(0);
  });

  it("sign and commit never call request.formData() and never call WooCommerce", () => {
    for (const rel of ["src/app/api/m/photos/sign/route.ts", "src/app/api/m/photos/commit/route.ts"]) {
      const src = read(rel);
      expect(src).not.toContain("formData");
      expect(src).not.toMatch(/woo-rest-client|woo-catalog-sync/);
    }
  });

  it("commit refuses non-merchandising editor on gallery_slot and swatch with 403", async () => {
    authMock.result = {
      ok: true,
      staff: {
        staffId: "staff-viewer",
        email: "viewer@example.invalid",
        displayName: "Viewer",
        role: "showroom_cs",
        canApproveCatalog: false,
        features: ["products", "capture"],
        accessPath: "superadmin_invite",
        isSuperAdmin: false,
      },
    };
    const res = await commitPost(
      new Request("http://127.0.0.1/api/m/photos/commit", {
        method: "POST",
        body: JSON.stringify({
          target: "swatch",
          finalKey: "finishes/mobile-intake/1700000000000-abcdef012345.jpg",
          swatch: {
            displayName: "Test",
            materialClass: "sunbrella",
            sampleWidthIn: 6,
            sampleHeightIn: 6,
            patternMode: "solid",
          },
        }),
      }),
    );
    expect(res.status).toBe(403);
  });
});

describe("scanner lazy fallback, AR markup, [sku] guard, ordering & copy hygiene", () => {
  it("falls back to lazy @zxing/browser when BarcodeDetector is absent (AC-3.5)", async () => {
    const original = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
    try {
      const loadZxing = vi.fn(async () => ({
        BrowserMultiFormatReader: class {
          decodeFromImageElement = async () => ({ getText: () => "FIN-BRV-SWG-96X32" });
        },
      }));
      const decoded = await detectWithBarcodeFallback({} as HTMLImageElement, { loadZxing });
      expect(loadZxing).toHaveBeenCalledTimes(1);
      expect(decoded).toEqual({ text: "FIN-BRV-SWG-96X32", engine: "zxing" });
      expect(buildScannedProductHref("FIN-BRV-SWG-96X32")).toBe("/m/products/FIN-BRV-SWG-96X32");
    } finally {
      if (original !== undefined) {
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = original;
      }
    }
  });

  it("BarcodeScannerModal never statically imports @zxing/browser", () => {
    const src = read("src/components/m/BarcodeScannerModal.tsx");
    expect(src).not.toMatch(/^import\s+.*@zxing\/browser/m);
    expect(src).toContain('import("@zxing/browser")');
  });

  it("pins MOBILE_SKU_PARAM_REGEX to product-image-url.ts SKU_PATTERN (AC-3.8)", () => {
    const imgUrlSrc = read("src/lib/product-image-url.ts");
    const match = imgUrlSrc.match(/const SKU_PATTERN = (\/.+\/);/);
    expect(match?.[1]).toBe(`/${MOBILE_SKU_PARAM_REGEX.source}/`);
    expect(isMobileSkuParam("FIN-BRV-SWG-96X32")).toBe(true);
    expect(isMobileSkuParam("FIN/BAD")).toBe(false);
    expect(isMobileSkuParam("FIN..BAD")).toBe(false);
    expect(isMobileSkuParam("fin-lower")).toBe(false);
  });

  it("detail page enforces AR rules, stand-in suppression, zero cost columns, and safe interrupts (AC-3.6, AC-3.8)", () => {
    const src = read("src/app/(phone)/m/products/[sku]/page.tsx");
    expect(src).toContain('rel="ar"');
    expect(src).toMatch(/<a[^>]*rel="ar"[^>]*>[\s\S]{0,120}<img/);
    expect(src).toContain("resizable=false");
    expect(src).toContain("standInByWooId");
    expect(standInByWooId(30390)).not.toBeNull();
    expect(STAND_IN_3D_ENTRIES.length).toBeGreaterThan(0);
    const selectBlock = src.slice(src.indexOf(".select({"), src.indexOf(".from(ecommerce_listings)"));
    expect(selectBlock).not.toMatch(/cost|margin|supplier|vendor|wholesale|landed|markup/i);
    expect(src).toContain("notFound()");
    expect(src).toContain("forbidden()");
  });

  it("unfiltered /m/products orders photo+MSRP first and pushes 3P- down within rank (AC-3.7)", () => {
    const src = read("src/app/(phone)/m/products/page.tsx");
    expect(src).toContain("gallery_image_urls");
    expect(src).toContain("aluminum_msrp");
    expect(src).toContain("LIKE '3P-%'");
    expect(src).toContain("isMobileSkuParam(p.sku)");
  });

  it("client capture components use exact JPEG/PNG/WebP accept list, never IMAGE_PICKER_ACCEPT, and zero banned jargon", () => {
    const clientFiles = [
      "src/components/m/GuidedCameraCapture.tsx",
      "src/components/m/SwatchCaptureForm.tsx",
      "src/components/m/BarcodeScannerModal.tsx",
    ];
    for (const rel of clientFiles) {
      const src = read(rel);
      expect(src, rel).not.toContain("IMAGE_PICKER_ACCEPT");
      expect(src, rel).not.toMatch(/localStorage|sessionStorage|brand\/anvil-config|internal-route-guard/);
    }
    expect(read("src/components/m/GuidedCameraCapture.tsx")).toContain('"image/jpeg,image/png,image/webp"');
    expect(read("src/components/m/SwatchCaptureForm.tsx")).toContain('"image/jpeg,image/png,image/webp"');

    for (const [k, v] of Object.entries(M_COPY)) {
      expect(findBannedUiJargon(v), `M_COPY.${k}`).toEqual([]);
    }
  });
});

/* ───────────────────────── Stage 4 adversarial QC repairs (R1–R5) ───────────────────────── */

const QA_SKU = "FIN-BRV-CLB-CHA-34X34";
const GALLERY_KEY = `${QA_SKU}/gallery/1-0123456789abcdef.jpg`;
const SHOWROOM_KEY = `showroom/${QA_SKU}/1700000000000-abcdef.jpg`;
const SWATCH_KEY = "finishes/mobile-intake/1700000000000-abcdef012345.jpg";
const VALID_SWATCH = {
  displayName: "Sunbrella Canvas Flax",
  materialClass: "sunbrella",
  sampleWidthIn: 6,
  sampleHeightIn: 6,
  patternMode: "solid",
};

function captureOnlyStaff(): Record<string, unknown> {
  return {
    ok: true,
    staff: {
      staffId: "staff-capture-only",
      email: "capture-only@example.invalid",
      displayName: "Capture Only",
      role: "showroom_cs",
      canApproveCatalog: false,
      features: ["products", "capture"],
      accessPath: "superadmin_invite",
      isSuperAdmin: false,
    },
  };
}

const postJson = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", body: JSON.stringify(body), headers });
const SIGN_URL = "http://127.0.0.1/api/m/photos/sign";
const COMMIT_URL = "http://127.0.0.1/api/m/photos/commit";

describe("Stage 4 R1: sign enforces canEditCatalogMerchandising for gallery_slot and swatch", () => {
  it("refuses a capture-only (non-editor) caller with 403 before any key, DB read or signed URL", async () => {
    authMock.result = captureOnlyStaff();
    for (const body of [
      { target: "gallery_slot", globalSku: QA_SKU, slot: "front", mime: "image/jpeg", byteSize: 1024 },
      { target: "swatch", mime: "image/jpeg", byteSize: 1024 },
    ]) {
      const res = await signPost(postJson(SIGN_URL, body));
      expect(res.status, body.target).toBe(403);
      const json = (await res.json()) as { message?: string };
      expect(json.message).toBe(M_COPY.captureGalleryEditRequired);
    }
    expect(authMock.createSignedUploadCalls).toBe(0);
    expect(dbMock.ops.filter((o) => o.kind === "select")).toEqual([]);
  });

  it("still signs floor_stock for a capture-only caller (floor stock is not a catalog edit)", async () => {
    authMock.result = captureOnlyStaff();
    dbMock.queue("sku_mappings", [{ sku: QA_SKU }]);
    const res = await signPost(
      postJson(SIGN_URL, { target: "floor_stock", globalSku: QA_SKU, mime: "image/jpeg", byteSize: 1024, website: false }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { finalKey: string };
    expect(isVersionedImagePathForTest(json.finalKey)).toBe(true);
    expect(authMock.createSignedUploadCalls).toBe(1);
  });
});

function isVersionedImagePathForTest(key: string): boolean {
  return new RegExp(`^showroom/${QA_SKU}/\\d{10,16}-[a-z0-9]{6,16}\\.jpg$`).test(key);
}

describe("Stage 4 R2: the 15 MB gallery registrar cap is bounded before product-images is written", () => {
  it("commitStagedPhoto({ maxMasterBytes }) returns 413, writes zero product-images objects and removes staging", async () => {
    const jpeg = await makeGpsJpeg(3000, 2200);
    const staged = `${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(GALLERY_KEY)}`;
    const mem = memoryPhotoStorage({ [staged]: jpeg });
    const res = await commitStagedPhoto({
      masterPath: GALLERY_KEY,
      storage: mem.storage,
      minPixels: PRODUCT_FLOOR_ADVISORY,
      maxMasterBytes: 1024, // far below the processed master's size
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(413);
      expect(findBannedUiJargon(res.error)).toEqual([]);
    }
    expect([...mem.objects.keys()].filter((k) => k.startsWith(`${PHOTO_MASTER_BUCKET}/`))).toEqual([]);
    expect(mem.removed).toContain(staged);
  });

  it("omitting maxMasterBytes keeps the Phase 0b default (existing callers unchanged)", async () => {
    const jpeg = await makeGpsJpeg(3000, 2200);
    const mem = memoryPhotoStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(GALLERY_KEY)}`]: jpeg });
    const res = await commitStagedPhoto({ masterPath: GALLERY_KEY, storage: mem.storage });
    expect(res.ok).toBe(true);
    expect(mem.objects.has(`${PHOTO_MASTER_BUCKET}/${GALLERY_KEY}`)).toBe(true);
  });

  it("sign refuses a gallery_slot upload over KIND_POLICY.gallery.maxBytes with 413 before planAssetUpload", async () => {
    // Phase 5.1: the vault gallery cap now equals the 50 MiB product-images bucket cap.
    expect(KIND_POLICY.gallery.maxBytes).toBe(52_428_800);
    const res = await signPost(
      postJson(SIGN_URL, {
        target: "gallery_slot",
        globalSku: QA_SKU,
        slot: "front",
        mime: "image/jpeg",
        byteSize: KIND_POLICY.gallery.maxBytes + 1,
      }),
    );
    expect(res.status).toBe(413);
    // Stage 4 (R5): the vault gallery cap equals PHOTO_MAX_BYTES, so the shared 50 MiB
    // photo gate answers first — pin the exact plain-English copy (no either/or).
    expect(KIND_POLICY.gallery.maxBytes).toBe(PHOTO_MAX_BYTES);
    expect(((await res.json()) as { message?: string }).message).toBe(M_COPY.captureSwatchError413);
    expect(dbMock.ops.filter((o) => o.table === "sku_mappings")).toEqual([]);
    expect(authMock.createSignedUploadCalls).toBe(0);

    // A 20 MB photo (over the old 15 MB cap) now passes the size gates for floor stock.
    dbMock.queue("sku_mappings", [{ sku: QA_SKU }]);
    const floor = await signPost(
      postJson(SIGN_URL, {
        target: "floor_stock",
        globalSku: QA_SKU,
        mime: "image/jpeg",
        byteSize: 20 * 1024 * 1024,
        website: false,
      }),
    );
    expect(floor.status).toBe(200);
  });

  it("commit passes the vault gallery cap to commitStagedPhoto for gallery_slot only, and maps its 413 to plain English", async () => {
    pipelineMock.override = async () => ({ ok: false, status: 413, error: "raw pipeline 413" });

    const gallery = await commitPost(
      postJson(COMMIT_URL, { target: "gallery_slot", globalSku: QA_SKU, slot: "front", finalKey: GALLERY_KEY }),
    );
    expect(pipelineMock.lastInput?.maxMasterBytes).toBe(KIND_POLICY.gallery.maxBytes);
    expect(gallery.status).toBe(413);
    expect(((await gallery.json()) as { message?: string }).message).toBe(M_COPY.captureGalleryTooLarge);

    const floor = await commitPost(
      postJson(COMMIT_URL, { target: "floor_stock", globalSku: QA_SKU, finalKey: SHOWROOM_KEY }),
    );
    expect(pipelineMock.lastInput?.maxMasterBytes).toBeUndefined();
    expect(floor.status).toBe(413);
    expect(((await floor.json()) as { message?: string }).message).toBe(M_COPY.captureSwatchError413);
  });
});

describe("Stage 4 R3: commit binds finalKey to target + SKU and never echoes raw server text", () => {
  it("rejects forged or cross-target finalKeys with 422 before touching storage", async () => {
    const forged: Array<Record<string, unknown>> = [
      // gallery key presented as floor stock
      { target: "floor_stock", globalSku: QA_SKU, finalKey: GALLERY_KEY },
      // showroom key presented as a gallery angle
      { target: "gallery_slot", globalSku: QA_SKU, slot: "front", finalKey: SHOWROOM_KEY },
      // another product's gallery key
      { target: "gallery_slot", globalSku: QA_SKU, slot: "front", finalKey: "FIN-OTHER-SKU/gallery/1-0123456789abcdef.jpg" },
      // a hand-picked (non-minted) gallery filename
      { target: "gallery_slot", globalSku: QA_SKU, slot: "front", finalKey: `${QA_SKU}/gallery/hero.jpg` },
      // swatch outside the server-minted prefix
      { target: "swatch", finalKey: `${QA_SKU}/gallery/1-0123456789abcdef.jpg`, swatch: VALID_SWATCH },
      // product-images overwrite attempts
      { target: "floor_stock", globalSku: QA_SKU, finalKey: `woo-web/cc-patio-0123456789ab.webp` },
      { target: "floor_stock", globalSku: QA_SKU, finalKey: `showroom/${QA_SKU}/../FIN-OTHER/1700000000000-abcdef.jpg` },
    ];
    for (const body of forged) {
      const res = await commitPost(postJson(COMMIT_URL, body));
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(pipelineMock.lastInput).toBeNull();
  });

  it("a 502 storage failure from the pipeline is reported in plain English with no storage detail", async () => {
    pipelineMock.override = async () => ({
      ok: false,
      status: 502,
      error: "Could not read the uploaded photo: internal-bucket-detail jwt expired",
    });
    const res = await commitPost(
      postJson(COMMIT_URL, { target: "floor_stock", globalSku: QA_SKU, finalKey: SHOWROOM_KEY }),
    );
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toMatch(/internal-bucket-detail|jwt/);
    expect((JSON.parse(text) as { message?: string }).message).toBe(M_COPY.captureUploadFailed);
  });

  it("an unexpected pipeline exception returns 502 JSON, never an unhandled 500", async () => {
    pipelineMock.override = async () => {
      throw new Error("sharp: internal vips failure at 0xdeadbeef");
    };
    const res = await commitPost(
      postJson(COMMIT_URL, { target: "floor_stock", globalSku: QA_SKU, finalKey: SHOWROOM_KEY }),
    );
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toMatch(/vips|0xdeadbeef/);
    expect((JSON.parse(text) as { message?: string }).message).toBe(M_COPY.captureUploadFailed);
  });

  it("a registrar (DB) failure after commit returns plain-English 502 without the database error text", async () => {
    pipelineMock.override = async (input) => ({
      ok: true,
      masterBucket: PHOTO_MASTER_BUCKET,
      masterPath: input.masterPath,
      masterUrl: `https://sb.phase3.invalid/storage/v1/object/public/product-images/${String(input.masterPath)}`,
      contentType: "image/jpeg",
      byteSize: 2048,
      width: 3000,
      height: 2200,
      sha256: "0".repeat(64),
      webPath: "woo-web/cc-patio-000000000000.webp",
      webUrl: "https://sb.phase3.invalid/storage/v1/object/public/product-images/woo-web/cc-patio-000000000000.webp",
      stagedRemoved: true,
    });
    dbMock.failInsertTables.add("finish_intake");
    const res = await commitPost(postJson(COMMIT_URL, { target: "swatch", finalKey: SWATCH_KEY, swatch: VALID_SWATCH }));
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toMatch(/duplicate key|unique constraint|_uidx/);
    expect((JSON.parse(text) as { message?: string }).message).toBe(M_COPY.captureSaveFailed);
    expect(dbMock.ops.filter((o) => o.kind === "update" || o.kind === "delete")).toEqual([]);
  });

  it("commit route source never echoes error.message to the client", () => {
    const src = read("src/app/api/m/photos/commit/route.ts");
    expect(src).not.toMatch(/error\.message/);
    expect(src).not.toMatch(/error:\s*message\b/);
  });
});

describe("Stage 4 R4: oversized bodies are refused without buffering, after auth", () => {
  it("a declared content-length over 4 KB gets 413 for staff and still 403 for partners", async () => {
    const tiny = { target: "swatch", mime: "image/jpeg", byteSize: 10 };
    const headers = { "content-length": "999999", "content-type": "application/json" };
    for (const [handler, url] of [
      [signPost, SIGN_URL],
      [commitPost, COMMIT_URL],
    ] as const) {
      const req = postJson(url, tiny, headers);
      const textSpy = vi.spyOn(req, "text");
      const res = await handler(req);
      expect(res.status, url).toBe(413);
      expect(textSpy, url).not.toHaveBeenCalled();

      authMock.result = { ok: false, status: 403, reason: "partner_isolated" };
      const partner = await handler(postJson(url, tiny, headers));
      expect(partner.status, url).toBe(403);
      expect(partner.headers.get("location")).toBeNull();
      authMock.result = {
        ok: true,
        staff: { ...(captureOnlyStaff().staff as Record<string, unknown>), email: INTERNAL_EDITOR_EMAIL },
      };
    }
  });

  it("guards Number(content-length) against null/blank (Number(null) === 0 trap)", () => {
    for (const rel of ["src/app/api/m/photos/sign/route.ts", "src/app/api/m/photos/commit/route.ts"]) {
      expect(read(rel), rel).toContain('declared !== null && declared.trim() !== ""');
    }
  });
});

describe("Stage 4 R5: every new visible /m string is plain English and lives in M_COPY", () => {
  it("pipeline size messages and new M_COPY keys pass findBannedUiJargon", () => {
    expect(findBannedUiJargon(photoMasterTooLargeMessage(20 * 1024 * 1024, KIND_POLICY.gallery.maxBytes))).toEqual([]);
    expect(findBannedUiJargon(photoTooSmallMessage(2.07, 6))).toEqual([]);
    for (const key of [
      "captureGalleryTooLarge",
      "captureSaveFailed",
      "captureRequestTooLarge",
      "captureInvalidRequest",
      "captureInvalidSku",
      "captureInvalidSlot",
      "captureSignInAgain",
      "productNoPhotos",
    ] as const) {
      expect(M_COPY[key], key).toBeTruthy();
      expect(findBannedUiJargon(M_COPY[key]), key).toEqual([]);
    }
  });

  it("routes, pages and capture clients hold no inline user copy and never show raw error codes", () => {
    for (const rel of ["src/app/api/m/photos/sign/route.ts", "src/app/api/m/photos/commit/route.ts"]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/message:\s*"/);
    }
    expect(read("src/app/(phone)/m/capture/page.tsx")).not.toContain("Please sign in again");
    expect(read("src/app/(phone)/m/products/[sku]/page.tsx")).not.toContain("No photos yet.");
    for (const rel of ["src/components/m/GuidedCameraCapture.tsx", "src/components/m/SwatchCaptureForm.tsx"]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/(signJson|commitJson)\.error/);
      expect(src, rel).toContain("M_COPY.captureSignInAgain");
    }
  });
});
