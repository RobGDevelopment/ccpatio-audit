/**
 * GATE 3 — Mathematical .obj inventory + Dual-Gate rematch / Photo-Only.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/forensic-obj-rematch.ts
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/forensic-obj-rematch.ts --apply
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, basename, extname } from "node:path";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
  type SentinelWooConn,
} from "../../src/server/sentinel/wooReadonly";

const OUT = join(process.cwd(), "reports", "track1-v1815-final");
const LEGACY_OUT = join(process.cwd(), "reports", "track1-v1815-2026-12-13T21-13-02");
const APPLY = process.argv.includes("--apply");
const LIVE = "https://www.ccpatio.com";

type Meta = { id?: number; key: string; value: unknown };

type ObjStats = {
  source: string;
  url?: string;
  path?: string;
  bytes: number;
  vertexCount: number;
  faceCount: number;
  objects: string[];
  groups: string[];
  usemtl: string[];
  spanX: number;
  spanY: number;
  spanZ: number;
  footprintRatio: number; // min(spanX,spanZ)/max(spanX,spanZ)
  isSingleMaterialCad: boolean;
};

const FOCUS = {
  30390: {
    name: "Bravada Double Chaise",
    ratioMin: 0.62,
    ratioMax: 0.85,
    // Must be Bravada + double chaise — NOT swing/daybed/single/sofa.
    arch: /bravada.*double.*chaise|double.*bravada.*chaise/i,
    needMtl: ["Frame", "Cushion", "Pillow"],
    rejectHint: /single|swing|daybed|sofa|ottoman|club|loveseat|corner/i,
  },
  30438: {
    name: "Brooklyn Transitional Single Chaise",
    ratioMin: 0.4,
    ratioMax: 0.58,
    // Must be Brooklyn Transitional single — plain Brooklyn single is a different SKU family.
    arch: /brooklyn.*transitional.*single|transitional.*single.*brooklyn|brooklyn-transitional-single/i,
    needMtl: ["Frame", "Cushion", "Pillow"],
    rejectHint: /double|corner|sofa|ottoman/i,
  },
  27660: {
    name: "Bravada Armless Sofa",
    ratioMin: 0.82,
    ratioMax: 1.05,
    arch: /bravada.*armless.*sofa|armless.*bravada/i,
    needMtl: ["Frame", "Cushion", "Pillow"],
    rejectHint: /bench|daybed|chaise|swing|72-1|armless-sofa-72/i,
  },
  28191: {
    name: "Taylor Chair",
    ratioMin: 0.7,
    ratioMax: 1.15,
    // Require explicit 3-slat / horizontal-back naming — current plate-back dining chair is known-bad.
    arch: /taylor.*(3[- ]?slat|slat|horizontal)/i,
    needMtl: ["Frame", "Cushion"],
    rejectHint: /bench|plate|solid/i,
  },
  28316: {
    name: "Laylo Lounger",
    keep: true as const,
  },
} as const;

function parseObjText(text: string, source: string, meta: { url?: string; path?: string }): ObjStats {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  let vertexCount = 0;
  let faceCount = 0;
  const objects = new Set<string>();
  const groups = new Set<string>();
  const usemtl = new Set<string>();

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("v ")) {
      const parts = line.trim().split(/\s+/);
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        vertexCount += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    } else if (line.startsWith("f ")) {
      faceCount += 1;
    } else if (line.startsWith("o ")) {
      objects.add(line.slice(2).trim());
    } else if (line.startsWith("g ")) {
      groups.add(line.slice(2).trim());
    } else if (line.startsWith("usemtl ")) {
      usemtl.add(line.slice(7).trim());
    }
  }

  const spanX = Number.isFinite(maxX) ? maxX - minX : 0;
  const spanY = Number.isFinite(maxY) ? maxY - minY : 0;
  const spanZ = Number.isFinite(maxZ) ? maxZ - minZ : 0;
  const a = Math.min(spanX, spanZ);
  const b = Math.max(spanX, spanZ);
  const footprintRatio = b > 0 ? a / b : 0;
  const mtl = [...usemtl];
  const isSingleMaterialCad =
    mtl.length <= 1 ||
    mtl.every((m) => /^(default|material|material\.?\d*|lambert\d*|phong\d*|none)$/i.test(m));

  return {
    source,
    url: meta.url,
    path: meta.path,
    bytes: Buffer.byteLength(text, "utf8"),
    vertexCount,
    faceCount,
    objects: [...objects],
    groups: [...groups],
    usemtl: mtl,
    spanX,
    spanY,
    spanZ,
    footprintRatio,
    isSingleMaterialCad,
  };
}

async function fetchObj(url: string): Promise<ObjStats | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "CCPatio-Hub-Track1-ObjForensic/1.0" },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.includes("\nv ") && !text.startsWith("v ")) {
      // still try
    }
    return parseObjText(text, "remote", { url });
  } catch {
    return null;
  }
}

function walkLocalObjs(root: string): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (/node_modules|\.git|dist|\.next/i.test(name)) continue;
        stack.push(p);
      } else if (/\.obj$/i.test(name)) {
        out.push(p);
      }
    }
  }
  return out;
}

function parseLocalObj(path: string): ObjStats | null {
  try {
    const text = readFileSync(path, "utf8");
    return parseObjText(text, "local", { path });
  } catch {
    return null;
  }
}

async function listWpMediaObjs(conn: SentinelWooConn): Promise<
  Array<{ id: number; url: string; title: string; mime_type?: string }>
> {
  const found: Array<{ id: number; url: string; title: string; mime_type?: string }> = [];
  // Honest inventory: paginate ALL media pages and filter source_url / mime_type.
  // Do NOT rely on ?search=.obj (WP search misses extension-only attachments).
  let pagesScanned = 0;
  let rowsScanned = 0;
  let lastStatus = 0;
  // Prefer public media listing first (WC REST keys often cannot authorize wp/v2).
  // Fall back to Basic auth if public is blocked.
  const authModes: Array<"public" | "basic"> = ["public", "basic"];
  for (const mode of authModes) {
    pagesScanned = 0;
    rowsScanned = 0;
    found.length = 0;
    for (let page = 1; page <= 120; page += 1) {
      const url = `${conn.baseUrl}/wp-json/wp/v2/media?per_page=100&page=${page}&_fields=id,source_url,title,mime_type`;
      const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": "CCPatio-Hub-Track1-ObjForensic/1.0",
      };
      if (mode === "basic") headers.Authorization = conn.authHeader;
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(45_000),
      });
      lastStatus = res.status;
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
        break;
      }
      if (!res.ok) break;
      pagesScanned += 1;
      const rows = (await res.json()) as Array<{
        id: number;
        source_url?: string;
        title?: { rendered?: string };
        mime_type?: string;
      }>;
      if (!Array.isArray(rows) || rows.length === 0) break;
      rowsScanned += rows.length;
      for (const r of rows) {
        const u = String(r.source_url || "");
        const mime = String(r.mime_type || "");
        const title = String(r.title?.rendered || "");
        if (
          /\.obj($|\?)/i.test(u) ||
          /(?:^|\/)[^/?]+\.obj$/i.test(u) ||
          /model\/obj/i.test(mime)
        ) {
          found.push({ id: r.id, url: u, title, mime_type: mime });
        }
      }
      if (rows.length < 100) break;
    }
    if (pagesScanned > 0) {
      console.log(JSON.stringify({ wpMediaAuthMode: mode, lastStatus, pagesScanned }));
      break;
    }
  }
  if (pagesScanned === 0) {
    console.log(
      JSON.stringify({
        wpMediaAuthMode: "failed",
        lastStatus,
        note: "wp/v2/media pagination unavailable with public+WC basic; inventory falls back to product _w3d_model_url + Supabase",
      }),
    );
  }

  const seen = new Set<string>();
  const deduped = found.filter((f) => {
    if (!f.url || seen.has(f.url)) return false;
    seen.add(f.url);
    return true;
  });
  console.log(
    JSON.stringify({
      wpMediaPagesScanned: pagesScanned,
      wpMediaRowsScanned: rowsScanned,
      objHits: deduped.length,
    }),
  );
  return deduped;
}

function loadEnvLocal(): Record<string, string> {
  const envPath = join(process.cwd(), ".env.local");
  const out: Record<string, string> = {};
  if (!existsSync(envPath)) return out;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i.exec(line);
    if (!m) continue;
    let v = m[2] ?? "";
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

async function listSupabaseObjBuckets(): Promise<{
  available: boolean;
  reason?: string;
  buckets: Record<string, { counted: number; sample: string[]; error?: string }>;
}> {
  const env = loadEnvLocal();
  const url =
    env.NEXT_PUBLIC_SUPABASE_URL ||
    env.SUPABASE_URL ||
    env.SUPABASE_PROJECT_URL ||
    "";
  const key =
    env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_SECRET_KEY ||
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    env.SUPABASE_ANON_KEY ||
    "";
  const targets = ["cad-models", "finished"];
  if (!url || !key) {
    return {
      available: false,
      reason: "missing SUPABASE url/key in .env.local (read-only check)",
      buckets: Object.fromEntries(targets.map((b) => [b, { counted: 0, sample: [] }])),
    };
  }
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(url, key, { auth: { persistSession: false } });
  const buckets: Record<string, { counted: number; sample: string[]; error?: string }> = {};
  for (const bucket of targets) {
    try {
      let counted = 0;
      const sample: string[] = [];
      const stack: string[] = [""];
      const seen = new Set<string>();
      while (stack.length && counted < 5000) {
        const prefix = stack.pop()!;
        const { data, error } = await sb.storage.from(bucket).list(prefix || undefined, {
          limit: 100,
          offset: 0,
        });
        if (error) {
          buckets[bucket] = { counted: 0, sample: [], error: error.message };
          break;
        }
        for (const entry of data || []) {
          const path = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (seen.has(path)) continue;
          seen.add(path);
          const isFolder = !entry.id && !entry.metadata;
          if (isFolder) {
            stack.push(path);
            continue;
          }
          if (/\.obj$/i.test(entry.name) || /\.obj$/i.test(path)) {
            counted += 1;
            if (sample.length < 25) sample.push(path);
          }
        }
      }
      if (!buckets[bucket]) buckets[bucket] = { counted, sample };
    } catch (e) {
      buckets[bucket] = { counted: 0, sample: [], error: String(e).slice(0, 240) };
    }
  }
  return { available: true, buckets };
}

async function listAllProductW3d(conn: SentinelWooConn) {
  const products: Array<{ id: number; name: string; modelUrl: string; enabled: string }> = [];
  for (let page = 1; page <= 10; page += 1) {
    const { data, status } = await sentinelWooGetJson<
      Array<{ id: number; name: string; meta_data?: Meta[] }>
    >(conn, `/products?status=publish&per_page=50&page=${page}&_fields=id,name,meta_data`);
    if (status !== 200 || !Array.isArray(data) || data.length === 0) break;
    for (const p of data) {
      const meta = p.meta_data || [];
      const model = meta.find((m) => m.key === "_w3d_model_url");
      const enabled = meta.find((m) => m.key === "_w3d_enabled");
      if (model?.value) {
        products.push({
          id: p.id,
          name: p.name,
          modelUrl: String(model.value),
          enabled: String(enabled?.value || ""),
        });
      }
    }
    if (data.length < 50) break;
  }
  return products;
}

function usemtlParity(stats: ObjStats, need: readonly string[]): boolean {
  const set = new Set(stats.usemtl.map((s) => s.toLowerCase()));
  return need.every((n) => set.has(n.toLowerCase()));
}

function dualGate(
  stats: ObjStats,
  spec: {
    ratioMin: number;
    ratioMax: number;
    arch: RegExp;
    needMtl: readonly string[];
    rejectHint?: RegExp;
  },
  label: string,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (stats.isSingleMaterialCad) reasons.push("HARD_PROHIBIT: single-material CAD");
  if (stats.footprintRatio < spec.ratioMin || stats.footprintRatio > spec.ratioMax) {
    reasons.push(
      `ratio ${stats.footprintRatio.toFixed(3)} outside ${spec.ratioMin}-${spec.ratioMax}`,
    );
  }
  if (!usemtlParity(stats, spec.needMtl)) {
    reasons.push(`usemtl missing required ${spec.needMtl.join(",")}; has ${stats.usemtl.join(",")}`);
  }
  if (!spec.arch.test(label)) {
    reasons.push(`architecture name mismatch vs ${spec.arch}`);
  }
  if (spec.rejectHint && spec.rejectHint.test(label)) {
    reasons.push(`rejectHint matched ${spec.rejectHint}`);
  }
  return { ok: reasons.length === 0, reasons };
}

async function putMeta(
  conn: SentinelWooConn,
  id: number,
  meta: Meta[],
): Promise<{ status: number; body: string }> {
  const url = `${conn.baseUrl}/wp-json/wc/v3/products/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: conn.authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CCPatio-Hub-Track1-ObjForensic/1.0",
    },
    body: JSON.stringify({ meta_data: meta }),
    signal: AbortSignal.timeout(90_000),
  });
  return { status: res.status, body: (await res.text()).slice(0, 500) };
}

async function disableW3d(conn: SentinelWooConn, id: number) {
  const live = await sentinelWooGetJson<{ meta_data?: Meta[] }>(
    conn,
    `/products/${id}?_fields=id,meta_data`,
  );
  const row = (live.data?.meta_data || []).find((m) => m.key === "_w3d_enabled");
  if (!row?.id) throw new Error(`#${id} missing _w3d_enabled meta id`);
  const put = await putMeta(conn, id, [{ id: row.id, key: "_w3d_enabled", value: "no" }]);
  if (put.status < 200 || put.status >= 300) {
    throw new Error(`PUT disable #${id} failed ${put.status} ${put.body}`);
  }
  // Verify public HTML
  const html = await (await fetch(`${LIVE}/?p=${id}&nocache=${Date.now()}`)).text();
  const stageCount = (html.match(/w3d-viewer|w3d-gallery-viewer/gi) || []).length;
  const objReqs = (html.match(/\.obj/gi) || []).length;
  return { putStatus: put.status, stageCount, objHintCount: objReqs, enabledMetaId: row.id };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const backupPath = [
    join(OUT, "pre-track1-backup.json"),
    join(LEGACY_OUT, "pre-track1-backup.json"),
  ].find((p) => existsSync(p));
  if (!backupPath) {
    throw new Error("pre-track1-backup.json not found under track1-v1815-final or legacy report dir");
  }
  const backup = JSON.parse(readFileSync(backupPath, "utf8"));
  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL || "");

  console.log("Listing product _w3d_* …");
  const catalog = await listAllProductW3d(conn);
  console.log("Catalog products with model:", catalog.length);

  console.log("Listing WP media .obj (full pagination, no search=) …");
  const media = await listWpMediaObjs(conn);
  console.log("WP media .obj:", media.length);

  console.log("Listing Supabase cad-models / finished (read-only) …");
  const supabase = await listSupabaseObjBuckets();
  console.log(
    JSON.stringify({
      supabaseAvailable: supabase.available,
      reason: supabase.reason || null,
      cadModels: supabase.buckets["cad-models"]?.counted ?? 0,
      finished: supabase.buckets["finished"]?.counted ?? 0,
    }),
  );

  const localRoots = [
    join(process.cwd(), "Blender"),
    join(process.cwd(), "reports"),
  ];
  const localPaths = localRoots.flatMap(walkLocalObjs);
  console.log("Local .obj files:", localPaths.length);

  const inventory: ObjStats[] = [];
  const seenUrl = new Set<string>();

  // Current focus + donor live models
  const liveUrls = new Map<string, string>();
  for (const id of [30390, 30438, 27660, 28191, 28316, 27703, 8598, 27748, 9449]) {
    const p = backup.products[String(id)];
    const w3d = p?._snapshot?.w3dMetaFull || p?._snapshot?.w3dMeta || [];
    const model = w3d.find((m: Meta) => m.key === "_w3d_model_url")?.value;
    if (model) liveUrls.set(String(id), String(model));
  }
  for (const [id, url] of liveUrls) {
    if (seenUrl.has(url)) continue;
    seenUrl.add(url);
    console.log("Fetching live model", id, url);
    const st = await fetchObj(url);
    if (st) inventory.push({ ...st, source: `live-product-${id}` });
  }

  for (const m of media) {
    if (seenUrl.has(m.url)) continue;
    seenUrl.add(m.url);
    console.log("Fetching media", m.id, m.title);
    const st = await fetchObj(m.url);
    if (st) inventory.push({ ...st, source: `wp-media-${m.id}:${m.title}` });
  }

  for (const p of localPaths) {
    const st = parseLocalObj(p);
    if (st) inventory.push(st);
  }

  // Also parse unique catalog model URLs (capped)
  let catalogFetched = 0;
  for (const p of catalog) {
    if (!p.modelUrl || seenUrl.has(p.modelUrl)) continue;
    if (catalogFetched >= 60) break;
    if (!/\.obj($|\?)/i.test(p.modelUrl)) continue;
    seenUrl.add(p.modelUrl);
    catalogFetched += 1;
    const st = await fetchObj(p.modelUrl);
    if (st) inventory.push({ ...st, source: `catalog-${p.id}:${p.name}` });
  }

  writeFileSync(join(OUT, "obj-inventory.json"), JSON.stringify({ inventory, media, catalog }, null, 2));

  const decisions: Array<Record<string, unknown>> = [];

  // #28316 keep
  {
    const url = liveUrls.get("28316")!;
    const st = inventory.find((i) => i.url === url) || (await fetchObj(url));
    decisions.push({
      id: 28316,
      name: FOCUS[28316].name,
      action: "KEEP_3D_CAPTION",
      currentModel: url,
      stats: st
        ? {
            ratio: st.footprintRatio,
            usemtl: st.usemtl,
            verts: st.vertexCount,
            faces: st.faceCount,
          }
        : null,
      note: "Genuine Laylo no-risers geometry; caption + Molded Finish pill in Gate 5",
    });
  }

  for (const id of [30390, 30438, 27660, 28191] as const) {
    const spec = FOCUS[id];
    const currentUrl = liveUrls.get(String(id))!;
    const current = inventory.find((i) => i.url === currentUrl);
    const candidates: Array<{
      stats: ObjStats;
      label: string;
      gate: { ok: boolean; reasons: string[] };
    }> = [];

    for (const st of inventory) {
      const label = `${st.source} ${st.url || ""} ${st.path || ""} ${basename(st.path || st.url || "")}`;
      // Skip obvious wrong families early but still record dual-gate
      const gate = dualGate(st, spec, label);
      if (
        gate.ok ||
        (st.footprintRatio >= spec.ratioMin - 0.05 &&
          st.footprintRatio <= spec.ratioMax + 0.05 &&
          usemtlParity(st, spec.needMtl) &&
          !st.isSingleMaterialCad)
      ) {
        candidates.push({ stats: st, label, gate });
      }
    }

    // Also evaluate all inventory rows that match arch regex for reporting
    const archHits = inventory
      .map((st) => {
        const label = `${st.source} ${basename(st.path || st.url || "")}`;
        return { stats: st, label, gate: dualGate(st, spec, label) };
      })
      .filter((c) => spec.arch.test(c.label) || c.gate.ok)
      .slice(0, 40);

    const winners = [...candidates, ...archHits].filter((c) => c.gate.ok);
    // Prefer WP/www same-origin over local-only
    winners.sort((a, b) => {
      const as = a.stats.url?.includes("www.ccpatio.com") ? 0 : a.stats.url ? 1 : 2;
      const bs = b.stats.url?.includes("www.ccpatio.com") ? 0 : b.stats.url ? 1 : 2;
      return as - bs;
    });

    const winner = winners[0] || null;
    let action = "SWITCHED_PHOTO_ONLY";
    let mutation: Record<string, unknown> | null = null;

    if (winner && winner.stats.url && APPLY) {
      // Rematch via _w3d_model_url in-place
      const live = await sentinelWooGetJson<{ meta_data?: Meta[] }>(
        conn,
        `/products/${id}?_fields=id,meta_data`,
      );
      const row = (live.data?.meta_data || []).find((m) => m.key === "_w3d_model_url");
      if (!row?.id) throw new Error(`#${id} missing _w3d_model_url meta id`);
      if (winner.stats.url !== currentUrl) {
        const put = await putMeta(conn, id, [
          { id: row.id, key: "_w3d_model_url", value: winner.stats.url },
        ]);
        if (put.status < 200 || put.status >= 300) {
          throw new Error(`Rematch PUT #${id} failed ${put.status}`);
        }
        action = "RE_MATCHED_3D";
        mutation = { putStatus: put.status, newUrl: winner.stats.url, metaId: row.id };
      } else {
        action = "ALREADY_CORRECT_KEEP_3D";
      }
    } else if (winner && winner.stats.url && !APPLY) {
      action = "ELIGIBLE_REMATCH_DRYRUN";
      mutation = { wouldSetUrl: winner.stats.url };
    } else if (winner && !winner.stats.url) {
      // Local-only winner — need upload; for Track1 fail-closed to photo-only unless already on WP
      action = APPLY ? "SWITCHED_PHOTO_ONLY" : "LOCAL_ONLY_CANDIDATE_NO_WP_URL";
      if (APPLY) {
        mutation = await disableW3d(conn, id);
      } else {
        mutation = { localPath: winner.stats.path, note: "Would need WP Media upload first" };
      }
    } else if (APPLY) {
      mutation = await disableW3d(conn, id);
      action = "SWITCHED_PHOTO_ONLY";
    } else {
      action = "WOULD_SWITCH_PHOTO_ONLY";
    }

    decisions.push({
      id,
      name: spec.name,
      action,
      currentModel: currentUrl,
      currentStats: current
        ? {
            ratio: current.footprintRatio,
            usemtl: current.usemtl,
            verts: current.vertexCount,
            faces: current.faceCount,
            singleMat: current.isSingleMaterialCad,
          }
        : null,
      winner: winner
        ? {
            label: winner.label,
            url: winner.stats.url || null,
            path: winner.stats.path || null,
            ratio: winner.stats.footprintRatio,
            usemtl: winner.stats.usemtl,
            reasons: winner.gate.reasons,
          }
        : null,
      candidateCount: candidates.length,
      archHitCount: archHits.length,
      archHits: archHits.slice(0, 12).map((c) => ({
        label: c.label,
        ratio: c.stats.footprintRatio,
        usemtl: c.stats.usemtl,
        ok: c.gate.ok,
        reasons: c.gate.reasons,
        url: c.stats.url || null,
        path: c.stats.path || null,
      })),
      mutation,
    });
    console.log(JSON.stringify({ id, action, winner: winner?.label, ratio: winner?.stats.footprintRatio }));
  }

  writeFileSync(join(OUT, "gate3-obj-rematch.json"), JSON.stringify({ apply: APPLY, decisions }, null, 2));
  const truth = {
    generatedAt: new Date().toISOString(),
    apply: APPLY,
    wpMediaObjCount: media.length,
    wpMediaObjSample: media.slice(0, 40),
    supabase,
    localObjCount: localPaths.length,
    catalogModelCount: catalog.length,
    inventoryCount: inventory.length,
    dualGateDecisions: decisions.map((d) => ({
      id: d.id,
      name: d.name,
      action: d.action,
      winner: d.winner,
      currentStats: d.currentStats,
    })),
    note: "Read-only Dual-Gate inventory. WP media listed via full /wp/v2/media pagination (no search=.obj). Supabase cad-models/finished listed when .env.local keys present.",
  };
  writeFileSync(join(OUT, "obj-forensic-truth.json"), JSON.stringify(truth, null, 2));
  console.log(APPLY ? "GATE3_APPLY_OK" : "GATE3_DRYRUN_OK", join(OUT, "gate3-obj-rematch.json"));
  console.log("OBJ_FORENSIC_TRUTH", join(OUT, "obj-forensic-truth.json"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
