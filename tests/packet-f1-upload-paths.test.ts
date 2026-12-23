/**
 * Packet F1: presigned image uploads (Dictionary P0-2, Factory BOM stills P0-2), streamed
 * remote-image proxy (P0-4), staff-only versioned showroom photos persisted to the catalog
 * (P1-13), client HEIC/HEIF -> JPEG normalization, and source guards for the touched UIs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HEIC_JPEG_QUALITY,
  HEIC_MAX_CANVAS_PIXELS,
  HEIC_UNSUPPORTED_MESSAGE,
  IMAGE_PICKER_ACCEPT,
  IMAGE_UPLOAD_MAX_BYTES,
  buildVersionedImagePath,
  cacheBustedImageUrl,
  checkUploadedImageObject,
  heicTargetSize,
  imageUploadContentType,
  isHeicFile,
  isVersionedImagePathFor,
  normalizeImageForUpload,
  putFileToSignedUrl,
  uploadImageViaSignedUrl,
  validateImageUploadRequest,
} from "@/lib/image-upload";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const MIB50 = 52_428_800;
const STAFF = { email: "rob@ccpatio.com", name: "Rob" };
const PARTNER = { email: "yardi@primeview.com", name: "Yardi", ghl_role: "partner_ecommerce" };

const h = vi.hoisted(() => {
  const state = {
    session: null as null | { email: string; name: string; ghl_role?: string },
    selectQueue: [] as unknown[][],
    updates: [] as Array<Record<string, unknown>>,
    signed: [] as Array<{ bucket: string; path: string }>,
    storageInfo: { size: 2048, contentType: "image/jpeg" } as { size: number; contentType: string } | null,
    catalogWrites: [] as Array<{ globalSku: string; imageUrl: string; updatedBy: string }>,
    audits: [] as Array<Record<string, unknown>>,
    /** showroom_stock_photos upserts (migration 0093). */
    photoUpserts: [] as Array<Record<string, unknown>>,
    /** Rows returned by the un-limited photo-map read (select … where inArray). */
    photoRows: [] as Array<{ sku: string; imageUrl: string }>,
    /** Simulate migration 0093 not applied (Postgres 42P01 undefined_table). */
    photosTableMissing: false,
    /** Phase 0b: inline GPS-strip commits (photo-intake → product-images). */
    commits: [] as Array<{ masterPath: string }>,
  };
  const missing = () => Object.assign(new Error('relation "showroom_stock_photos" does not exist'), { code: "42P01" });
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => state.selectQueue.shift() ?? [],
          then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            (state.photosTableMissing ? Promise.reject(missing()) : Promise.resolve(state.photoRows)).then(resolve, reject),
        }),
        // showroomPhotosTableReady(): select … from showroom_stock_photos limit 1
        limit: async () => {
          if (state.photosTableMissing) throw missing();
          return [];
        },
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          if (state.photosTableMissing) throw missing();
          state.photoUpserts.push(values);
        },
      }),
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

vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/server/db/client", () => ({ getDb: () => h.db }));
vi.mock("@/lib/pim-audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pim-audit")>()),
  getPimSession: async () => h.state.session,
  logPimAudit: async (entry: Record<string, unknown>) => {
    h.state.audits.push(entry);
  },
}));
vi.mock("@/lib/supabase-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase-storage")>()),
  createAssetSignedUpload: async (input: { bucket: string; path: string }) => {
    h.state.signed.push(input);
    return { path: input.path, token: "tok", signedUrl: `https://sb.test/upload/sign/${input.bucket}/${input.path}?token=tok` };
  },
  getStorageObjectInfo: async () => h.state.storageInfo,
  getPublicObjectUrl: (bucket: string, path: string) =>
    `https://sb.test/storage/v1/object/public/${bucket}/${path}`,
}));
vi.mock("@/server/assets/photo-pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/assets/photo-pipeline")>()),
  // Real sharp processing is covered by tests/phase0b-photo-pipeline-and-media-map.test.ts.
  commitStagedPhoto: async (input: { masterPath: string }) => {
    h.state.commits.push(input);
    return { ok: true, masterBucket: "product-images", masterPath: input.masterPath } as never;
  },
}));
vi.mock("@/lib/catalog-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/catalog-image")>()),
  upsertCatalogImageUrl: async (input: { globalSku: string; imageUrl: string; updatedBy: string }) => {
    h.state.catalogWrites.push(input);
    return "updated" as const;
  },
}));
vi.mock("@/server/assets/asset-studio-auth", () => ({
  authenticateAssetStudioRequest: async () => ({ ok: true, actor: "qa-embed" }),
}));
const guard = vi.hoisted(() => ({ calls: [] as string[], denyHosts: new Set<string>() }));
vi.mock("@/server/assets/ssrf-guard", () => ({
  assertSafeRemoteImageUrl: async (raw: string) => {
    guard.calls.push(raw);
    const url = new URL(raw);
    if (guard.denyHosts.has(url.hostname)) {
      return { ok: false, status: 403, error: "Image host is not on the approved allowlist" };
    }
    return { ok: true, url };
  },
}));

beforeEach(() => {
  h.state.session = STAFF;
  h.state.selectQueue = [];
  h.state.updates = [];
  h.state.signed = [];
  h.state.storageInfo = { size: 2048, contentType: "image/jpeg" };
  h.state.catalogWrites = [];
  h.state.audits = [];
  h.state.photoUpserts = [];
  h.state.photoRows = [];
  h.state.photosTableMissing = false;
  h.state.commits = [];
  guard.calls = [];
  guard.denyHosts = new Set();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("image-upload policy (shared by every F1 surface)", () => {
  it("caps at the 50 MiB product-images limit and refuses HEIC/SVG server-side", () => {
    expect(IMAGE_UPLOAD_MAX_BYTES).toBe(MIB50);
    expect(validateImageUploadRequest({ contentType: "image/jpeg", byteSize: MIB50 }).ok).toBe(true);
    expect(validateImageUploadRequest({ contentType: "image/jpeg", byteSize: MIB50 + 1 }).ok).toBe(false);
    expect(validateImageUploadRequest({ contentType: "image/heic", byteSize: 10 }).ok).toBe(false);
    expect(validateImageUploadRequest({ contentType: "image/svg+xml", byteSize: 10 }).ok).toBe(false);
    expect(validateImageUploadRequest({ contentType: "image/png", byteSize: 0 }).ok).toBe(false);
  });

  it("mints versioned keys and binds them to exactly one scope + SKU", () => {
    const path = buildVersionedImagePath({ scope: "showroom", sku: "pv205117", ext: "jpg", now: 1766440000000, rand: "abc123" });
    expect(path).toBe("showroom/PV205117/1766440000000-abc123.jpg");
    expect(isVersionedImagePathFor("showroom", "PV205117", path!)).toBe(true);
    expect(isVersionedImagePathFor("dictionary", "PV205117", path!)).toBe(false);
    expect(isVersionedImagePathFor("showroom", "PV205118", path!)).toBe(false);
    expect(isVersionedImagePathFor("showroom", "PV205117", "PV205117.jpg")).toBe(false);
    expect(isVersionedImagePathFor("showroom", "PV205117", "showroom/PV205117/../X/1766440000000-abc123.jpg")).toBe(false);
    expect(buildVersionedImagePath({ scope: "showroom", sku: "../etc", ext: "jpg" })).toBeNull();
    expect(buildVersionedImagePath({ scope: "showroom", sku: "SKU1", ext: "svg" })).toBeNull();
    const random = buildVersionedImagePath({ scope: "dictionary", sku: "SKU1", ext: "png" })!;
    expect(random).toMatch(/^dictionary\/SKU1\/\d{13}-[a-f0-9]{12}\.png$/);
  });

  it("checks the PUT object and cache-busts from the key's epoch", () => {
    expect(checkUploadedImageObject(null).ok).toBe(false);
    expect(checkUploadedImageObject({ size: MIB50 + 1, contentType: "image/jpeg" }).ok).toBe(false);
    expect(checkUploadedImageObject({ size: 10, contentType: "text/html" }).ok).toBe(false);
    expect(checkUploadedImageObject({ size: 10, contentType: "image/webp" }).ok).toBe(true);
    expect(cacheBustedImageUrl("https://x/a.jpg", "showroom/A/1766440000000-abc123.jpg")).toBe(
      "https://x/a.jpg?v=1766440000000",
    );
  });

  it("detects HEIC/HEIF, accepts them in pickers, and sizes canvases under iOS limits", () => {
    expect(isHeicFile({ name: "IMG_0001.HEIC", type: "" })).toBe(true);
    expect(isHeicFile({ name: "x.bin", type: "image/heif" })).toBe(true);
    expect(isHeicFile({ name: "x.jpg", type: "image/jpeg" })).toBe(false);
    expect(IMAGE_PICKER_ACCEPT).toMatch(/\.heic/);
    expect(IMAGE_PICKER_ACCEPT).toMatch(/\.heif/);
    expect(imageUploadContentType({ name: "a.JPEG", type: "" })).toBe("image/jpeg");
    // 48 MP iPhone HEIC -> fits the 16.7 MP canvas cap and keeps aspect.
    const size = heicTargetSize(8064, 6048);
    expect(size.width * size.height).toBeLessThanOrEqual(HEIC_MAX_CANVAS_PIXELS);
    expect(size.width / size.height).toBeCloseTo(8064 / 6048, 2);
    expect(heicTargetSize(4032, 3024)).toEqual({ width: 4032, height: 3024 });
  });
});

describe("client HEIC normalizer + signed PUT", () => {
  it("converts HEIC to JPEG at 0.92 via createImageBitmap + canvas, downscaled", async () => {
    const calls: Array<{ type: string; quality: number; w: number; h: number }> = [];
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => undefined }),
      toBlob(cb: (b: Blob | null) => void, type: string, quality: number) {
        calls.push({ type, quality, w: this.width, h: this.height });
        cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type }));
      },
    };
    vi.stubGlobal("createImageBitmap", async () => ({ width: 8064, height: 6048, close: () => undefined }));
    vi.stubGlobal("document", { createElement: () => canvas });
    const out = await normalizeImageForUpload(new File([new Uint8Array(16)], "IMG_1.heic", { type: "image/heic" }));
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_1.jpg");
    expect(calls[0]!.type).toBe("image/jpeg");
    expect(calls[0]!.quality).toBe(HEIC_JPEG_QUALITY);
    expect(calls[0]!.w * calls[0]!.h).toBeLessThanOrEqual(HEIC_MAX_CANVAS_PIXELS);
  });

  it("passes non-HEIC files through untouched", async () => {
    const png = new File([new Uint8Array(4)], "a.png", { type: "image/png" });
    expect(await normalizeImageForUpload(png)).toBe(png);
  });

  it("gives a clear message (and never requests a URL) where HEIC cannot be decoded", async () => {
    const request = vi.fn();
    const result = await uploadImageViaSignedUrl({
      file: new File([new Uint8Array(8)], "IMG.HEIC", { type: "image/heic" }),
      request,
      attach: async () => ({ ok: true }),
    });
    expect(result).toEqual({ ok: false, error: HEIC_UNSUPPORTED_MESSAGE });
    expect(request).not.toHaveBeenCalled();
  });

  it("request -> PUT raw bytes with the image content type -> attach(path)", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const attach = vi.fn(async (path: string) => ({ ok: true as const, imageUrl: `u:${path}` }));
    const file = new File([new Uint8Array(1024)], "hero.webp", { type: "image/webp" });
    const result = await uploadImageViaSignedUrl({
      file,
      request: async (meta) => {
        expect(meta).toEqual({ contentType: "image/webp", byteSize: 1024 });
        return { ok: true, path: "dictionary/A/1766440000000-abc123.webp", signedUrl: "https://sb.test/put" };
      },
      attach,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: true, imageUrl: "u:dictionary/A/1766440000000-abc123.webp" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sb.test/put");
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("image/webp");
    expect(init.body).toBe(file);
  });

  it("surfaces PUT failures instead of failing silently", async () => {
    const tooBig = await putFileToSignedUrl("u", new Blob([]), "image/jpeg", (async () => new Response("{}", { status: 413 })) as unknown as typeof fetch);
    expect(tooBig).toEqual({ ok: false, error: "Image must be 50 MB or smaller." });
    const offline = await putFileToSignedUrl("u", new Blob([]), "image/jpeg", (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch);
    expect(offline.ok).toBe(false);
    expect((offline as { error: string }).error).toContain("Failed to fetch");
  });
});

describe("Dictionary (P0-2): presigned PUT + session-gated saveCatalogDraft", () => {
  it("requires a session and refuses partners before minting anything", async () => {
    const { requestCatalogImageUpload, saveCatalogDraft } = await import("@/app/admin/dictionary/actions");
    h.state.session = null;
    expect((await requestCatalogImageUpload({ globalSku: "SKU1", contentType: "image/jpeg", byteSize: 10 })).ok).toBe(false);
    const fd = new FormData();
    fd.set("global_sku", "SKU1");
    fd.set("category", "Finished Good");
    expect((await saveCatalogDraft(fd)).ok).toBe(false);
    h.state.session = PARTNER;
    const partner = await requestCatalogImageUpload({ globalSku: "SKU1", contentType: "image/jpeg", byteSize: 10 });
    expect(partner).toEqual({ ok: false, error: "Partner sessions cannot edit the product dictionary." });
    expect(h.state.signed).toHaveLength(0);
  });

  it("mints product-images/dictionary/<SKU>/… and attaches image_url only", async () => {
    const { requestCatalogImageUpload, attachCatalogImageUpload } = await import("@/app/admin/dictionary/actions");
    h.state.selectQueue.push([{ sku: "SKU1" }]);
    const req = await requestCatalogImageUpload({ globalSku: "sku1", contentType: "image/png", byteSize: 30 * 1024 * 1024 });
    expect(req.ok).toBe(true);
    const path = (req as { path: string }).path;
    expect(h.state.signed[0]!.bucket).toBe("product-images");
    expect(path).toMatch(/^dictionary\/SKU1\/\d{13}-[a-f0-9]{12}\.png$/);

    const attached = await attachCatalogImageUpload({ globalSku: "SKU1", path });
    expect(attached.ok).toBe(true);
    expect(h.state.catalogWrites).toHaveLength(1);
    expect(h.state.catalogWrites[0]!.imageUrl).toMatch(/\/product-images\/dictionary\/SKU1\/.+\?v=\d{13}$/);
    expect(h.state.audits[0]).toMatchObject({ action: "dictionary_image_upload", globalSku: "SKU1" });
  });

  it("refuses foreign paths, missing objects, and binary File payloads", async () => {
    const { attachCatalogImageUpload, saveCatalogDraft } = await import("@/app/admin/dictionary/actions");
    const foreign = await attachCatalogImageUpload({ globalSku: "SKU1", path: "showroom/SKU1/1766440000000-abc123.jpg" });
    expect(foreign.ok).toBe(false);
    h.state.storageInfo = null;
    const missing = await attachCatalogImageUpload({ globalSku: "SKU1", path: "dictionary/SKU1/1766440000000-abc123.jpg" });
    expect(missing.ok).toBe(false);
    expect(h.state.catalogWrites).toHaveLength(0);
    const fd = new FormData();
    fd.set("global_sku", "SKU1");
    fd.set("category", "Finished Good");
    fd.set("image", new File([new Uint8Array(4)], "a.jpg", { type: "image/jpeg" }));
    const res = await saveCatalogDraft(fd);
    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toContain("presigned");
  });
});

describe("Factory BOM stills (P0-2): signed PUT, action receives only the key", () => {
  it("guards Replace image and mints factory-bom/<SKU>/… keys", async () => {
    const { requestCadStillImageUpload } = await import("@/app/admin/factory-bom/actions");
    h.state.selectQueue.push([{ image: "https://x/old.jpg" }]);
    const blocked = await requestCadStillImageUpload({ globalSku: "FG-1", contentType: "image/jpeg", byteSize: 40 * 1024 * 1024 });
    expect(blocked.ok).toBe(false);
    const ok = await requestCadStillImageUpload({ globalSku: "FG-1", contentType: "image/jpeg", byteSize: 40 * 1024 * 1024, replaceImage: true });
    expect(ok.ok).toBe(true);
    expect((ok as { path: string }).path).toMatch(/^factory-bom\/FG-1\/\d{13}-[a-f0-9]{12}\.jpg$/);
  });

  it("attaches by path (no base64), refusing other scopes", async () => {
    const { uploadCadStillImage } = await import("@/app/admin/factory-bom/actions");
    const wrong = await uploadCadStillImage({ globalSku: "FG-1", path: "dictionary/FG-1/1766440000000-abc123.jpg", replaceImage: true });
    expect(wrong.ok).toBe(false);
    const ok = await uploadCadStillImage({ globalSku: "FG-1", path: "factory-bom/FG-1/1766440000000-abc123.jpg", replaceImage: true });
    expect(ok.ok).toBe(true);
    expect(h.state.updates[0]!.image_url).toMatch(/factory-bom\/FG-1\/1766440000000-abc123\.jpg\?v=1766440000000$/);
    const src = read("src/app/admin/factory-bom/CadUploadDropzone.tsx");
    expect(src).not.toMatch(/btoa|base64|String\.fromCharCode/);
    expect(src).toContain("uploadImageViaSignedUrl");
  });
});

describe("Showroom stock photo (P1-13): staff-only, versioned, uploader chooses showroom vs website", () => {
  const PATH = "showroom/PV205117/1766440000000-abc123.jpg";

  it("refuses storefront partners", async () => {
    const { requestVariantImageUpload, attachShowroomStockImage } = await import("@/app/showroom/actions");
    h.state.session = PARTNER;
    const req = await requestVariantImageUpload({ sku: "PV205117", contentType: "image/jpeg", byteSize: 10, target: "showroom" });
    expect(req).toEqual({ ok: false, error: "Only CC Patio staff can replace showroom photos." });
    const att = await attachShowroomStockImage({ sku: "PV205117", path: PATH, target: "showroom_and_website" });
    expect(att.ok).toBe(false);
    expect(h.state.signed).toHaveLength(0);
    expect(h.state.catalogWrites).toHaveLength(0);
    expect(h.state.photoUpserts).toHaveLength(0);
  });

  it("requires the uploader's choice on both steps (no silent default)", async () => {
    const { requestVariantImageUpload, attachShowroomStockImage } = await import("@/app/showroom/actions");
    const req = await requestVariantImageUpload({
      sku: "PV205117", contentType: "image/jpeg", byteSize: 10, target: undefined as never,
    });
    expect(req.ok).toBe(false);
    expect((req as { error: string }).error).toMatch(/Choose where this photo should show/);
    const att = await attachShowroomStockImage({ sku: "PV205117", path: PATH, target: "website" as never });
    expect(att.ok).toBe(false);
    expect(h.state.signed).toHaveLength(0);
    expect(h.state.catalogWrites).toHaveLength(0);
    expect(h.state.photoUpserts).toHaveLength(0);
  });

  it("Showroom only: versioned key, showroom_stock_photos row, website catalog image untouched", async () => {
    const { requestVariantImageUpload, attachShowroomStockImage } = await import("@/app/showroom/actions");
    h.state.selectQueue.push([{ sku: "PV205117" }]);
    const req = await requestVariantImageUpload({
      sku: "pv205117", contentType: "image/jpeg", byteSize: 45 * 1024 * 1024, target: "showroom",
    });
    expect(req.ok).toBe(true);
    const path = (req as { path: string }).path;
    expect(path).not.toBe("PV205117.jpg");
    expect(path).toMatch(/^showroom\/PV205117\/\d{13}-[a-f0-9]{12}\.jpg$/);
    // Phase 0b GPS fix: the raw phone photo is signed into PRIVATE photo-intake/staging/<key>,
    // never into public product-images.
    expect(h.state.signed).toEqual([{ bucket: "photo-intake", path: `staging/${path}` }]);

    const att = await attachShowroomStockImage({ sku: "PV205117", path, target: "showroom" });
    expect(att).toMatchObject({ ok: true, target: "showroom" });
    expect(h.state.commits).toEqual([{ masterPath: path }]);
    expect((att as { imageUrl: string }).imageUrl).toMatch(/\?v=\d{13}$/);
    expect(h.state.catalogWrites).toHaveLength(0); // website feed image NOT changed
    expect(h.state.photoUpserts[0]).toMatchObject({
      sku: "PV205117", storage_path: path, website_photo: false, uploaded_by: STAFF.email,
    });
    expect(h.state.audits[0]).toMatchObject({
      action: "showroom_stock_photo_showroom_only", field: "showroom_stock_photos.image_url",
    });
  });

  it("Showroom + website: also writes finished_goods_catalog.image_url (the website feed image)", async () => {
    const { attachShowroomStockImage } = await import("@/app/showroom/actions");
    const att = await attachShowroomStockImage({ sku: "PV205117", path: PATH, target: "showroom_and_website" });
    expect(att).toMatchObject({ ok: true, target: "showroom_and_website" });
    expect(h.state.catalogWrites[0]).toMatchObject({ globalSku: "PV205117", updatedBy: STAFF.email });
    expect(h.state.catalogWrites[0]!.imageUrl).toMatch(/showroom\/PV205117\/1766440000000-abc123\.jpg\?v=1766440000000$/);
    expect(h.state.photoUpserts[0]).toMatchObject({ sku: "PV205117", website_photo: true });
    expect(h.state.audits[0]).toMatchObject({
      action: "showroom_stock_photo_replace_website", field: "finished_goods_catalog.image_url",
    });
  });

  it("before migration 0093: Showroom only is refused BEFORE any PUT; Showroom + website still works", async () => {
    const { requestVariantImageUpload, attachShowroomStockImage } = await import("@/app/showroom/actions");
    h.state.photosTableMissing = true;
    h.state.selectQueue.push([{ sku: "PV205117" }]);
    const req = await requestVariantImageUpload({ sku: "PV205117", contentType: "image/jpeg", byteSize: 10, target: "showroom" });
    expect(req.ok).toBe(false);
    expect((req as { error: string }).error).toMatch(/0093/);
    expect(h.state.signed).toHaveLength(0);

    const showroomOnly = await attachShowroomStockImage({ sku: "PV205117", path: PATH, target: "showroom" });
    expect(showroomOnly.ok).toBe(false);
    expect(h.state.catalogWrites).toHaveLength(0);

    const website = await attachShowroomStockImage({ sku: "PV205117", path: PATH, target: "showroom_and_website" });
    expect(website.ok).toBe(true);
    expect(h.state.catalogWrites).toHaveLength(1);
  });

  it("photo map: showroom photos keyed by upper-case SKU; soft (empty) before 0093", async () => {
    const { loadShowroomPhotoMap } = await import("@/server/showroom/showroom-photos");
    h.state.photoRows = [{ sku: "PV205117", imageUrl: "https://sb.test/x.jpg?v=1" }];
    const map = await loadShowroomPhotoMap(["pv205117", "OTHER"]);
    expect(map.get("PV205117")).toBe("https://sb.test/x.jpg?v=1");
    expect(map.has("OTHER")).toBe(false);
    h.state.photosTableMissing = true;
    expect((await loadShowroomPhotoMap(["PV205117"])).size).toBe(0);
  });

  it("showroom cards prefer the uploaded showroom photo; modal makes the uploader choose", () => {
    const stock = read("src/server/showroom/stock.ts");
    expect(stock).toContain("loadShowroomPhotoMap(rows.map((row) => row.sku))");
    expect(stock).toContain("imageUrl: showroomPhoto ?? media.imageUrl");
    const card = read("src/app/showroom/stock/InventoryCard.tsx");
    expect(card).toMatch(/uploadedUrl \|\| row\.imageUrl/);
    expect(card).toMatch(/onUploaded=\{\(url\) =>/);
    const modal = read("src/app/showroom/stock/ImageUploadModal.tsx");
    expect(modal).toContain("useState<ShowroomPhotoTarget | null>(null)"); // nothing preselected
    expect(modal).toContain("setTarget(null);"); // reset on every open
    expect(modal).toContain("disabled={pending || !target}");
    expect(modal).toContain('data-testid={`image-upload-target-${option.value}`}');
    expect(modal).toContain("target: chosen");
    expect(modal).not.toContain("uploadToSignedUrl");
    expect(modal).not.toContain("upsert: true");
    const actions = read("src/app/showroom/actions.ts");
    expect(actions).not.toContain("uploadShowroomStockImage");
    expect(actions).not.toContain("variantImageObjectName");
  });

  it("migration 0093 is additive only and journaled", () => {
    const sql = read("src/server/db/migrations/0093_showroom_stock_photos.sql").replace(/--.*$/gm, "");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "showroom_stock_photos"/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bALTER TABLE "(?!showroom_stock_photos)/i);
    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as { entries: Array<{ tag: string }> };
    // Phase 0b appended 0094 after it; 0093 must stay journaled and not move.
    const tags = journal.entries.map((e) => e.tag);
    expect(tags).toContain("0093_showroom_stock_photos");
    expect(tags[tags.indexOf("0093_showroom_stock_photos") + 1] ?? "0094_woo_media_attachment_map").toBe(
      "0094_woo_media_attachment_map",
    );
  });
});

describe("Remote image proxy (P0-4): streamed binary, SSRF guard, 50 MiB cap", () => {
  async function post(body: Record<string, unknown>) {
    const { POST } = await import("@/app/api/assets/fetch-remote-image/route");
    return POST(new Request("http://hub.test/api/assets/fetch-remote-image", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  it("streams the image bytes back with the image content type (no base64 JSON)", async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024).fill(7); // > the old 3.3 MB 413 ceiling
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(bytes, { status: 200, headers: { "content-type": "image/png" } }),
    );
    const res = await post({ url: "https://www.ccpatio.com/wp-content/a.png" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const out = new Uint8Array(await res.arrayBuffer());
    expect(out.byteLength).toBe(bytes.byteLength);
    expect(out[0]).toBe(7);
  });

  it("re-runs the SSRF guard on every redirect hop and honors a denial", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "https://evil.example/x.png" } }),
    );
    guard.denyHosts.add("evil.example");
    const res = await post({ url: "https://www.ccpatio.com/a.png" });
    expect([...guard.calls]).toEqual(["https://www.ccpatio.com/a.png", "https://evil.example/x.png"]);
    expect(res.status).toBe(403);
  });

  it("413s on a declared oversize body and errors the stream past 50 MiB", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array(8), { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(MIB50 + 1) } }),
    );
    expect((await post({ url: "https://www.ccpatio.com/big.jpg" })).status).toBe(413);

    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 60) controller.close();
        else controller.enqueue(chunk);
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(endless, { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    const res = await post({ url: "https://www.ccpatio.com/lying.jpg" });
    expect(res.status).toBe(200);
    await expect(res.arrayBuffer()).rejects.toThrow(/exceeds/);
  });

  it("refuses SVG and non-images", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<svg/>", { status: 200, headers: { "content-type": "image/svg+xml" } }),
    );
    expect((await post({ url: "https://www.ccpatio.com/a.svg" })).status).toBe(415);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    expect((await post({ url: "https://www.ccpatio.com/a" })).status).toBe(415);
  });

  it("StagedMediaReplacePanel reads the binary body (no atob / base64 decode)", () => {
    const panel = read("src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx");
    const fn = panel.slice(panel.indexOf("async function fetchUrlAsFileViaProxy"), panel.indexOf("async function fetchUrlAsFile("));
    expect(fn).toContain("res.blob()");
    expect(fn).not.toMatch(/atob|base64/);
  });
});

describe("Touched upload UIs: HEIC pickers, inline errors, < 768px tap targets", () => {
  it("dictionary cell uses the presigned flow and shows upload errors", () => {
    const cell = read("src/app/admin/dictionary/InlineCells.tsx");
    const thumb = cell.slice(cell.indexOf("export function InlineImageThumbCell"));
    expect(thumb).not.toMatch(/new FormData|saveCatalogDraft/);
    expect(thumb).toContain("uploadImageViaSignedUrl");
    expect(thumb).toContain('data-testid="dictionary-image-upload-error"');
    expect(thumb).toContain("accept={IMAGE_PICKER_ACCEPT}");
  });

  it("factory dropzone + showroom modal accept HEIC and meet 44px on mobile", () => {
    const drop = read("src/app/admin/factory-bom/CadUploadDropzone.tsx");
    // Picker literal is pinned by cad-upload-pipeline parity; HEIC rides drag-drop + normalizer.
    expect(drop).toContain("files.filter(isStillImage)");
    expect(drop).toContain("isHeicFile(file)");
    expect(drop).toMatch(/max-md:min-h-11/);
    const modal = read("src/app/showroom/stock/ImageUploadModal.tsx");
    expect(modal).toContain("accept={IMAGE_PICKER_ACCEPT}");
    expect(modal).toMatch(/max-md:h-11 max-md:w-11/);
  });

  it("WebKit '?' thumbnail verdict guard: Intake previews are revoked only on unmount / clear / remove", () => {
    const studio = read("src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx");
    expect(studio.match(/URL\.revokeObjectURL/g)).toHaveLength(1);
    expect(studio.match(/revokePreview\(/g)?.length).toBe(1 + 1); // definition + remove-chip call
    expect(studio).toContain("forEach(revokePreview)");
  });
});
