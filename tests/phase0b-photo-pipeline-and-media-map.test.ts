/**
 * Phase 0b (R1) — GPS-safe photo pipeline + SHA-256 Woo media reuse (0094).
 * docs/PHONE_FIRST_APP_BUILD_PLAN.md §4 / §7.
 *
 * Real `sharp` on synthetic photos carrying EXIF GPS + XMP GPS + Orientation=6. No network:
 * storage is an in-memory fake, the DB is an in-memory fake, global fetch is stubbed, and every
 * host is `.invalid`.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: new Map<string, { woo_site_host: string; source_sha256: string; wp_attachment_id: number; woo_web_path: string }>(),
  deletes: 0,
  /** Simulate migration 0094 not applied (Postgres 42P01 undefined_table, wrapped like drizzle). */
  tableMissing: false,
}));

function undefinedTable(): Error {
  const pg = Object.assign(new Error('relation "woo_media_attachment_map" does not exist'), { code: "42P01" });
  return Object.assign(new Error("Failed query"), { cause: pg });
}

vi.mock("@/server/db/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => {
          if (h.tableMissing) throw undefinedTable();
          return [...h.rows.values()].map((r) => ({ sha: r.source_sha256, id: r.wp_attachment_id }));
        },
      }),
    }),
    insert: () => ({
      values: (v: { woo_site_host: string; source_sha256: string; wp_attachment_id: number; woo_web_path: string }) => ({
        onConflictDoUpdate: async () => {
          if (h.tableMissing) throw undefinedTable();
          h.rows.set(`${v.woo_site_host}|${v.source_sha256}`, v);
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        if (h.tableMissing) throw undefinedTable();
        h.deletes += 1;
        h.rows.clear();
      },
    }),
  }),
}));
vi.mock("@/server/woocommerce/woo-credentials-store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hydrateWooConnectionFromDb: vi.fn(async () => undefined),
  getCachedWooCredentialsOverride: () => null,
}));

import {
  PHOTO_INTAKE_BUCKET,
  PHOTO_INTAKE_BUCKET_POLICY,
  PHOTO_MAX_PIXELS,
  PhotoRejectedError,
  WOO_WEB_MAX_EDGE,
  catalogDerivativePipeline,
  clearWooWebSourceCache,
  commitStagedPhoto,
  lookupWooMediaAttachments,
  photoCommitMode,
  processPhotoBytes,
  rememberWooMediaAttachment,
  resetWooMediaMapAvailability,
  resolveWooWebSource,
  selectExpiredIntakeObjects,
  stagingKeyFor,
  sweepAbandonedPhotoIntake,
  wooMediaMapAvailable,
  type PhotoStorage,
  type PhotoStorageEntry,
} from "@/server/assets/photo-pipeline";
import {
  applyWooMediaReuse,
  isWooInvalidImageIdError,
  writeWooProductWithMedia,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  exceedsServerPhotoLimits,
  fitWithinPixelBudget,
} from "@/lib/upload-intake/workstation-asset-optimizer";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const SB = "https://sb.phase0b.invalid";
const WOO_HOST = "woo.phase0b.invalid";
const EXIF_SIGNATURE = Buffer.from("Exif\0\0", "latin1");
const GPS_XMP = "GPSLatitude";

/** Synthetic phone photo: stored landscape W×H, EXIF Orientation=6 (displays portrait), EXIF + XMP GPS. */
async function gpsPhoto(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 196, g: 120, b: 64 } } })
    .jpeg({ quality: 80 })
    .withMetadata({ orientation: 6 })
    .withExif({
      IFD0: { Make: "Phase0bPhone", Model: "GPS Test" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "34/1 3/1 2/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "118/1 14/1 37/1",
      },
    })
    .withXmp(
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:${GPS_XMP}="34,3.03N" exif:GPSLongitude="118,14.62W"/></rdf:RDF></x:xmpmeta>`,
    )
    .toBuffer();
}

/** A real 16×16 JPEG whose SOF0 header claims 8000×7000 (56 MP): a header-only decompression bomb. */
async function headerBomb(): Promise<Buffer> {
  const buf = Buffer.from(await sharp({ create: { width: 16, height: 16, channels: 3, background: "#888" } }).jpeg().toBuffer());
  for (let i = 0; i < buf.length - 9; i += 1) {
    if (buf[i] === 0xff && buf[i + 1] === 0xc0) {
      buf.writeUInt16BE(7000, i + 5); // height
      buf.writeUInt16BE(8000, i + 7); // width
      return buf;
    }
  }
  throw new Error("no SOF0 marker");
}

function memoryStorage(seed: Record<string, Uint8Array> = {}) {
  const objects = new Map<string, { bytes: Uint8Array; createdAt: string; contentType?: string }>(
    Object.entries(seed).map(([k, bytes]) => [k, { bytes, createdAt: new Date().toISOString() }]),
  );
  const ops: string[] = [];
  const storage: PhotoStorage = {
    async download(bucket, p) {
      ops.push(`download ${bucket}/${p}`);
      return objects.get(`${bucket}/${p}`)?.bytes ?? null;
    },
    async upload(bucket, p, bytes, contentType) {
      ops.push(`upload ${bucket}/${p}`);
      objects.set(`${bucket}/${p}`, { bytes, contentType, createdAt: new Date().toISOString() });
    },
    async remove(bucket, paths) {
      for (const p of paths) {
        ops.push(`remove ${bucket}/${p}`);
        objects.delete(`${bucket}/${p}`);
      }
    },
    async exists(bucket, p) {
      return objects.has(`${bucket}/${p}`);
    },
    async list(bucket, prefix) {
      const dir = `${bucket}/${prefix.replace(/\/+$/, "")}/`;
      const out = new Map<string, PhotoStorageEntry>();
      for (const [key, o] of objects) {
        if (!key.startsWith(dir)) continue;
        const rest = key.slice(dir.length);
        const slash = rest.indexOf("/");
        const rel = `${prefix.replace(/\/+$/, "")}/${slash >= 0 ? rest.slice(0, slash) : rest}`;
        out.set(rel, slash >= 0 ? { path: rel, createdAt: null, isFolder: true } : { path: rel, createdAt: o.createdAt, isFolder: false });
      }
      return [...out.values()];
    },
    publicUrl(bucket, p) {
      return `${SB}/storage/v1/object/public/${bucket}/${p}`;
    },
  };
  return { storage, objects, ops };
}

const ENV_KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_URL",
  "CATALOG_PUBLISH_MODE",
  "WOO_CATALOG_PUBLISH_MODE",
  "QA_EGRESS_BLOCK",
  "WOOCOMMERCE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
  "CATALOG_DERIVATIVE_PIPELINE",
  "PHOTO_COMMIT_MODE",
] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.NEXT_PUBLIC_SUPABASE_URL = SB;
  process.env.WOOCOMMERCE_URL = `https://${WOO_HOST}`;
  process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_phase0b_test";
  process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_phase0b_test";
  delete process.env.CATALOG_DERIVATIVE_PIPELINE;
  delete process.env.PHOTO_COMMIT_MODE;
  h.rows.clear();
  h.deletes = 0;
  h.tableMissing = false;
  resetWooMediaMapAvailability();
  clearWooWebSourceCache();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let iphone: Buffer; // 4032×3024 stored, Orientation=6 → displays 3024×4032 (12.2 MP)

beforeAll(async () => {
  iphone = await gpsPhoto(4032, 3024);
}, 60_000);

describe("sharp strip pipeline (real sharp, synthetic EXIF GPS + Orientation=6)", () => {
  it("the synthetic source really carries GPS + orientation (control)", async () => {
    const meta = await sharp(iphone).metadata();
    expect(meta.orientation).toBe(6);
    expect(meta.exif?.length ?? 0).toBeGreaterThan(0);
    expect(iphone.includes(EXIF_SIGNATURE)).toBe(true);
    expect(iphone.includes(Buffer.from(GPS_XMP))).toBe(true);
  });

  it("master: 0 GPS / EXIF / XMP / IPTC left, upright, FULL native resolution (no 7.68 MP cap)", async () => {
    const out = await processPhotoBytes(iphone);
    const meta = await sharp(out.master).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(out.master.includes(EXIF_SIGNATURE)).toBe(false);
    expect(out.master.includes(Buffer.from(GPS_XMP))).toBe(false);
    // Orientation 6 baked into pixels: portrait, every source pixel kept.
    expect([out.width, out.height]).toEqual([3024, 4032]);
    expect([meta.width, meta.height]).toEqual([3024, 4032]);
    expect(out.width * out.height).toBeGreaterThan(7_680_000);
    expect(out.masterContentType).toBe("image/jpeg");
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 60_000);

  // Phase 0c renamed the public derivative (unlinked intake → cc-patio-{sha12}); sha256 stays the key.
  it("derivative: deterministic woo-web/cc-patio-{sha12}.webp, long edge <= 2048, no metadata", async () => {
    const out = await processPhotoBytes(iphone);
    expect(out.webPath).toBe(`woo-web/cc-patio-${out.sha256.slice(0, 12)}.webp`);
    expect(Math.max(out.webWidth, out.webHeight)).toBe(WOO_WEB_MAX_EDGE);
    expect([out.webWidth, out.webHeight]).toEqual([1536, 2048]);
    const meta = await sharp(out.web).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    const again = await processPhotoBytes(iphone);
    expect(again.sha256).toBe(out.sha256);
    expect(again.web.equals(out.web)).toBe(true);
  }, 60_000);

  it("small photos are never enlarged for the web copy", async () => {
    const out = await processPhotoBytes(await gpsPhoto(640, 480));
    expect([out.width, out.height]).toEqual([480, 640]);
    expect([out.webWidth, out.webHeight]).toEqual([480, 640]);
  });

  it("refuses > 52 MP from the header alone, in plain English (decompression-bomb guard)", async () => {
    const bomb = await headerBomb();
    expect(PHOTO_MAX_PIXELS).toBe(52_000_000);
    const err = await processPhotoBytes(bomb).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PhotoRejectedError);
    expect((err as PhotoRejectedError).status).toBe(422);
    expect((err as Error).message).toMatch(/56\.0 megapixels, which is over the 52 megapixel limit/);
  });

  it("refuses unreadable bytes with a save-as-JPG hint", async () => {
    const err = await processPhotoBytes(Buffer.from("not an image at all")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PhotoRejectedError);
    expect((err as PhotoRejectedError).status).toBe(415);
    expect((err as Error).message).toMatch(/JPG/);
  });
});

describe("staged commit: photo-intake → product-images (showroom GPS-safe path)", () => {
  const FINAL = "showroom/PV205117/1766440000000-abc123def456.jpg";

  it("promotes a GPS-free full-res master + web derivative and deletes the staged object", async () => {
    const mem = memoryStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(FINAL)}`]: iphone });
    const res = await commitStagedPhoto({ masterPath: FINAL, storage: mem.storage });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(stagingKeyFor(FINAL)).toBe(`staging/${FINAL}`);
    expect(res.masterUrl).toBe(`${SB}/storage/v1/object/public/product-images/${FINAL}`);
    expect(res.webUrl).toBe(`${SB}/storage/v1/object/public/product-images/woo-web/cc-patio-${res.sha256.slice(0, 12)}.webp`);
    expect(res.stagedRemoved).toBe(true);
    const master = mem.objects.get(`product-images/${FINAL}`)!.bytes;
    expect(Buffer.from(master).includes(EXIF_SIGNATURE)).toBe(false);
    expect(Buffer.from(master).includes(Buffer.from(GPS_XMP))).toBe(false);
    expect([res.width, res.height]).toEqual([3024, 4032]);
    expect(mem.objects.has(`product-images/woo-web/cc-patio-${res.sha256.slice(0, 12)}.webp`)).toBe(true);
    expect([...mem.objects.keys()].some((k) => k.startsWith(`${PHOTO_INTAKE_BUCKET}/`))).toBe(false);
    // Raw camera bytes never reach the public bucket: the only product-images writes are stripped.
    expect(mem.ops.filter((o) => o.startsWith("upload "))).toEqual([
      `upload product-images/${FINAL}`,
      `upload product-images/woo-web/cc-patio-${res.sha256.slice(0, 12)}.webp`,
    ]);
  }, 60_000);

  it("a > 52 MP photo is refused: nothing reaches product-images, the staged object is dropped", async () => {
    const mem = memoryStorage({ [`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(FINAL)}`]: await headerBomb() });
    const res = await commitStagedPhoto({ masterPath: FINAL, storage: mem.storage });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect([...mem.objects.keys()]).toEqual([]);
  });

  it("missing staged object → 404 re-upload message; bad keys are refused", async () => {
    const mem = memoryStorage();
    expect(await commitStagedPhoto({ masterPath: FINAL, storage: mem.storage })).toMatchObject({ ok: false, status: 404 });
    expect(
      await commitStagedPhoto({ masterPath: FINAL, stagingKey: "showroom/x.jpg", storage: mem.storage }),
    ).toMatchObject({ ok: false, status: 422 });
    expect(
      await commitStagedPhoto({ masterPath: "showroom/PV1/x.gif", storage: mem.storage }),
    ).toMatchObject({ ok: false, status: 415 });
  });

  it("showroom actions stage to private photo-intake and commit through the strip (inline default)", () => {
    const src = read("src/app/showroom/actions.ts");
    expect(src).toMatch(/createAssetSignedUpload\(\{ bucket: PHOTO_INTAKE_BUCKET, path: stagingKeyFor\(path\) \}\)/);
    expect(src).toMatch(/commitStagedPhoto\(\{ masterPath: path \}\)/);
    expect(src).toMatch(/photoCommitMode\(\) === "direct"/);
  });

  it("flags fail safe: inline strip + hub pipeline unless explicitly rolled back", () => {
    expect(photoCommitMode({})).toBe("inline");
    expect(photoCommitMode({ PHOTO_COMMIT_MODE: "async" })).toBe("inline");
    expect(photoCommitMode({ PHOTO_COMMIT_MODE: " Direct " })).toBe("direct");
    expect(catalogDerivativePipeline({})).toBe("hub");
    expect(catalogDerivativePipeline({ CATALOG_DERIVATIVE_PIPELINE: "garbage" })).toBe("hub");
    expect(catalogDerivativePipeline({ CATALOG_DERIVATIVE_PIPELINE: "LEGACY" })).toBe("legacy");
  });
});

describe("photo-intake bucket + 24 h abandoned-staging cleanup", () => {
  it("bucket SQL is private, 50 MiB, six image MIMEs, and grants no client policy", () => {
    const sql = read("supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql").replace(/--.*$/gm, "");
    expect(sql).toMatch(/'photo-intake',\s*'photo-intake',\s*false,\s*52428800/);
    for (const mime of PHOTO_INTAKE_BUCKET_POLICY.allowedMimeTypes) expect(sql).toContain(`'${mime}'`);
    expect(sql).not.toMatch(/create\s+policy|grant\s/i);
    expect(PHOTO_INTAKE_BUCKET_POLICY).toMatchObject({ public: false, fileSizeLimit: 52_428_800 });
    const ensure = read("scripts/ops/ensure-asset-studio-buckets.ts");
    expect(ensure).toContain("PHOTO_INTAKE_BUCKET_POLICY");
    expect(ensure).toMatch(/photo-intake must have no client policies/);
  });

  it("selects only staging objects older than 24 h", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const picked = selectExpiredIntakeObjects(
      [
        { path: "staging/showroom/A/old.jpg", createdAt: "2026-12-22T11:59:00Z", isFolder: false },
        { path: "staging/showroom/A/new.jpg", createdAt: "2026-12-23T11:00:00Z", isFolder: false },
        { path: "staging/showroom/A", createdAt: null, isFolder: true },
        { path: "other/old.jpg", createdAt: "2026-01-01T00:00:00Z", isFolder: false },
        { path: "staging/no-date.jpg", createdAt: null, isFolder: false },
      ],
      now,
    );
    expect(picked).toEqual(["staging/showroom/A/old.jpg"]);
  });

  it("sweeper walks photo-intake/staging only and deletes expired objects", async () => {
    const mem = memoryStorage({
      [`${PHOTO_INTAKE_BUCKET}/staging/showroom/PV1/a.jpg`]: new Uint8Array([1]),
      [`${PHOTO_INTAKE_BUCKET}/staging/showroom/PV2/b.jpg`]: new Uint8Array([2]),
      [`product-images/showroom/PV1/a.jpg`]: new Uint8Array([3]),
    });
    const res = await sweepAbandonedPhotoIntake({
      storage: mem.storage,
      nowMs: Date.now() + 25 * 60 * 60 * 1000,
    });
    expect(res.scanned).toBe(2);
    expect(res.removed.sort()).toEqual(["staging/showroom/PV1/a.jpg", "staging/showroom/PV2/b.jpg"]);
    expect([...mem.objects.keys()]).toEqual(["product-images/showroom/PV1/a.jpg"]);
    const fresh = await sweepAbandonedPhotoIntake({ storage: memoryStorage({ [`${PHOTO_INTAKE_BUCKET}/staging/x.jpg`]: new Uint8Array([1]) }).storage });
    expect(fresh.removed).toEqual([]);
  });
});

describe("0094 woo_media_attachment_map migration", () => {
  it("is additive, RLS-on, revoked from PUBLIC/anon/authenticated, unique on (host, sha256), journaled last", () => {
    const sql = read("src/server/db/migrations/0094_woo_media_attachment_map.sql").replace(/--.*$/gm, "");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "woo_media_attachment_map"/);
    expect(sql).toMatch(/PRIMARY KEY \("woo_site_host", "source_sha256"\)/);
    expect(sql).toMatch(/"wp_attachment_id" integer NOT NULL/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.woo_media_attachment_map FROM PUBLIC, anon, authenticated/);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bALTER TABLE "(?!woo_media_attachment_map)/i);
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; tag: string; when: number }>;
    };
    // Journaled right after 0093 (later migrations, e.g. 0095, may follow).
    const at = journal.entries.findIndex((e) => e.tag === "0094_woo_media_attachment_map");
    expect(at).toBeGreaterThan(0);
    const last = journal.entries[at]!;
    const prev = journal.entries[at - 1]!;
    expect(prev.tag).toBe("0093_showroom_stock_photos");
    expect(last.idx).toBe(prev.idx + 1);
    expect(last.when).toBeGreaterThan(prev.when);
    expect(read("src/server/db/schema.ts")).toMatch(/export const woo_media_attachment_map = pgTable\(\s*"woo_media_attachment_map"/);
  });
});

describe("SHA-256 Woo media reuse (woo-catalog-sync)", () => {
  type Sent = { method: string; url: string; body: { images?: Array<{ id?: number; src?: string }> } | null };
  function stubWoo(route: (n: number, sent: Sent) => Response) {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const s: Sent = {
          method: String(init?.method ?? "GET").toUpperCase(),
          url,
          body: init?.body ? (JSON.parse(String(init.body)) as Sent["body"]) : null,
        };
        sent.push(s);
        return route(sent.length, s);
      }),
    );
    return sent;
  }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const SHA_A = "a".repeat(64);
  const SHA_B = "b".repeat(64);
  const webUrl = (sha: string) => `${SB}/storage/v1/object/public/product-images/woo-web/${sha}.webp`;
  function setLive() {
    process.env.CATALOG_PUBLISH_MODE = "live";
    process.env.WOO_CATALOG_PUBLISH_MODE = "live";
    delete process.env.QA_EGRESS_BLOCK;
  }

  it("known (host, sha) → { id }; unknown → { src: woo-web derivative }; non-Hub and { id } untouched", async () => {
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: `woo-web/${SHA_A}.webp` });
    const product: Record<string, unknown> = {
      images: [{ src: webUrl(SHA_A) }, { src: `${webUrl(SHA_B)}?v=1766440000000` }, { src: "https://cdn.other.invalid/x.jpg" }, { id: 9 }],
    };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    expect(product.images).toEqual([{ id: 501 }, { src: webUrl(SHA_B) }, { src: "https://cdn.other.invalid/x.jpg" }, { id: 9 }]);
    expect(plan.map((p) => [p.index, p.reused])).toEqual([[0, true], [1, false]]);
  });

  it("CATALOG_DERIVATIVE_PIPELINE=legacy leaves the Hub { src } exactly as before", async () => {
    process.env.CATALOG_DERIVATIVE_PIPELINE = "legacy";
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: "x" });
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_A) }] };
    expect(await applyWooMediaReuse(product, WOO_HOST)).toEqual([]);
    expect(product.images).toEqual([{ src: webUrl(SHA_A) }]);
  });

  it("replaced photo: sideloads { src } and caches the returned attachment id for that (host, sha)", async () => {
    setLive();
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_B) }] };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    const sent = stubWoo(() => json({ id: 42, images: [{ id: 888 }] }));
    await writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body!.images).toEqual([{ src: webUrl(SHA_B) }]);
    expect(h.rows.get(`${WOO_HOST}|${SHA_B}`)).toMatchObject({ wp_attachment_id: 888, woo_web_path: `woo-web/${SHA_B}.webp` });
  });

  it("self-heals ONCE on woocommerce_product_invalid_image_id: forget → { src } retry → re-cache", async () => {
    setLive();
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: "x" });
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_A) }] };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    expect(product.images).toEqual([{ id: 501 }]);
    const sent = stubWoo((n) =>
      n === 1
        ? json({ code: "woocommerce_product_invalid_image_id", message: "#501 is an invalid image ID.", data: { status: 400 } }, 400)
        : json({ id: 42, images: [{ id: 902 }] }),
    );
    await writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST);
    expect(sent.map((s) => s.body!.images)).toEqual([[{ id: 501 }], [{ src: webUrl(SHA_A) }]]);
    expect(h.deletes).toBe(1);
    expect(h.rows.get(`${WOO_HOST}|${SHA_A}`)?.wp_attachment_id).toBe(902);
  });

  it("does not loop: a second invalid-image error (or any other error) is thrown, not retried again", async () => {
    setLive();
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: "x" });
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_A) }] };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    const sent = stubWoo(() => json({ code: "woocommerce_product_invalid_image_id", message: "bad" }, 400));
    await expect(writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST)).rejects.toThrow(/bad/);
    expect(sent).toHaveLength(2);
    const other = stubWoo(() => json({ code: "rest_invalid_param", message: "nope" }, 400));
    await expect(writeWooProductWithMedia("/products/42", "PUT", { images: [{ id: 7 }] }, [], WOO_HOST)).rejects.toThrow(/nope/);
    expect(other).toHaveLength(1);
    expect(isWooInvalidImageIdError(Object.assign(new Error("x"), { code: "woocommerce_product_invalid_image_id" }))).toBe(true);
  });

  it("Practice mode still blocks: zero Woo requests even with media reuse", async () => {
    process.env.CATALOG_PUBLISH_MODE = "log";
    process.env.WOO_CATALOG_PUBLISH_MODE = "log";
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_B) }] };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    const sent = stubWoo(() => json({ id: 1 }));
    await expect(writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST)).rejects.toThrow(/Practice/i);
    expect(sent).toHaveLength(0);
    expect(h.rows.size).toBe(0);
  });

  it("pre-0094 fallback: no table → empty lookups, no-op writes, push still sideloads { src }", async () => {
    setLive();
    h.tableMissing = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await lookupWooMediaAttachments(WOO_HOST, [SHA_A])).size).toBe(0);
    expect(wooMediaMapAvailable()).toBe(false);
    expect(await rememberWooMediaAttachment({ host: WOO_HOST, sha256: SHA_A, wpAttachmentId: 5, wooWebPath: "x" })).toBe(false);
    const product: Record<string, unknown> = { images: [{ src: webUrl(SHA_A) }] };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    expect(product.images).toEqual([{ src: webUrl(SHA_A) }]);
    const sent = stubWoo(() => json({ id: 42, images: [{ id: 77 }] }));
    await writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST);
    expect(sent).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("pre-0b Hub image: hashes the stored bytes and builds the missing derivative once", async () => {
    const master = (await processPhotoBytes(await gpsPhoto(800, 600))).master;
    const mem = memoryStorage({ "product-images/catalog/PV1/hero.jpg": master });
    const url = `${SB}/storage/v1/object/public/product-images/catalog/PV1/hero.jpg?v=1`;
    const r = await resolveWooWebSource(url, mem.storage);
    expect(r?.webPath).toMatch(/^woo-web\/cc-patio-[0-9a-f]{12}\.webp$/);
    expect(r?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(mem.objects.has(`product-images/${r!.webPath}`)).toBe(true);
    expect(await resolveWooWebSource("https://cdn.other.invalid/x.jpg", mem.storage)).toBeNull();
    const uploads = mem.ops.filter((o) => o.startsWith("upload ")).length;
    await resolveWooWebSource(url, mem.storage);
    expect(mem.ops.filter((o) => o.startsWith("upload ")).length).toBe(uploads);
  });
});

describe("workstation optimizer keeps full-resolution masters", () => {
  it("12–50 MP photos are not downsized; only > 52 MP / > 50 MB counts as oversized", () => {
    expect(fitWithinPixelBudget(4032, 3024)).toEqual({ width: 4032, height: 3024 });
    expect(fitWithinPixelBudget(8160, 6120)).toEqual({ width: 8160, height: 6120 }); // 49.9 MP
    const fit = fitWithinPixelBudget(8000, 7000);
    expect(fit.width * fit.height).toBeLessThanOrEqual(52_000_000);
    expect(exceedsServerPhotoLimits(4032, 3024, 12 * 1024 * 1024 + 1)).toBe(false);
    expect(exceedsServerPhotoLimits(8000, 7000, 1)).toBe(true);
    expect(exceedsServerPhotoLimits(100, 100, 52_428_801)).toBe(true);
    const modal = read("src/components/upload/GuidedAssetUploadModal.tsx");
    expect(modal).not.toMatch(/maxDimension:\s*3200/);
  });
});
