/**
 * Packet F3: 50 MiB caps, product-specs bucket, Collada/OBJ on cad-models, Phase 2 video ban,
 * public-URL minting only for public buckets, ecommerce_listings SSOT persistence, migration SQL,
 * and bounded-memory client SHA-256 for mobile WebViews.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  IMAGE_MAX_BYTES,
  MODEL_MAX_BYTES,
  PDF_MAX_BYTES,
  PUBLIC_STORAGE_BUCKETS,
  STORAGE_BUCKET_POLICY,
  isPublicStorageBucket,
  planPresignedUpload,
} from "@/server/assets/presign-policy";
import {
  INTAKE_GALLERY_MAX,
  INTAKE_IMAGE_MAX,
  INTAKE_MODEL_MAX,
  INTAKE_PDF_MAX,
  createIncrementalSha256,
  mergeIntakeListingPatch,
  planIntakeUpload,
  resolveIntakeCommitTarget,
  sha256HexOfBlob,
} from "@/server/ecommerce/intake-upload-policy";
import { ASSET_STUDIO_BUCKETS_SQL_PATHS } from "@/server/assets/ensure-buckets";

const ROOT = process.cwd();
const MIB50 = 52_428_800;
const MIB100 = 104_857_600;
const MIGRATION = "supabase/migrations/20261222160000_phase2_50mb_specs_collada.sql";

const h = vi.hoisted(() => {
  const state = {
    selectQueue: [] as unknown[][],
    updates: [] as Array<Record<string, unknown>>,
    audits: [] as Array<Record<string, unknown>>,
    storageInfo: { size: 1234, contentType: "image/png" } as { size: number; contentType: string } | null,
  };
  const db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => state.selectQueue.shift() ?? [] }) }),
    }),
    update: () => ({
      set: (s: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push(s);
        },
      }),
    }),
  };
  return { state, db };
});

vi.mock("@/server/db/client", () => ({ getDb: () => h.db }));
vi.mock("@/server/assets/asset-studio-auth", () => ({
  authenticateAssetStudioRequest: async () => ({ ok: true, actor: "qa-embed" }),
}));
// Valid 1x1 transparent PNG (no EXIF/XMP/IPTC metadata).
const CLEAN_1X1_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  ),
);

vi.mock("@/lib/supabase-storage", () => ({
  getStorageObjectInfo: async () => h.state.storageInfo,
  getPublicObjectUrl: (bucket: string, path: string) => `https://cdn.test/storage/v1/object/public/${bucket}/${path}`,
  getVaultStorage: () => ({
    download: async () => ({ bytes: CLEAN_1X1_PNG, contentType: "image/png" }),
    remove: async () => undefined,
  }),
  getSupabaseAdmin: () => ({
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
      }),
    },
  }),
}));
vi.mock("@/server/ecommerce/portal-audit-log", () => ({
  writePortalAuditEntry: async (entry: Record<string, unknown>) => {
    h.state.audits.push(entry);
    return { id: "audit-1" };
  },
  resolvePortalActorLabel: () => "QA",
}));

beforeEach(() => {
  h.state.selectQueue = [];
  h.state.updates = [];
  h.state.audits = [];
  h.state.storageInfo = { size: 1234, contentType: "image/png" };
});

describe("F3 caps: 50 MiB images/PDFs, 100 MiB 3D", () => {
  it("constants are exactly 52_428_800 / 104_857_600 and intake reuses them", () => {
    expect(IMAGE_MAX_BYTES).toBe(MIB50);
    expect(PDF_MAX_BYTES).toBe(MIB50);
    expect(MODEL_MAX_BYTES).toBe(MIB100);
    expect(INTAKE_IMAGE_MAX).toBe(MIB50);
    expect(INTAKE_PDF_MAX).toBe(MIB50);
    expect(INTAKE_MODEL_MAX).toBe(MIB100);
  });

  it("Asset Studio image slots accept 50 MiB and reject one byte more (old 25 MiB cap retired)", () => {
    const base = { kind: "finish_swatch", sku: "FAB-CAN-BLA", slot: "texture_2k", filename: "t.png" };
    expect(planPresignedUpload({ ...base, byteSize: 30 * 1024 * 1024 }).ok).toBe(true);
    expect(planPresignedUpload({ ...base, byteSize: MIB50 }).ok).toBe(true);
    const over = planPresignedUpload({ ...base, byteSize: MIB50 + 1 });
    expect(over.ok).toBe(false);
  });

  it("intake photos and spec PDFs cap at 50 MiB; 3D at 100 MiB", () => {
    expect(planIntakeUpload({ kind: "product_render", filename: "a.webp", byteSize: MIB50 }).ok).toBe(true);
    expect(planIntakeUpload({ kind: "product_render", filename: "a.webp", byteSize: MIB50 + 1 }).ok).toBe(false);
    expect(planIntakeUpload({ kind: "product_pdf", filename: "spec.pdf", byteSize: MIB50 }).ok).toBe(true);
    expect(planIntakeUpload({ kind: "product_pdf", filename: "spec.pdf", byteSize: MIB50 + 1 }).ok).toBe(false);
    expect(planIntakeUpload({ kind: "product_3d", filename: "m.glb", byteSize: MIB100 }).ok).toBe(true);
    expect(planIntakeUpload({ kind: "product_3d", filename: "m.glb", byteSize: MIB100 + 1 }).ok).toBe(false);
  });
});

describe("F3 cad-models: 100 MiB + .dae / .obj / .mtl", () => {
  const plan3d = (slot: string, filename: string, contentType: string, byteSize = 1_000_000) =>
    planPresignedUpload(
      { kind: "product_3d", woo_sku: "FIN-BRV-SOF", slot, filename, contentType, byteSize },
      { rand: "aabbcc112233" },
    );

  it("accepts Collada, OBJ and MTL into cad-models with bucket-allowed content types", () => {
    const dae = plan3d("dae", "sofa.dae", "model/vnd.collada+xml");
    const daeXml = plan3d("dae", "sofa.dae", "application/xml");
    const obj = plan3d("source", "sofa.obj", "text/plain");
    const mtl = plan3d("source", "sofa.mtl", "model/mtl");
    for (const p of [dae, daeXml, obj, mtl]) {
      expect(p.ok).toBe(true);
      if (p.ok) {
        expect(p.bucket).toBe("cad-models");
        expect(STORAGE_BUCKET_POLICY["cad-models"].allowedMimeTypes).toContain(p.contentType);
      }
    }
    if (dae.ok) expect(dae.contentType).toBe("model/vnd.collada+xml");
    if (obj.ok) expect(obj.contentType).toBe("model/obj");
    if (mtl.ok) expect(mtl.contentType).toBe("text/plain");
  });

  it("allows 100 MiB meshes and rejects one byte more", () => {
    expect(plan3d("dae", "sofa.dae", "model/vnd.collada+xml", MIB100).ok).toBe(true);
    expect(plan3d("dae", "sofa.dae", "model/vnd.collada+xml", MIB100 + 1).ok).toBe(false);
  });

  it("every content type the presign policy can sign is allowed by its bucket", () => {
    const cases: Array<[string, string, string]> = [
      ["glb", "m.glb", ""], ["glb", "m.gltf", ""], ["usdz", "m.usdz", ""], ["dae", "m.dae", ""],
      ["source", "m.obj", ""], ["source", "m.mtl", ""], ["source", "t.jpg", ""], ["poster", "p.webp", ""],
    ];
    for (const [slot, filename] of cases) {
      const p = plan3d(slot, filename, "");
      expect(p.ok, `${slot}/${filename}`).toBe(true);
      if (p.ok) {
        expect(STORAGE_BUCKET_POLICY["cad-models"].allowedMimeTypes, `${slot}/${filename}`).toContain(
          p.contentType,
        );
      }
    }
    for (const slot of ["thumb", "texture_2k", "normal_map", "roughness_map"]) {
      const p = planPresignedUpload({ kind: "finish_swatch", sku: "fab-a", slot, filename: "x.jpg", byteSize: 10 });
      expect(p.ok).toBe(true);
      if (p.ok) expect(STORAGE_BUCKET_POLICY["product-images"].allowedMimeTypes).toContain(p.contentType);
    }
  });
});

describe("F3 Phase 2 video rejection", () => {
  it("product_video kind and .mp4/.webm/.mov files are rejected at sign time", () => {
    for (const [kind, filename] of [
      ["product_video", "walk.mp4"],
      ["product_video", "walk.webm"],
      ["product_render", "walk.mp4"],
      ["product_render", "walk.mov"],
    ] as const) {
      const p = planIntakeUpload({ kind, filename, byteSize: 1000 });
      expect(p.ok).toBe(false);
      if (!p.ok) expect(p.reason).toMatch(/video/i);
    }
  });

  it("no bucket allows video/* and the studio no longer accepts or labels MP4", () => {
    for (const b of Object.values(STORAGE_BUCKET_POLICY)) {
      expect(b.allowedMimeTypes.some((m) => m.startsWith("video/"))).toBe(false);
    }
    const studio = readFileSync(
      join(ROOT, "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx"),
      "utf8",
    );
    const accept = /INTAKE_MEDIA_ACCEPT =\s*"([^"]+)"/.exec(studio)?.[1] ?? "";
    expect(accept).not.toMatch(/mp4|webm|video/);
    expect(studio).not.toMatch(/<video\b/);
    expect(studio).not.toMatch(/Swatches \/ MP4/);
    expect(studio).toContain("INTAKE_CAPS_COPY");
  });

  it("commit refuses legacy intake/video paths", () => {
    const t = resolveIntakeCommitTarget({
      bucket: "product-images",
      path: "intake/video/FIN-A/1766400000000-abc123.mp4",
    });
    expect(t.ok).toBe(false);
  });
});

describe("F3 product-specs routing and public-URL minting", () => {
  it("intake spec PDFs route to the public product-specs bucket", () => {
    const p = planIntakeUpload({ kind: "product_pdf", filename: "Tear Sheet.pdf", woo_sku: "fin-brv-sof", byteSize: 1000 });
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.bucket).toBe("product-specs");
      expect(p.path).toMatch(/^intake\/specs\/FIN-BRV-SOF\/\d+-[a-z0-9]+\.pdf$/);
      expect(p.contentType).toBe("application/pdf");
    }
  });

  it("only product-images / product-specs / cad-models are public; product-documents never is", () => {
    expect([...PUBLIC_STORAGE_BUCKETS].sort()).toEqual(["cad-models", "product-images", "product-specs"]);
    expect(isPublicStorageBucket("product-documents")).toBe(false);
    expect(STORAGE_BUCKET_POLICY["product-documents"].public).toBe(false);
  });

  it("commit target binds path folder to bucket and decides publicRead / listing field", () => {
    const specs = resolveIntakeCommitTarget({
      bucket: "product-specs",
      path: "intake/specs/FIN-A/1766400000000-abc123.pdf",
    });
    expect(specs).toMatchObject({ ok: true, publicRead: true, listingField: "storefront_install_pdf_url", subject: "FIN-A" });
    const render = resolveIntakeCommitTarget({
      bucket: "product-images",
      path: "intake/renders/FIN-A/1766400000000-abc123.webp",
    });
    expect(render).toMatchObject({ ok: true, publicRead: true, listingField: "gallery_image_urls" });
    const mesh = resolveIntakeCommitTarget({ bucket: "cad-models", path: "intake/3d/FIN-A/1766400000000-abc123.glb" });
    expect(mesh).toMatchObject({ ok: true, publicRead: true, listingField: null });
    const legacyPdf = resolveIntakeCommitTarget({
      bucket: "product-documents",
      path: "intake/pdf/FIN-A/1766400000000-abc123.pdf",
    });
    expect(legacyPdf).toMatchObject({ ok: true, publicRead: false, listingField: null });
    // Bucket swaps and arbitrary keys are refused.
    expect(resolveIntakeCommitTarget({ bucket: "product-documents", path: "intake/specs/FIN-A/1766400000000-abc123.pdf" }).ok).toBe(false);
    expect(resolveIntakeCommitTarget({ bucket: "product-specs", path: "intake/pdf/FIN-A/1766400000000-abc123.pdf" }).ok).toBe(false);
    expect(resolveIntakeCommitTarget({ bucket: "product-images", path: "intake/renders/../x.png" }).ok).toBe(false);
    expect(resolveIntakeCommitTarget({ bucket: "product-images", path: "products/fin-a/glb-aa.png" }).ok).toBe(false);
  });
});

describe("F3 listing SSOT merge", () => {
  const url = "https://cdn.test/storage/v1/object/public/product-images/intake/renders/FIN-A/1-a.webp";

  it("appends renders to the gallery, dedupes and never trims", () => {
    const first = mergeIntakeListingPatch({ field: "gallery_image_urls", url, currentGallery: ["https://x/1.jpg"] });
    expect(first).toEqual({ changed: true, field: "gallery_image_urls", value: ["https://x/1.jpg", url] });
    const dup = mergeIntakeListingPatch({ field: "gallery_image_urls", url: `${url}?v=abcd1234`, currentGallery: [url] });
    expect(dup.changed).toBe(false);
    const full = mergeIntakeListingPatch({
      field: "gallery_image_urls",
      url,
      currentGallery: Array.from({ length: INTAKE_GALLERY_MAX }, (_, i) => `https://x/${i}.jpg`),
    });
    expect(full.changed).toBe(false);
  });

  it("spec PDF is fill-only and operator locks are honored", () => {
    const pdf = "https://cdn.test/storage/v1/object/public/product-specs/intake/specs/FIN-A/1-a.pdf";
    expect(mergeIntakeListingPatch({ field: "storefront_install_pdf_url", url: pdf, currentInstallPdfUrl: null }))
      .toEqual({ changed: true, field: "storefront_install_pdf_url", value: pdf });
    expect(
      mergeIntakeListingPatch({ field: "storefront_install_pdf_url", url: pdf, currentInstallPdfUrl: "https://old/spec.pdf" })
        .changed,
    ).toBe(false);
    expect(
      mergeIntakeListingPatch({ field: "gallery_image_urls", url, currentGallery: [], operatorLockedFields: ["gallery_image_urls"] })
        .changed,
    ).toBe(false);
    expect(mergeIntakeListingPatch({ field: "gallery_image_urls", url: "http://insecure/x.jpg" }).changed).toBe(false);
  });
});

describe("F3 intake-upload-commit route", () => {
  async function commit(body: Record<string, unknown>) {
    const { POST } = await import("@/app/api/ecommerce/intake-upload-commit/route");
    const res = await POST(
      new Request("http://127.0.0.1/api/ecommerce/intake-upload-commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it("persists an attached render onto the listing gallery with an undoable audit entry", async () => {
    h.state.selectQueue = [
      [{ id: "L1", woo_sku: "FIN-A", global_sku: "FIN-A", gallery_image_urls: ["https://x/1.jpg"], storefront_install_pdf_url: null, operator_locked_fields: [] }],
    ];
    const r = await commit({
      bucket: "product-images",
      path: "intake/renders/FIN-A/1766400000000-abc123.webp",
      sha256: "a".repeat(64),
      attachToListing: true,
    });
    expect(r.status).toBe(200);
    expect(String(r.json.publicUrl)).toMatch(/\/product-images\/intake\/renders\/FIN-A\/.+\?v=aaaaaaaa$/);
    expect(r.json.listing).toMatchObject({ persisted: true, field: "gallery_image_urls", listingId: "L1" });
    expect(h.state.updates).toHaveLength(1);
    expect(h.state.updates[0]!.gallery_image_urls).toEqual([
      "https://x/1.jpg",
      "https://cdn.test/storage/v1/object/public/product-images/intake/renders/FIN-A/1766400000000-abc123.webp",
    ]);
    expect(h.state.audits[0]).toMatchObject({ actionType: "media_uploaded", entityType: "listing", undoable: true });
  });

  it("sets an empty spec PDF on the listing from the public product-specs bucket", async () => {
    h.state.storageInfo = { size: 2048, contentType: "application/pdf" };
    h.state.selectQueue = [
      [{ id: "L2", woo_sku: "FIN-B", global_sku: "FIN-B", gallery_image_urls: [], storefront_install_pdf_url: null, operator_locked_fields: [] }],
    ];
    const r = await commit({
      bucket: "product-specs",
      path: "intake/specs/FIN-B/1766400000000-abc123.pdf",
      attachToListing: true,
    });
    expect(r.status).toBe(200);
    expect(String(r.json.publicUrl)).toContain("/product-specs/");
    expect(h.state.updates[0]).toMatchObject({
      storefront_install_pdf_url:
        "https://cdn.test/storage/v1/object/public/product-specs/intake/specs/FIN-B/1766400000000-abc123.pdf",
    });
    expect(h.state.audits[0]).toMatchObject({ undoable: false });
  });

  it("never mints a public URL or touches a listing for private product-documents", async () => {
    h.state.storageInfo = { size: 2048, contentType: "application/pdf" };
    const r = await commit({
      bucket: "product-documents",
      path: "intake/pdf/FIN-C/1766400000000-abc123.pdf",
      attachToListing: true,
    });
    expect(r.status).toBe(200);
    expect(r.json.publicUrl).toBeNull();
    expect(r.json.listing).toMatchObject({ persisted: false });
    expect(h.state.updates).toHaveLength(0);
  });

  it("does not write the listing without attachToListing, and does not persist 3D meshes", async () => {
    const plain = await commit({ bucket: "product-images", path: "intake/renders/FIN-A/1766400000000-abc123.png" });
    expect(plain.status).toBe(200);
    expect(plain.json.listing).toBeNull();
    const mesh = await commit({
      bucket: "cad-models",
      path: "intake/3d/FIN-A/1766400000000-abc123.glb",
      attachToListing: true,
    });
    expect(mesh.json.listing).toMatchObject({ persisted: false });
    expect(h.state.updates).toHaveLength(0);
  });

  it("rejects a bucket/path mismatch and a missing object", async () => {
    expect((await commit({ bucket: "product-documents", path: "intake/specs/FIN-A/1766400000000-abc123.pdf" })).status).toBe(400);
    h.state.storageInfo = null;
    expect((await commit({ bucket: "product-images", path: "intake/renders/FIN-A/1766400000000-abc123.png" })).status).toBe(404);
  });
});

describe("F3 migration SQL", () => {
  const sql = readFileSync(join(ROOT, MIGRATION), "utf8");

  function bucketBlock(id: string): string {
    const re = new RegExp(`values \\(\\s*'${id}',\\s*'${id}',([\\s\\S]*?)\\)\\s*on conflict \\(id\\) do update`, "i");
    const m = re.exec(sql);
    expect(m, `bucket ${id} upsert`).not.toBeNull();
    return m![1]!;
  }

  it("upserts every bucket idempotently with the policy's public flag, cap and exact MIME set", () => {
    for (const policy of Object.values(STORAGE_BUCKET_POLICY)) {
      const block = bucketBlock(policy.id);
      expect(block).toMatch(new RegExp(`^\\s*${policy.public}\\s*,\\s*${policy.fileSizeLimit}\\s*,`));
      const mimes = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
      expect(mimes.sort()).toEqual([...policy.allowedMimeTypes].sort());
    }
    expect((sql.match(/on conflict \(id\) do update/gi) ?? []).length).toBe(4);
    const code = sql.replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(/video\//);
  });

  it("adds only an idempotent public SELECT policy for product-specs; no client write policy, no table DDL", () => {
    expect(sql).toMatch(/drop policy if exists "Public read product-specs" on storage\.objects;/);
    expect(sql).toMatch(/create policy "Public read product-specs"\s+on storage\.objects\s+for select\s+to public\s+using \(bucket_id = 'product-specs'\);/);
    const code = sql.replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(/for (insert|update|delete|all)\b/i);
    expect(code).not.toMatch(/\b(drop table|truncate|delete from|alter table|create table)\b/i);
    expect(code).not.toMatch(/bucket_id = 'product-documents'/); // no policy keyed to the private bucket
  });

  it("ensure-buckets applies 20261120 then the F3 migration (never reverting caps to 25 MiB)", () => {
    expect(ASSET_STUDIO_BUCKETS_SQL_PATHS).toEqual([
      "supabase/migrations/20261120000000_asset_studio_buckets.sql",
      MIGRATION,
    ]);
    for (const p of ASSET_STUDIO_BUCKETS_SQL_PATHS) expect(existsSync(join(ROOT, p))).toBe(true);
    const script = readFileSync(join(ROOT, "scripts/ops/ensure-asset-studio-buckets.ts"), "utf8");
    expect(script).toContain("STORAGE_BUCKET_POLICY");
    expect(script).not.toMatch(/25 \* 1024 \* 1024/);
  });
});

describe("F3 bounded-memory client SHA-256", () => {
  const ref = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

  it("incremental hasher matches node crypto across padding / block boundaries and odd chunking", () => {
    for (const size of [0, 1, 55, 56, 57, 63, 64, 65, 127, 128, 1000, 70_001]) {
      const data = new Uint8Array(randomBytes(size));
      for (const step of [1, 7, 64, 333, 100_000]) {
        const hasher = createIncrementalSha256();
        for (let o = 0; o < data.length; o += step) hasher.update(data.subarray(o, o + step));
        expect(hasher.digestHex(), `size ${size} step ${step}`).toBe(ref(data));
      }
    }
    expect(createIncrementalSha256().digestHex()).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("sha256HexOfBlob streams large blobs in bounded chunks and matches Web Crypto for small ones", async () => {
    const big = new Uint8Array(randomBytes(3 * 1024 * 1024 + 17));
    const blob = new Blob([big]);
    const sliceSpy = vi.spyOn(blob, "slice");
    const chunked = await sha256HexOfBlob(blob, { chunkBytes: 1024 * 1024, subtle: null });
    expect(chunked).toBe(ref(big));
    expect(sliceSpy).toHaveBeenCalledTimes(4);
    const small = new Uint8Array(randomBytes(4096));
    expect(await sha256HexOfBlob(new Blob([small]))).toBe(ref(small));
    // Above the Web Crypto threshold it never reads the whole blob at once.
    const wholeRead = vi.fn();
    const huge = new Blob([big]);
    huge.arrayBuffer = wholeRead as never;
    await sha256HexOfBlob(huge, { subtleMaxBytes: 1024, chunkBytes: 1024 * 1024 });
    expect(wholeRead).not.toHaveBeenCalled();
  });
});
