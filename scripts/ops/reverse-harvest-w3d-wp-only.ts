/**
 * ZERO-WOO-WRITE reverse harvest: WP `_w3d` OBJ/GLB → Hub Supabase `cad-models`
 * + link `ecommerce_listings.model_3d_glb_url` (fill-empty / broken-only).
 *
 * - WooCommerce / www.ccpatio.com: GET only (products meta + asset downloads)
 * - Vaults raw `.obj`/`.mtl`/textures + `w3d-meta.json` under
 *   `cad-models/harvested/<sku>/source/`
 * - Converts OBJ→GLB via Three.js (existing `normalizeModelBytesToGlb`),
 *   preserves W3D material slot names (Frame/Cushion/Pillow/Top)
 * - Fail-closed: magic `glTF` header, size > 1KB, public HEAD 200 before DB write
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/reverse-harvest-w3d-wp-only.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/reverse-harvest-w3d-wp-only.ts --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/reverse-harvest-w3d-wp-only.ts --apply --limit=3
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import postgres from "postgres";
import {
  CAD_MODELS_BUCKET,
  getPublicObjectUrl,
  getSupabaseAdmin,
} from "@/lib/supabase-storage";
import { inspectGlbBytes } from "@/lib/intake/glb-mesh-inspect";
import { normalizeModelBytesToGlb } from "@/server/ecommerce/obj-to-glb";
import {
  harvestedModelStoragePath,
  infer3dModelFormat,
  mapMeshNamesToMaterialSlots,
  mapW3dPluginMaterialsToSlots,
  mergeMaterialSlots,
  sha256HexOfBytes,
  W3D_PLUGIN_META_KEYS,
  type MaterialSlotMapping,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import {
  createDefaultWooProvisionFetch,
  type WooProvisionFetch,
} from "@/server/ecommerce/woo-store-provisioner";

const APPLY = process.argv.includes("--apply");
const LIMIT = (() => {
  const arg = process.argv.find((a) => a.startsWith("--limit="));
  return arg ? Math.max(1, Number(arg.slice("--limit=".length)) || 0) : null;
})();
const WOO_ID_FILTER = (() => {
  const arg = process.argv.find((a) => a.startsWith("--woo-ids="));
  if (!arg) return null;
  const ids = arg
    .slice("--woo-ids=".length)
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return ids.length ? new Set(ids) : null;
})();
const INVENTORY_PATH =
  process.env.W3D_INVENTORY_PATH ||
  "C:\\Users\\rober\\Downloads\\ccpatio-3d-and-bom-inventory-2026-12-11.md";
const SCORECARD_PATH =
  process.env.W3D_SCORECARD_PATH ||
  "C:\\Users\\rober\\Downloads\\ccpatio-3d-harvest-results-2026-12-11.md";

const GLB_MAGIC = 0x46546c67; // 'glTF' little-endian
const MIN_GLB_BYTES = 1024;
const PROVENANCE_TAG = "woo_w3d_visual_harvest";
const UA = "CCPatio-Hub-W3D-ReverseHarvest/1.0 (GET-only)";

type InventoryRow = {
  wooId: number;
  status: string;
  name: string;
  sku: string;
  hubSku: string | null;
  launch_phase: string | null;
  w3d_model_url: string | null;
  w3d_format: string | null;
  w3d_frame_material?: string | null;
  w3d_swatch_material?: string | null;
  w3d_pillow_material?: string | null;
  w3d_top_material?: string | null;
  w3d_base_materials?: string | null;
  w3d_enabled?: string | null;
  ccpatio_glb_url?: string | null;
  acf_3d_model_glb_url?: string | null;
  hub_model_3d_glb_url?: string | null;
  wp_only_3d?: boolean;
};

type HitAction =
  | "would_harvest"
  | "harvested"
  | "skipped_hub_valid"
  | "skipped_no_hub_sku"
  | "skipped_no_listing"
  | "skipped_no_model"
  | "skipped_download"
  | "skipped_normalize"
  | "skipped_validate"
  | "skipped_head"
  | "exception";

type Hit = {
  wooId: number;
  status: string;
  phase: string;
  wooSku: string;
  hubSku: string | null;
  name: string;
  sourceUrl: string | null;
  sourceFormat: string | null;
  action: HitAction;
  hubGlbUrl?: string | null;
  glbSha256?: string;
  glbByteSize?: number;
  listingsUpdated?: number;
  materialSlots?: MaterialSlotMapping[];
  error?: string;
  wooWrites: 0;
};

type ExceptionRow = {
  wooId: number;
  hubSku: string | null;
  reason: string;
  detail?: string;
};

function parseInventory(mdPath: string): InventoryRow[] {
  const md = readFileSync(mdPath, "utf8");
  const marker = "## Detail JSON (per SKU)";
  const i = md.indexOf(marker);
  if (i < 0) throw new Error(`Inventory missing marker: ${marker}`);
  const after = md.slice(i);
  const start = after.indexOf("```json");
  const end = after.indexOf("```", start + 7);
  if (start < 0 || end < 0) throw new Error("Inventory JSON fence not found");
  return JSON.parse(after.slice(start + 7, end).trim()) as InventoryRow[];
}

function skuKeys(sku: string | null | undefined): string[] {
  const u = (sku ?? "").trim().toUpperCase();
  if (!u) return [];
  const keys = [u];
  if (u.endsWith("-PARENT")) keys.push(u.slice(0, -"-PARENT".length));
  return [...new Set(keys)];
}

function metaMap(
  meta: Array<{ key?: string; value?: unknown }> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of meta ?? []) {
    const k = String(row?.key ?? "").trim();
    if (k) out[k] = row.value;
  }
  return out;
}

function metaString(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const r = v as Record<string, unknown>;
    if (typeof r.url === "string" && r.url.trim()) return r.url.trim();
  }
  return null;
}

async function downloadBytes(url: string): Promise<Buffer> {
  const tryUrls = [url];
  // Cloudflare 522 / www vs apex flakiness — retry alternate host.
  if (/^https:\/\/ccpatio\.com\//i.test(url)) {
    tryUrls.push(url.replace(/^https:\/\/ccpatio\.com\//i, "https://www.ccpatio.com/"));
  } else if (/^https:\/\/www\.ccpatio\.com\//i.test(url)) {
    tryUrls.push(url.replace(/^https:\/\/www\.ccpatio\.com\//i, "https://ccpatio.com/"));
  }
  let lastErr: Error | null = null;
  for (const u of tryUrls) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await fetch(u, { headers: { "User-Agent": UA } });
        if (!res.ok) {
          lastErr = new Error(`Download HTTP ${res.status} for ${u}`);
          continue;
        }
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
  }
  throw lastErr ?? new Error(`Download failed for ${url}`);
}

async function headStatus(url: string): Promise<number> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": UA },
    });
    if (res.ok || res.status === 405 || res.status === 501) {
      if (res.ok) return res.status;
    } else if (res.status !== 404) {
      // fall through to ranged GET
    } else {
      return res.status;
    }
  } catch {
    /* ranged GET fallback */
  }
  try {
    const get = await fetch(url, {
      headers: { "User-Agent": UA, Range: "bytes=0-15" },
    });
    return get.status === 206 ? 200 : get.status;
  } catch {
    return 0;
  }
}

function isValidGlb(buf: Buffer | Uint8Array): { ok: true } | { ok: false; error: string } {
  if (buf.byteLength < MIN_GLB_BYTES) {
    return { ok: false, error: `GLB_TOO_SMALL:${buf.byteLength}` };
  }
  const view = new DataView(
    buf.buffer,
    buf.byteOffset,
    Math.min(buf.byteLength, 12),
  );
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    return { ok: false, error: `GLB_BAD_MAGIC:0x${magic.toString(16)}` };
  }
  return { ok: true };
}

function resolveMtlName(objText: string): string | null {
  const m = objText.match(/^\s*mtllib\s+(.+)\s*$/m);
  if (!m) return null;
  const name = m[1]!.trim().split(/\s+/)[0];
  return name || null;
}

function resolveTextureNames(mtlText: string): string[] {
  const out: string[] = [];
  const re = /^\s*map_\w+\s+(.+)\s*$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(mtlText))) {
    const token = m[1]!.trim().split(/\s+/).pop();
    if (token && !/^[-.]/.test(token)) out.push(token);
  }
  return [...new Set(out)];
}

function siblingUrl(modelUrl: string, fileName: string): string {
  const base = modelUrl.replace(/[#?].*$/, "");
  const dir = base.slice(0, base.lastIndexOf("/") + 1);
  return dir + fileName.replace(/^\.\//, "");
}

function glbSiblingUrl(modelUrl: string): string {
  return modelUrl.replace(/\.(obj|gltf)(\?.*)?$/i, ".glb$2");
}

async function uploadCad(
  path: string,
  bytes: Uint8Array | Buffer,
  contentType: string,
): Promise<string> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.storage.from(CAD_MODELS_BUCKET).upload(path, bytes, {
    upsert: true,
    contentType,
    cacheControl: "31536000",
  });
  if (error) throw new Error(`Supabase upload ${path}: ${error.message}`);
  return getPublicObjectUrl(CAD_MODELS_BUCKET, path);
}

async function convertObjWithOptionalMtl(input: {
  objBytes: Buffer;
  objUrl: string;
  scratchDir: string;
}): Promise<{ ok: true; glb: Uint8Array; engine: string } | { ok: false; error: string }> {
  const objText = input.objBytes.toString("utf8");
  const mtlName = resolveMtlName(objText);
  let mtlBytes: Buffer | null = null;
  const textureFiles: Array<{ name: string; bytes: Buffer }> = [];

  if (mtlName) {
    try {
      mtlBytes = await downloadBytes(siblingUrl(input.objUrl, mtlName));
      writeFileSync(join(input.scratchDir, basename(mtlName)), mtlBytes);
      const texNames = resolveTextureNames(mtlBytes.toString("utf8"));
      for (const tex of texNames) {
        try {
          const tb = await downloadBytes(siblingUrl(input.objUrl, tex));
          textureFiles.push({ name: basename(tex), bytes: tb });
          writeFileSync(join(input.scratchDir, basename(tex)), tb);
        } catch {
          /* textures optional */
        }
      }
    } catch {
      mtlBytes = null;
    }
  }

  // Prefer Three MTLLoader+OBJLoader when MTL is present (preserves material names).
  if (mtlBytes) {
    try {
      const THREE = await import("three");
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
      const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");

      if (typeof (globalThis as { FileReader?: unknown }).FileReader === "undefined") {
        class NodeFileReader {
          result: ArrayBuffer | string | null = null;
          readyState = 0;
          onload: ((ev: { target: NodeFileReader }) => void) | null = null;
          onerror: ((ev: unknown) => void) | null = null;
          onloadend: ((ev: { target: NodeFileReader }) => void) | null = null;
          readAsArrayBuffer(blob: Blob) {
            this.readyState = 1;
            void blob.arrayBuffer().then((buf) => {
              this.result = buf;
              this.readyState = 2;
              const ev = { target: this };
              this.onload?.(ev);
              this.onloadend?.(ev);
            });
          }
          readAsDataURL(blob: Blob) {
            this.readyState = 1;
            void blob.arrayBuffer().then((buf) => {
              const b64 = Buffer.from(buf).toString("base64");
              this.result = `data:${blob.type || "application/octet-stream"};base64,${b64}`;
              this.readyState = 2;
              const ev = { target: this };
              this.onload?.(ev);
              this.onloadend?.(ev);
            });
          }
        }
        (globalThis as { FileReader: typeof NodeFileReader }).FileReader = NodeFileReader;
      }

      const mtlLoader = new MTLLoader();
      const materials = mtlLoader.parse(mtlBytes.toString("utf8"), "");
      materials.preload();
      const objLoader = new OBJLoader();
      objLoader.setMaterials(materials);
      const group = objLoader.parse(objText);

      group.traverse((obj) => {
        const mesh = obj as {
          isMesh?: boolean;
          material?: unknown;
          name?: string;
        };
        if (!mesh?.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const next = mats.map((mat) => {
          if (mat && typeof mat === "object" && "isMeshStandardMaterial" in (mat as object)) {
            return mat;
          }
          const named = mat as { name?: string; color?: unknown } | null;
          const std = new THREE.MeshStandardMaterial({
            color:
              named?.color instanceof THREE.Color ? named.color : 0xcccccc,
            metalness: 0.1,
            roughness: 0.7,
            name: named?.name || mesh.name || "Material",
          });
          return std;
        });
        mesh.material = next.length === 1 ? next[0] : next;
      });

      const scene = new THREE.Scene();
      scene.add(group);
      const exporter = new GLTFExporter();
      const result = await exporter.parseAsync(scene, {
        binary: true,
        onlyVisible: false,
      });
      if (!(result instanceof ArrayBuffer)) {
        return { ok: false, error: "GLTFExporter_non_binary" };
      }
      return { ok: true, glb: new Uint8Array(result), engine: "three-mtl-obj" };
    } catch (err) {
      // fall through to text-only OBJ path
      void err;
    }
  }

  const normalized = await normalizeModelBytesToGlb({
    bytes: input.objBytes,
    format: "obj",
    sourceUrl: input.objUrl,
  });
  if (!normalized.ok) return { ok: false, error: normalized.error };
  return { ok: true, glb: normalized.glb, engine: normalized.engine };
}

async function main() {
  const scratchRoot = mkdtempSync(join(tmpdir(), "w3d-harvest-"));
  const exceptions: ExceptionRow[] = [];
  const hits: Hit[] = [];
  let wooGetCalls = 0;
  let wooWriteAttempts = 0;

  const url = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error("Missing POSTGRES_URL / DATABASE_URL");
    process.exit(1);
  }
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 25,
  });

  let baseFetch: WooProvisionFetch = async () => {
    throw new Error("Woo fetch not initialized");
  };
  const trackedFetch: WooProvisionFetch = async (pathname, options = {}) => {
    const method = String(options.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      wooWriteAttempts += 1;
      throw new Error(`REFUSED_NON_GET_WOO:${method} ${pathname}`);
    }
    wooGetCalls += 1;
    return baseFetch(pathname, { ...options, method: "GET" });
  };

  try {
    console.log(
      JSON.stringify({
        phase: "reverse-harvest-w3d-wp-only",
        mode: APPLY ? "apply" : "dry_run",
        inventory: INVENTORY_PATH,
        scorecard: SCORECARD_PATH,
        note: "Woo/www.ccpatio.com GET-only; Hub Postgres + Supabase writes only when --apply",
      }),
    );

    const inventory = parseInventory(INVENTORY_PATH);
    const publishParents = inventory.filter((r) => r.status === "publish");
    const draftParents = inventory.filter((r) => r.status === "draft");

    baseFetch = await createDefaultWooProvisionFetch();

    // Prefetch Hub listings + sku_mappings.woo_product_id for mapping.
    const listingRows = await sql<
      {
        id: string;
        global_sku: string;
        woo_sku: string | null;
        launch_phase: string | null;
        model_3d_glb_url: string | null;
        model_3d_material_slots: unknown;
        woo_product_id: string | null;
      }[]
    >`
      SELECT el.id, el.global_sku, el.woo_sku, el.launch_phase, el.model_3d_glb_url,
             el.model_3d_material_slots, sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE el.archived_at IS NULL
    `;

    const bySku = new Map<string, (typeof listingRows)[number][]>();
    const byWooId = new Map<string, (typeof listingRows)[number][]>();
    const hubGlbLive = new Map<string, string>();
    for (const row of listingRows) {
      const glb = (row.model_3d_glb_url || "").trim();
      if (glb) {
        for (const k of skuKeys(row.global_sku)) hubGlbLive.set(k, glb);
        if (row.woo_sku) {
          for (const k of skuKeys(row.woo_sku)) hubGlbLive.set(k, glb);
        }
      }
      for (const k of skuKeys(row.global_sku)) {
        const arr = bySku.get(k) ?? [];
        arr.push(row);
        bySku.set(k, arr);
      }
      if (row.woo_sku) {
        for (const k of skuKeys(row.woo_sku)) {
          const arr = bySku.get(k) ?? [];
          arr.push(row);
          bySku.set(k, arr);
        }
      }
      if (row.woo_product_id) {
        const arr = byWooId.get(String(row.woo_product_id)) ?? [];
        arr.push(row);
        byWooId.set(String(row.woo_product_id), arr);
      }
    }

    function resolveListings(row: InventoryRow): (typeof listingRows)[number][] {
      const seen = new Set<string>();
      const out: (typeof listingRows)[number][] = [];
      const pushAll = (rows: (typeof listingRows)[number][] | undefined) => {
        for (const r of rows ?? []) {
          if (seen.has(r.id)) continue;
          seen.add(r.id);
          out.push(r);
        }
      };
      pushAll(byWooId.get(String(row.wooId)));
      for (const k of skuKeys(row.hubSku)) pushAll(bySku.get(k));
      for (const k of skuKeys(row.sku)) pushAll(bySku.get(k));
      return out;
    }

    function parentHasHubGlbLive(
      row: InventoryRow,
      map: Map<string, string>,
    ): boolean {
      for (const k of skuKeys(row.hubSku)) {
        if (map.has(k)) return true;
      }
      for (const k of skuKeys(row.sku)) {
        if (map.has(k)) return true;
      }
      // woo_product_id mapped listings
      for (const l of byWooId.get(String(row.wooId)) ?? []) {
        if ((l.model_3d_glb_url || "").trim()) return true;
      }
      return false;
    }

    const beforeCoverage = {
      phase1_parents: publishParents.length,
      phase1_with_hub_glb: publishParents.filter((r) =>
        parentHasHubGlbLive(r, hubGlbLive),
      ).length,
      phase1_inventory_snapshot: publishParents.filter((r) =>
        Boolean(r.hub_model_3d_glb_url),
      ).length,
      phase2_parents: draftParents.length,
      phase2_with_hub_glb: draftParents.filter((r) =>
        parentHasHubGlbLive(r, hubGlbLive),
      ).length,
      phase2_inventory_snapshot: draftParents.filter((r) =>
        Boolean(r.hub_model_3d_glb_url),
      ).length,
    };

    // Candidates: WP-only (51) + any publish parent with WP model but empty Hub GLB
    // (covers the 26 WP GLB vs 24 Hub gap when WP already hosts a .glb / sibling).
    const candidates = inventory.filter((r) => {
      if (r.wp_only_3d === true) return true;
      if (
        r.status === "publish" &&
        r.w3d_model_url &&
        !parentHasHubGlbLive(r, hubGlbLive)
      ) {
        return true;
      }
      return false;
    });

    let work = WOO_ID_FILTER
      ? candidates.filter((c) => WOO_ID_FILTER.has(c.wooId))
      : candidates;
    // Also allow --woo-ids to pull inventory rows that are not wp_only (retry path).
    if (WOO_ID_FILTER) {
      const extra = inventory.filter(
        (r) => WOO_ID_FILTER.has(r.wooId) && !work.some((w) => w.wooId === r.wooId),
      );
      work = [...work, ...extra];
    }
    if (LIMIT) work = work.slice(0, LIMIT);
    console.log(
      JSON.stringify({
        inventoryParents: inventory.length,
        candidates: candidates.length,
        working: work.length,
        wooIdFilter: WOO_ID_FILTER ? [...WOO_ID_FILTER] : null,
        beforeCoverage,
      }),
    );

    for (const cand of work) {
      const hubSku =
        (cand.hubSku || "").trim().toUpperCase() ||
        (cand.sku || "").trim().toUpperCase() ||
        null;
      const baseHit: Omit<Hit, "action"> = {
        wooId: cand.wooId,
        status: cand.status,
        phase: cand.launch_phase || (cand.status === "publish" ? "phase_1" : "later"),
        wooSku: (cand.sku || "").trim().toUpperCase(),
        hubSku,
        name: cand.name,
        sourceUrl: cand.w3d_model_url,
        sourceFormat: cand.w3d_format,
        wooWrites: 0,
      };

      if (!cand.w3d_model_url) {
        hits.push({ ...baseHit, action: "skipped_no_model" });
        exceptions.push({
          wooId: cand.wooId,
          hubSku,
          reason: "no_w3d_model_url",
        });
        continue;
      }

      // Vault even when Hub has no SKU/listing — use WOO-<id> storage key.
      // DB link is skipped in that case (fail-closed; never invent listing rows).
      const vaultSku =
        hubSku ||
        `WOO-${cand.wooId}`.replace(/[^A-Z0-9._-]/gi, "_").toUpperCase();
      const listings = hubSku ? resolveListings(cand) : [];
      const linkToHub = Boolean(hubSku) && listings.length > 0;
      if (!hubSku) {
        exceptions.push({
          wooId: cand.wooId,
          hubSku: null,
          reason: "vault_only_no_hub_sku",
          detail: cand.name,
        });
      } else if (listings.length === 0) {
        exceptions.push({
          wooId: cand.wooId,
          hubSku,
          reason: "vault_only_no_hub_listing",
        });
      }

      // Skip DB write only when EVERY mapped listing already has a valid Hub GLB.
      // Still vault source assets when applying.
      const existingChecks = linkToHub
        ? await Promise.all(
            listings.map(async (l) => {
              const urlExisting = (l.model_3d_glb_url || "").trim();
              if (!urlExisting) return { listing: l, valid: false as const };
              if (!/supabase\.co\/storage\/.*cad-models/i.test(urlExisting)) {
                return { listing: l, valid: false as const };
              }
              const status = await headStatus(urlExisting);
              return { listing: l, valid: status === 200, url: urlExisting };
            }),
          )
        : [];
      const needsLink = existingChecks.filter((c) => !c.valid);
      const allValid = linkToHub && needsLink.length === 0;

      const scratch = join(scratchRoot, String(cand.wooId));
      mkdirSync(scratch, { recursive: true });

      // Refresh W3D meta via GET (never write).
      let w3dMeta: Record<string, unknown> = {
        wooId: cand.wooId,
        name: cand.name,
        sku: cand.sku,
        hubSku,
        harvestedAt: new Date().toISOString(),
        provenance: PROVENANCE_TAG,
        inventory: {
          w3d_model_url: cand.w3d_model_url,
          w3d_format: cand.w3d_format,
          w3d_frame_material: cand.w3d_frame_material ?? null,
          w3d_swatch_material: cand.w3d_swatch_material ?? null,
          w3d_pillow_material: cand.w3d_pillow_material ?? null,
          w3d_top_material: cand.w3d_top_material ?? null,
          w3d_base_materials: cand.w3d_base_materials ?? null,
          w3d_enabled: cand.w3d_enabled ?? null,
        },
      };
      try {
        const detail = await trackedFetch(`/products/${cand.wooId}`);
        if (detail.ok && detail.json && typeof detail.json === "object") {
          const meta = Array.isArray((detail.json as { meta_data?: unknown }).meta_data)
            ? ((detail.json as { meta_data: Array<{ key?: string; value?: unknown }> })
                .meta_data)
            : [];
          const map = metaMap(meta);
          const w3dSnapshot: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(map)) {
            if (k.startsWith("_w3d_")) w3dSnapshot[k] = v;
          }
          w3dMeta = {
            ...w3dMeta,
            live_w3d: w3dSnapshot,
            productStatus: (detail.json as { status?: string }).status ?? null,
          };
        }
      } catch (err) {
        w3dMeta.metaFetchError =
          err instanceof Error ? err.message : String(err);
      }

      const sourceUrl = cand.w3d_model_url;
      const format = infer3dModelFormat(sourceUrl);
      let glbBuf: Buffer | null = null;
      let engine = "unknown";
      let rawObj: Buffer | null = null;
      let rawMtl: Buffer | null = null;
      const rawTextures: Array<{ name: string; bytes: Buffer }> = [];

      try {
        // Prefer native WP .glb when present (model url or sibling).
        let glbUrl: string | null = null;
        if (format === "glb") {
          glbUrl = sourceUrl;
        } else {
          const sib = glbSiblingUrl(sourceUrl);
          if (sib !== sourceUrl && (await headStatus(sib)) === 200) {
            glbUrl = sib;
          }
          if (
            !glbUrl &&
            cand.ccpatio_glb_url &&
            /\.glb(\?|$)/i.test(cand.ccpatio_glb_url) &&
            !/supabase\.co/i.test(cand.ccpatio_glb_url)
          ) {
            if ((await headStatus(cand.ccpatio_glb_url)) === 200) {
              glbUrl = cand.ccpatio_glb_url;
            }
          }
        }

        if (glbUrl) {
          const bytes = await downloadBytes(glbUrl);
          const check = isValidGlb(bytes);
          if (!check.ok) throw new Error(check.error);
          glbBuf = bytes;
          engine = "passthrough-wp-glb";
          w3dMeta.glbSourceUrl = glbUrl;
        }

        if (format === "obj" || /\.obj(\?|$)/i.test(sourceUrl)) {
          rawObj = await downloadBytes(sourceUrl);
          writeFileSync(join(scratch, basename(sourceUrl.split("?")[0]!)), rawObj);
          const objText = rawObj.toString("utf8");
          const mtlName = resolveMtlName(objText);
          if (mtlName) {
            try {
              rawMtl = await downloadBytes(siblingUrl(sourceUrl, mtlName));
              writeFileSync(join(scratch, basename(mtlName)), rawMtl);
              for (const tex of resolveTextureNames(rawMtl.toString("utf8"))) {
                try {
                  const tb = await downloadBytes(siblingUrl(sourceUrl, tex));
                  rawTextures.push({ name: basename(tex), bytes: tb });
                  writeFileSync(join(scratch, basename(tex)), tb);
                } catch {
                  /* optional */
                }
              }
            } catch {
              /* optional */
            }
          }

          if (!glbBuf) {
            const converted = await convertObjWithOptionalMtl({
              objBytes: rawObj,
              objUrl: sourceUrl,
              scratchDir: scratch,
            });
            if (!converted.ok) {
              hits.push({
                ...baseHit,
                action: "skipped_normalize",
                error: converted.error,
              });
              exceptions.push({
                wooId: cand.wooId,
                hubSku,
                reason: "normalize_failed",
                detail: converted.error,
              });
              continue;
            }
            glbBuf = Buffer.from(converted.glb);
            engine = converted.engine;
          }
        } else if (!glbBuf && format === "gltf") {
          const bytes = await downloadBytes(sourceUrl);
          const normalized = await normalizeModelBytesToGlb({
            bytes,
            format: "gltf",
            sourceUrl,
          });
          if (!normalized.ok) {
            hits.push({
              ...baseHit,
              action: "skipped_normalize",
              error: normalized.error,
            });
            exceptions.push({
              wooId: cand.wooId,
              hubSku,
              reason: "normalize_failed",
              detail: normalized.error,
            });
            continue;
          }
          glbBuf = Buffer.from(normalized.glb);
          engine = normalized.engine;
        } else if (!glbBuf) {
          hits.push({
            ...baseHit,
            action: "skipped_download",
            error: `unsupported_or_missing:${format}`,
          });
          exceptions.push({
            wooId: cand.wooId,
            hubSku,
            reason: "unsupported_format",
            detail: format,
          });
          continue;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        hits.push({ ...baseHit, action: "skipped_download", error: msg });
        exceptions.push({
          wooId: cand.wooId,
          hubSku,
          reason: "download_failed",
          detail: msg,
        });
        continue;
      }

      const validation = isValidGlb(glbBuf);
      if (!validation.ok) {
        hits.push({
          ...baseHit,
          action: "skipped_validate",
          error: validation.error,
        });
        exceptions.push({
          wooId: cand.wooId,
          hubSku,
          reason: "glb_validation_failed",
          detail: validation.error,
        });
        continue;
      }

      const glbSha = sha256HexOfBytes(glbBuf);
      const inspect = inspectGlbBytes(glbBuf);
      const metaSlots = mapW3dPluginMaterialsToSlots([
        {
          key: W3D_PLUGIN_META_KEYS.frameMaterial,
          value: cand.w3d_frame_material ?? null,
        },
        {
          key: W3D_PLUGIN_META_KEYS.swatchMaterial,
          value: cand.w3d_swatch_material ?? null,
        },
        {
          key: W3D_PLUGIN_META_KEYS.pillowMaterial,
          value: cand.w3d_pillow_material ?? null,
        },
      ]);
      // Top material (tables) → table_top slot when present.
      if (cand.w3d_top_material?.trim()) {
        const top = cand.w3d_top_material.trim();
        const idx = metaSlots.findIndex((s) => s.slot === "table_top");
        if (idx >= 0) metaSlots[idx] = { ...metaSlots[idx]!, mesh_name: top };
      }
      const fromMeshes = mapMeshNamesToMaterialSlots(inspect.allNames ?? []);
      const harvestedSlots = mergeMaterialSlots(metaSlots, fromMeshes);

      w3dMeta.conversion = {
        engine,
        glbSha256: glbSha,
        glbByteSize: glbBuf.byteLength,
        materialSlots: harvestedSlots,
        meshNames: inspect.allNames ?? [],
      };

      if (!APPLY) {
        hits.push({
          ...baseHit,
          hubSku: vaultSku,
          action: allValid ? "skipped_hub_valid" : "would_harvest",
          glbSha256: glbSha,
          glbByteSize: glbBuf.byteLength,
          materialSlots: harvestedSlots,
          hubGlbUrl: existingChecks.find((c) => c.valid)?.url ?? null,
        });
        continue;
      }

      try {
        const canonicalSku = vaultSku.replace(/[^A-Z0-9._-]/g, "_");
        const sourcePrefix = `harvested/${canonicalSku}/source`;

        // Stable model.glb + hash-addressed twin FIRST (fail-closed before source vault).
        // cad-models bucket allowlist rejects application/json — use text/plain / octet-stream.
        const stablePath = `harvested/${canonicalSku}/model.glb`;
        const hashPath = harvestedModelStoragePath(canonicalSku, "glb", glbSha);
        const hubGlbUrl = await uploadCad(stablePath, glbBuf, "model/gltf-binary");
        await uploadCad(hashPath, glbBuf, "model/gltf-binary");

        const head = await headStatus(hubGlbUrl);
        if (head !== 200) {
          hits.push({
            ...baseHit,
            action: "skipped_head",
            error: `HEAD_${head}`,
            hubGlbUrl,
            glbSha256: glbSha,
            glbByteSize: glbBuf.byteLength,
          });
          exceptions.push({
            wooId: cand.wooId,
            hubSku,
            reason: "head_not_200",
            detail: `HEAD ${head} ${hubGlbUrl}`,
          });
          continue;
        }

        // Vault raw PrimeView ownership bundle (best-effort; never blocks GLB link).
        const sourceErrors: string[] = [];
        try {
          if (rawObj) {
            await uploadCad(
              `${sourcePrefix}/${basename(sourceUrl.split("?")[0]!)}`,
              rawObj,
              "text/plain",
            );
          }
          if (rawMtl) {
            await uploadCad(
              `${sourcePrefix}/${basename(resolveMtlName(rawObj?.toString("utf8") || "") || "materials.mtl")}`,
              rawMtl,
              "text/plain",
            );
          }
          for (const tex of rawTextures) {
            await uploadCad(
              `${sourcePrefix}/${tex.name}`,
              tex.bytes,
              "application/octet-stream",
            );
          }
          const metaBytes = Buffer.from(JSON.stringify(w3dMeta, null, 2), "utf8");
          await uploadCad(
            `${sourcePrefix}/w3d-meta.json`,
            metaBytes,
            "text/plain",
          );
        } catch (srcErr) {
          sourceErrors.push(
            srcErr instanceof Error ? srcErr.message : String(srcErr),
          );
        }
        if (sourceErrors.length) {
          w3dMeta.sourceVaultWarning = sourceErrors;
        }

        let listingsUpdated = 0;
        if (linkToHub && !allValid) {
          await sql.begin(async (tx) => {
            for (const check of needsLink) {
              const listing = check.listing;
              const mergedSlots = mergeMaterialSlots(
                Array.isArray(listing.model_3d_material_slots)
                  ? (listing.model_3d_material_slots as Array<{
                      slot: string;
                      mesh_name?: string | null;
                    }>)
                  : [],
                harvestedSlots,
              );
              // Fail-closed: only fill empty OR replace non-Hub / broken URLs.
              // Never overwrite a valid Hub Supabase GLB.
              const updated = await tx`
                UPDATE ecommerce_listings
                SET
                  model_3d_glb_url = ${hubGlbUrl},
                  model_3d_file_size = ${glbBuf.byteLength},
                  model_3d_material_slots = ${sql.json(
                    mergedSlots.map(({ slot, mesh_name }) => ({
                      slot,
                      mesh_name,
                    })),
                  )},
                  model_3d_uploaded_by = ${PROVENANCE_TAG},
                  model_3d_updated_at = NOW(),
                  updated_at = NOW()
                WHERE id = ${listing.id}::uuid
                  AND (
                    coalesce(trim(model_3d_glb_url), '') = ''
                    OR model_3d_glb_url NOT ILIKE '%supabase.co/storage/%cad-models%'
                  )
                RETURNING id
              `;
              if (updated.length > 0) listingsUpdated += 1;
            }

            // Provenance on sku_mappings.attributes (product_assets has no 3D kind).
            const attrsRows = await tx`
              SELECT global_sku, attributes
              FROM sku_mappings
              WHERE upper(global_sku) = ${hubSku!}
                 OR upper(global_sku) = ANY(${skuKeys(hubSku)})
            `;
            for (const row of attrsRows) {
              const prev =
                row.attributes && typeof row.attributes === "object"
                  ? (row.attributes as Record<string, unknown>)
                  : {};
              const next = {
                ...prev,
                model_3d_glb_sha256: glbSha,
                model_3d_source_format: format,
                model_3d_source_url: sourceUrl,
                model_3d_harvest_tag: PROVENANCE_TAG,
                model_3d_harvested_at: new Date().toISOString(),
                model_3d_harvest_woo_product_id: cand.wooId,
                model_3d_hub_url: hubGlbUrl,
                model_3d_source_vault: `harvested/${canonicalSku}/source/`,
              };
              await tx`
                UPDATE sku_mappings
                SET attributes = ${sql.json(next)}, updated_at = NOW()
                WHERE global_sku = ${row.global_sku}
              `;
            }

            // Also stamp woo_product_id when blank so future harvests map cleanly.
            await tx`
              UPDATE sku_mappings
              SET woo_product_id = ${String(cand.wooId)}, updated_at = NOW()
              WHERE upper(global_sku) = ${hubSku!}
                AND (woo_product_id IS NULL OR trim(woo_product_id) = '')
            `;
          });
        }

        hits.push({
          ...baseHit,
          hubSku: vaultSku,
          action:
            linkToHub && allValid && listingsUpdated === 0
              ? "skipped_hub_valid"
              : "harvested",
          hubGlbUrl,
          glbSha256: glbSha,
          glbByteSize: glbBuf.byteLength,
          listingsUpdated,
          materialSlots: harvestedSlots,
          ...(!linkToHub
            ? { error: "vaulted_without_hub_listing_link" }
            : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        hits.push({ ...baseHit, hubSku: vaultSku, action: "exception", error: msg });
        exceptions.push({
          wooId: cand.wooId,
          hubSku: vaultSku,
          reason: "apply_failed",
          detail: msg,
        });
      }
    }

    // After coverage: re-read Hub for inventory parents (live), and for dry-run
    // simulate links from would_harvest hits.
    const afterHub = await sql<
      {
        global_sku: string;
        woo_sku: string | null;
        model_3d_glb_url: string | null;
        woo_product_id: string | null;
      }[]
    >`
      SELECT el.global_sku, el.woo_sku, el.model_3d_glb_url, sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE el.archived_at IS NULL
    `;
    const hubGlbAfter = new Map<string, string>();
    const wooIdsWithGlb = new Set<string>();
    for (const row of afterHub) {
      const u = (row.model_3d_glb_url || "").trim();
      if (!u) continue;
      for (const k of skuKeys(row.global_sku)) hubGlbAfter.set(k, u);
      if (row.woo_sku) {
        for (const k of skuKeys(row.woo_sku)) hubGlbAfter.set(k, u);
      }
      if (row.woo_product_id) wooIdsWithGlb.add(String(row.woo_product_id));
    }
    if (!APPLY) {
      for (const h of hits) {
        if (h.action !== "would_harvest" || !h.hubSku) continue;
        for (const k of skuKeys(h.hubSku)) hubGlbAfter.set(k, "dry-run");
        for (const k of skuKeys(h.wooSku)) hubGlbAfter.set(k, "dry-run");
        wooIdsWithGlb.add(String(h.wooId));
      }
    }
    function parentHasHubGlbAfter(row: InventoryRow): boolean {
      if (wooIdsWithGlb.has(String(row.wooId))) return true;
      return parentHasHubGlbLive(row, hubGlbAfter);
    }

    const afterCoverage = {
      phase1_parents: publishParents.length,
      phase1_with_hub_glb: publishParents.filter(parentHasHubGlbAfter).length,
      phase2_parents: draftParents.length,
      phase2_with_hub_glb: draftParents.filter(parentHasHubGlbAfter).length,
    };

    const vaulted = hits.filter(
      (h) => h.action === "harvested" || (APPLY && h.glbSha256 && h.hubGlbUrl),
    );
    const summary = {
      ok: hits.every((h) => h.action !== "exception"),
      mode: APPLY ? "apply" : "dry_run",
      wooGetCalls,
      wooWriteAttempts,
      wwwCcpatioWrites: 0,
      candidates: candidates.length,
      worked: work.length,
      harvested: hits.filter((h) => h.action === "harvested").length,
      wouldHarvest: hits.filter((h) => h.action === "would_harvest").length,
      skippedHubValid: hits.filter((h) => h.action === "skipped_hub_valid").length,
      skippedNoHubSku: hits.filter((h) => h.action === "skipped_no_hub_sku").length,
      skippedNoListing: hits.filter((h) => h.action === "skipped_no_listing").length,
      skippedNormalize: hits.filter((h) => h.action === "skipped_normalize").length,
      skippedValidate: hits.filter((h) => h.action === "skipped_validate").length,
      skippedHead: hits.filter((h) => h.action === "skipped_head").length,
      skippedDownload: hits.filter((h) => h.action === "skipped_download").length,
      exceptions: exceptions.length,
      beforeCoverage,
      afterCoverage,
      vaultedGlb: vaulted.length,
    };

    const scorecard = buildScorecard({
      summary,
      hits,
      exceptions,
      beforeCoverage,
      afterCoverage,
    });
    writeFileSync(SCORECARD_PATH, scorecard, "utf8");
    writeFileSync(
      join(dirname(SCORECARD_PATH), "ccpatio-3d-harvest-exceptions-2026-12-11.json"),
      JSON.stringify({ exceptions, hits }, null, 2),
      "utf8",
    );

    console.log(JSON.stringify({ summary, scorecardPath: SCORECARD_PATH }, null, 2));
    if (wooWriteAttempts > 0) process.exitCode = 1;
    if (!summary.ok) process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
    try {
      rmSync(scratchRoot, { recursive: true, force: true });
    } catch {
      /* best-effort TEMP cleanup */
    }
  }
}

function buildScorecard(input: {
  summary: Record<string, unknown>;
  hits: Hit[];
  exceptions: ExceptionRow[];
  beforeCoverage: {
    phase1_parents: number;
    phase1_with_hub_glb: number;
    phase2_parents: number;
    phase2_with_hub_glb: number;
  };
  afterCoverage: {
    phase1_parents: number;
    phase1_with_hub_glb: number;
    phase2_parents: number;
    phase2_with_hub_glb: number;
  };
}): string {
  const { beforeCoverage: b, afterCoverage: a, hits, exceptions, summary } = input;
  const harvested = hits.filter((h) => h.action === "harvested");
  const failed = hits.filter((h) =>
    [
      "exception",
      "skipped_normalize",
      "skipped_validate",
      "skipped_head",
      "skipped_download",
      "skipped_no_hub_sku",
      "skipped_no_listing",
      "skipped_no_model",
    ].includes(h.action),
  );
  const lines: string[] = [
    "# CC Patio 3D Reverse-Harvest Results",
    `Captured: ${new Date().toISOString()}`,
    `Mode: ${String(summary.mode)}`,
    "",
    "## Coverage (Woo parents → Hub `model_3d_glb_url`)",
    "",
    "| Phase | Parents | Before Hub GLB | After Hub GLB | Δ |",
    "|---|---:|---:|---:|---:|",
    `| Phase-1 (publish / 50) | ${b.phase1_parents} | ${b.phase1_with_hub_glb} | ${a.phase1_with_hub_glb} | ${a.phase1_with_hub_glb - b.phase1_with_hub_glb} |`,
    `| Phase-2 (draft / 42) | ${b.phase2_parents} | ${b.phase2_with_hub_glb} | ${a.phase2_with_hub_glb} | ${a.phase2_with_hub_glb - b.phase2_with_hub_glb} |`,
    "",
    "## Vault & verification",
    "",
    `- GLB vaulted + linked (harvested): **${harvested.length}**`,
    `- Would harvest (dry-run): **${Number(summary.wouldHarvest) || 0}**`,
    `- Skipped (Hub already valid): **${Number(summary.skippedHubValid) || 0}**`,
    `- Failed / skipped outliers: **${failed.length}**`,
    `- Woo GET calls: **${Number(summary.wooGetCalls) || 0}**`,
    `- Writes to www.ccpatio.com / Woo REST mutations: **0** (refused non-GET)`,
    `- Provenance tag: \`${PROVENANCE_TAG}\` (sku_mappings.attributes; product_assets has no 3D kind)`,
    `- Storage layout: \`cad-models/harvested/<SKU>/model.glb\` + \`source/\` + hash twin`,
    "",
    "## Harvested / linked",
    "",
    "| Woo ID | Hub SKU | Action | Bytes | Hub GLB |",
    "|---:|---|---|---:|---|",
  ];
  for (const h of hits.filter((x) =>
    ["harvested", "would_harvest", "skipped_hub_valid"].includes(x.action),
  )) {
    lines.push(
      `| ${h.wooId} | \`${h.hubSku || ""}\` | ${h.action} | ${h.glbByteSize ?? ""} | ${h.hubGlbUrl ? `\`${h.hubGlbUrl}\`` : ""} |`,
    );
  }
  lines.push("", "## Exceptions / outliers", "");
  if (exceptions.length === 0) {
    lines.push("_None_");
  } else {
    lines.push("| Woo ID | Hub SKU | Reason | Detail |", "|---:|---|---|---|");
    for (const e of exceptions) {
      lines.push(
        `| ${e.wooId} | \`${e.hubSku || ""}\` | ${e.reason} | ${String(e.detail || "").replace(/\|/g, "/").slice(0, 120)} |`,
      );
    }
  }
  lines.push(
    "",
    "## Confirmation",
    "",
    "- **0** `POST`/`PUT`/`DELETE` calls to WooCommerce / www.ccpatio.com",
    "- Hub Postgres connections closed via `sql.end()`",
    "- `%TEMP%` scratch directories removed on exit",
    "",
  );
  return lines.join("\n");
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
