/**
 * Phase B — Surgical live Woo W3D restoration (Rob approved 2026-12-13).
 *
 * 1) Precondition: scripts/audit/_out/ccpatio-41buynow-pre-phaseAB-backup-2026-12-13.json exists (41).
 * 2) Restore PR #29 SKUs #30852 / #30777 / #28335 to Dec-11 _w3d_* from 50live backup.
 * 3) For remaining Buy Now parents: if live _w3d_model_url drifted from Dec-11 Yardi URL, restore it.
 * 4) Assert _ccpatio_3d_engine null/absent on all 41.
 * 5) PRESERVE PR #30 powder attachments #31059–#31069 (do NOT rewrite powder thumbs).
 * 6) Mutate ONLY specified _w3d_* / _ccpatio_3d_engine keys (never prices/variations/stock/galleries).
 *
 * Metallic data-w3d-hires is injected by PrimeView PHP (not in REST meta) → fixed by v1.8.13 Swatch Guard.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/phaseB-restore-w3d-and-swatches.ts --dry-run
 *   CONFIRM_LIVE_PHASE_B=ROB_APPROVED npx dotenv -e .env.local -- npx tsx scripts/audit/phaseB-restore-w3d-and-swatches.ts --apply
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
  type SentinelWooConn,
} from "../../src/server/sentinel/wooReadonly";

const LIVE_HOST = "www.ccpatio.com";
const BUY_NOW_41: number[] = [
  27660, 9449, 30852, 27687, 27674, 27719, 30390, 9455, 28206, 30749, 27703,
  27650, 28276, 27630, 8598, 30439, 27748, 30438, 30777, 28147, 28325, 28316,
  27824, 27849, 27830, 27836, 30467, 27787, 27902, 27816, 27813, 30401, 28248,
  27862, 30453, 27796, 30812, 28335, 27948, 28191, 28326,
];
const PR29 = [30852, 30777, 28335] as const;
const PR30_THUMBS = new Set([31059, 31061, 31063, 31065, 31067, 31069]);

const PRE_CUTOVER_50LIVE = join(
  process.env.USERPROFILE || process.env.HOME || "",
  "Downloads",
  "ccpatio-50live-precutover-backup-2026-12-11.json",
);

const BACKUP_PATH = join(
  process.cwd(),
  "scripts",
  "audit",
  "_out",
  "ccpatio-41buynow-pre-phaseAB-backup-2026-12-13.json",
);

const W3D_KEYS = [
  "_w3d_enabled",
  "_w3d_model_url",
  "_w3d_model_type",
  "_w3d_viewer_height",
  "_w3d_background",
  "_w3d_camera_position",
  "_w3d_swatch_material",
  "_w3d_frame_material",
  "_w3d_pillow_material",
  "_w3d_top_material",
  "_w3d_swatch_texture_scale",
  "_w3d_base_materials",
] as const;

type MetaRow = { id?: number; key: string; value: unknown };
type WooProduct = {
  id: number;
  name: string;
  sku?: string;
  slug?: string;
  status?: string;
  meta_data?: MetaRow[];
};

function metaMap(meta: MetaRow[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of meta || []) out[String(m.key)] = m.value;
  return out;
}

function pickW3d(meta: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (/^_?w3d_/i.test(k) || k === "_ccpatio_3d_engine") {
      out[k] = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
    }
  }
  return out;
}

function extractPreCutoverW3d(
  backup: {
    products?: Record<string, { product?: { meta_data?: MetaRow[] } }>;
  } | null,
): Map<number, Record<string, string>> {
  const map = new Map<number, Record<string, string>>();
  if (!backup?.products) return map;
  for (const [idStr, row] of Object.entries(backup.products)) {
    const id = Number(idStr);
    if (!Number.isFinite(id)) continue;
    map.set(id, pickW3d(metaMap(row.product?.meta_data)));
  }
  return map;
}

async function getProduct(conn: SentinelWooConn, id: number): Promise<WooProduct> {
  const { data, status } = await sentinelWooGetJson<WooProduct>(
    conn,
    `/products/${id}?_fields=id,name,sku,slug,status,meta_data`,
  );
  if (status !== 200 || !data?.id) throw new Error(`GET /products/${id} failed ${status}`);
  return data;
}

async function putProductMeta(
  conn: SentinelWooConn,
  id: number,
  metaUpdates: Array<{ key: string; value: string }>,
): Promise<{ status: number; ok: boolean; body: string }> {
  const url = `${conn.baseUrl}/wp-json/wc/v3/products/${id}`;
  const payload = { meta_data: metaUpdates };
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: conn.authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CCPatio-Hub-PhaseB/1.0",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  return { status: res.status, ok: res.ok, body: body.slice(0, 500) };
}

function buildPr29Restore(
  productId: number,
  pre: Record<string, string> | undefined,
): Array<{ key: string; value: string }> {
  // #30777 had zero w3d keys in Dec-11 backup → disable + clear hub finished URL.
  // #28335 Dec-11: enabled=no, empty model_url.
  // #30852 Dec-11: full Yardi state.
  const updates: Array<{ key: string; value: string }> = [];
  if (productId === 30777 && (!pre || Object.keys(pre).length === 0)) {
    updates.push(
      { key: "_w3d_enabled", value: "no" },
      { key: "_w3d_model_url", value: "" },
      { key: "_w3d_frame_material", value: "" },
      { key: "_w3d_swatch_material", value: "" },
      { key: "_w3d_top_material", value: "" },
      { key: "_w3d_pillow_material", value: "" },
      { key: "_w3d_swatch_texture_scale", value: "1" },
      { key: "_w3d_base_materials", value: "" },
    );
  } else {
    for (const key of W3D_KEYS) {
      if (pre && Object.prototype.hasOwnProperty.call(pre, key)) {
        updates.push({ key, value: pre[key] ?? "" });
      } else if (key === "_w3d_enabled") {
        updates.push({ key, value: "no" });
      } else if (key === "_w3d_model_url") {
        updates.push({ key, value: "" });
      }
    }
  }
  // Ensure engine stays null/empty (Phase C parked)
  updates.push({ key: "_ccpatio_3d_engine", value: "" });
  return updates;
}

function powderAttachmentsIntact(meta: Record<string, unknown>): {
  ok: boolean;
  found: number[];
} {
  const raw = meta._wapf_fieldgroup ?? meta._wapf_fieldgroups;
  const s = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
  const found = [...s.matchAll(/"attachment"\s*:\s*"?(\d+)"?/g)]
    .map((m) => Number(m[1]))
    .filter((n) => PR30_THUMBS.has(n));
  return { ok: found.length > 0 || !/Powder/i.test(s), found: [...new Set(found)] };
}

/** Compare model URLs by path only — ignore www vs apex host churn. */
function modelPathKey(url: string): string {
  const u = (url || "").trim();
  if (!u) return "";
  try {
    const parsed = new URL(u);
    return `${parsed.pathname}`.toLowerCase();
  } catch {
    return u.replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
  }
}

function isRealModelDrift(liveUrl: string, preUrl: string): boolean {
  const live = (liveUrl || "").trim();
  const pre = (preUrl || "").trim();
  if (!pre || !live) return false;
  if (modelPathKey(live) === modelPathKey(pre)) return false;
  // Only restore when live left Yardi uploads for Hub finished / other path.
  return true;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has("--apply");
  if (apply && process.env.CONFIRM_LIVE_PHASE_B !== "ROB_APPROVED") {
    console.error("REFUSED: --apply requires CONFIRM_LIVE_PHASE_B=ROB_APPROVED");
    process.exit(2);
  }

  // Assert mandatory backup exists
  try {
    await access(BACKUP_PATH);
  } catch {
    throw new Error(`Missing mandatory backup: ${BACKUP_PATH}`);
  }
  const backupJson = JSON.parse(await readFile(BACKUP_PATH, "utf8")) as {
    count?: number;
    products?: unknown[];
  };
  const backupCount = backupJson.count ?? backupJson.products?.length ?? 0;
  if (backupCount !== 41) {
    throw new Error(`Backup count ${backupCount} !== 41`);
  }

  const fifty = JSON.parse(await readFile(PRE_CUTOVER_50LIVE, "utf8")) as {
    products?: Record<string, { product?: { meta_data?: MetaRow[] } }>;
  };
  const preW3d = extractPreCutoverW3d(fifty);

  const conn = await loadSentinelWooCredentialsFromHub(
    process.env.POSTGRES_URL || process.env.DATABASE_URL || "",
  );
  if (conn.host !== LIVE_HOST) throw new Error(`REFUSED host ${conn.host}`);

  const plan: Array<{
    id: number;
    name: string;
    action: string;
    updates: Array<{ key: string; value: string }>;
    live: Record<string, string>;
    pre: Record<string, string>;
  }> = [];
  const verify: Array<Record<string, unknown>> = [];

  for (const id of BUY_NOW_41) {
    const p = await getProduct(conn, id);
    const meta = metaMap(p.meta_data);
    const live = pickW3d(meta);
    const pre = preW3d.get(id) || {};
    const powder = powderAttachmentsIntact(meta);

    const updates: Array<{ key: string; value: string }> = [];
    let action = "noop";

    if ((PR29 as readonly number[]).includes(id)) {
      action = "restore_pr29_dec11";
      updates.push(...buildPr29Restore(id, preW3d.get(id)));
    } else {
      // Drift restore: only when pathname differs (ignore www vs apex host).
      const preUrl = (pre._w3d_model_url || "").trim();
      const liveUrl = (live._w3d_model_url || "").trim();
      if (isRealModelDrift(liveUrl, preUrl)) {
        action = "restore_yardi_model_url";
        // Prefer canonical www host when restoring Dec-11 apex URLs.
        const restoreUrl = preUrl.replace(
          /^https?:\/\/ccpatio\.com\//i,
          "https://www.ccpatio.com/",
        );
        updates.push({ key: "_w3d_model_url", value: restoreUrl });
        if (
          pre._w3d_swatch_texture_scale &&
          pre._w3d_swatch_texture_scale !== live._w3d_swatch_texture_scale
        ) {
          updates.push({
            key: "_w3d_swatch_texture_scale",
            value: pre._w3d_swatch_texture_scale,
          });
        }
      }
      // Clear accidental engine promotion
      if (live._ccpatio_3d_engine && live._ccpatio_3d_engine !== "null") {
        action = action === "noop" ? "clear_3d_engine" : action;
        updates.push({ key: "_ccpatio_3d_engine", value: "" });
      }
    }

    if (updates.length) {
      plan.push({ id, name: p.name, action, updates, live, pre });
    }

    verify.push({
      id,
      name: p.name,
      action,
      live_enabled: live._w3d_enabled || null,
      live_model: live._w3d_model_url || null,
      pre_model: pre._w3d_model_url || null,
      engine: live._ccpatio_3d_engine || null,
      powderPr30Thumbs: powder.found,
      updateKeys: updates.map((u) => u.key),
    });
  }

  const outDir = join(process.cwd(), "scripts", "audit", "_out");
  await mkdir(outDir, { recursive: true });

  const results: unknown[] = [];
  if (apply) {
    for (const row of plan) {
      const { status, ok, body } = await putProductMeta(conn, row.id, row.updates);
      // Re-GET verify
      const after = await getProduct(conn, row.id);
      const afterMeta = pickW3d(metaMap(after.meta_data));
      results.push({
        id: row.id,
        name: row.name,
        action: row.action,
        putStatus: status,
        putOk: ok,
        putBody: body,
        after_enabled: afterMeta._w3d_enabled || null,
        after_model: afterMeta._w3d_model_url || null,
        after_engine: afterMeta._ccpatio_3d_engine || null,
        after_frame: afterMeta._w3d_frame_material || null,
        after_scale: afterMeta._w3d_swatch_texture_scale || null,
      });
      if (!ok) throw new Error(`PUT #${row.id} failed status=${status} body=${body}`);
      console.log(`UPDATED #${row.id} ${row.name} (${row.action}) keys=${row.updates.map((u) => u.key).join(",")}`);
    }
  }

  // Final scan assert engines null + PR29 disabled
  let engineViolations = 0;
  let pr29StillHub = 0;
  if (apply) {
    for (const id of BUY_NOW_41) {
      const p = await getProduct(conn, id);
      const w = pickW3d(metaMap(p.meta_data));
      if (w._ccpatio_3d_engine && w._ccpatio_3d_engine !== "null" && w._ccpatio_3d_engine !== "") {
        engineViolations += 1;
      }
      if ((PR29 as readonly number[]).includes(id)) {
        if (w._w3d_enabled === "yes") pr29StillHub += 1;
        if (/cad-models\/finished\//i.test(w._w3d_model_url || "")) pr29StillHub += 1;
      }
    }
  }

  const summary = {
    mode: apply ? "apply" : "dry-run",
    host: conn.host,
    scanned: BUY_NOW_41.length,
    plannedUpdates: plan.length,
    plannedIds: plan.map((p) => p.id),
    backupPath: BACKUP_PATH,
    backupCount,
    preservePr30Thumbs: [...PR30_THUMBS],
    engineViolations,
    pr29StillHub,
    results,
  };

  const reportPath = join(
    outDir,
    apply ? "phaseB-restore-apply.json" : "phaseB-restore-dry-run.json",
  );
  await writeFile(
    reportPath,
    JSON.stringify({ generated_at: new Date().toISOString(), summary, verify, plan }, null, 2),
    "utf8",
  );

  console.log(
    JSON.stringify(
      {
        ...summary,
        reportPath,
        sha16: createHash("sha256").update(JSON.stringify(summary)).digest("hex").slice(0, 16),
      },
      null,
      2,
    ),
  );

  if (apply && (engineViolations > 0 || pr29StillHub > 0)) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
