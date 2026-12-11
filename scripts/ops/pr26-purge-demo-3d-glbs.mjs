/**
 * PR #26 — Hub-only purge of WordPress plugin demo / placeholder .glb URLs.
 * Dry-run default; --apply NULLs model_3d_glb_url on demo rows.
 * GET-only audit of live www.ccpatio.com for enabled demo kebab _w3d_model_url.
 * ZERO Woo writes. Always sql.end().
 *
 * Usage:
 *   node scripts/ops/pr26-purge-demo-3d-glbs.mjs
 *   node scripts/ops/pr26-purge-demo-3d-glbs.mjs --apply
 */
import postgres from "postgres";
import dotenv from "dotenv";
import crypto from "node:crypto";

dotenv.config({ path: ".env.local" });

const APPLY = process.argv.includes("--apply");
const url = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const DEMO_FRAGMENTS = [
  "shish-kebab",
  "shish_kebab",
  "shishkebab",
  "/kebab.glb",
  "kebab.glb",
  "sample.glb",
  "demo.glb",
  "astronaut.glb",
  "damagedhelmet",
  "/plugins/woocommerce-product-3d",
  "/plugins/wp-3d-viewer",
  "/plugins/3d-product-configurator",
  "/plugins/product-3d-viewer",
  "w3d-demo",
  "w3d_sample",
  "model-viewer/assets/shopifymodels",
];

function classifyDemoGlbUrl(raw) {
  const u = String(raw ?? "").trim();
  if (!u) return { url: u, isDemo: false, reasons: [] };
  const lower = u.toLowerCase();
  const reasons = [];
  for (const frag of DEMO_FRAGMENTS) {
    if (lower.includes(frag.toLowerCase())) reasons.push(`url_fragment:${frag}`);
  }
  return { url: u, isDemo: reasons.length > 0, reasons };
}

function shouldPurge({ model3dGlbUrl, bytes }) {
  const urlClass = classifyDemoGlbUrl(model3dGlbUrl);
  const reasons = [...urlClass.reasons];
  if (bytes != null && Number.isFinite(bytes) && bytes > 0 && bytes < 2048) {
    reasons.push(`tiny_bytes:${bytes}`);
  }
  return { shouldNull: reasons.length > 0, reasons };
}

const sql = postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20 });

async function hashUrl(target) {
  try {
    const res = await fetch(target, { method: "GET", redirect: "follow" });
    if (!res.ok) return { ok: false, status: res.status };
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      ok: true,
      bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function auditLiveWooDemo() {
  const key =
    process.env.WOOCOMMERCE_CONSUMER_KEY || process.env.WC_CONSUMER_KEY;
  const secret =
    process.env.WOOCOMMERCE_CONSUMER_SECRET || process.env.WC_CONSUMER_SECRET;
  const base = (
    process.env.WOOCOMMERCE_URL ||
    process.env.WC_URL ||
    "https://www.ccpatio.com"
  ).replace(/\/$/, "");
  if (!key || !secret) {
    return { scanned: 0, enabledDemo: [], skipped: "missing_creds" };
  }
  const auth = Buffer.from(`${key}:${secret}`).toString("base64");
  const enabledDemo = [];
  let page = 1;
  let scanned = 0;
  while (page <= 20) {
    const res = await fetch(
      `${base}/wp-json/wc/v3/products?status=publish&per_page=50&page=${page}&_fields=id,name,sku,meta_data`,
      {
        method: "GET",
        headers: { Authorization: `Basic ${auth}`, Accept: "application/json" },
      },
    );
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const p of rows) {
      scanned++;
      const meta = Array.isArray(p.meta_data) ? p.meta_data : [];
      const model = meta.find((m) => m.key === "_w3d_model_url");
      const enabled = meta.find((m) => m.key === "_w3d_enabled");
      const en = String(enabled?.value ?? "");
      const modelUrl = String(model?.value ?? "");
      const demo = classifyDemoGlbUrl(modelUrl);
      if (
        (en === "yes" || en === "1") &&
        (demo.isDemo || /plugins\//i.test(modelUrl))
      ) {
        enabledDemo.push({
          id: p.id,
          name: p.name,
          sku: p.sku,
          enabled: en,
          model: modelUrl,
          reasons: demo.reasons,
        });
      }
    }
    page++;
  }
  return { scanned, enabledDemo };
}

async function main() {
  const report = {
    mode: APPLY ? "apply" : "dry_run",
    examined: 0,
    wouldPurge: 0,
    purged: 0,
    purgeRows: [],
    liveWoo: null,
    wooWrites: 0,
  };
  try {
    const rows = await sql`
      SELECT id, global_sku, model_3d_glb_url, model_3d_file_size
      FROM ecommerce_listings
      WHERE model_3d_glb_url IS NOT NULL AND btrim(model_3d_glb_url) <> ''
    `;
    report.examined = rows.length;

    for (const row of rows) {
      const decision = shouldPurge({
        model3dGlbUrl: row.model_3d_glb_url,
        bytes: row.model_3d_file_size,
      });
      if (!decision.shouldNull) continue;
      report.wouldPurge++;
      report.purgeRows.push({
        id: row.id,
        sku: row.global_sku,
        url: row.model_3d_glb_url,
        reasons: decision.reasons,
      });
      if (APPLY) {
        await sql`
          UPDATE ecommerce_listings
          SET model_3d_glb_url = NULL,
              model_3d_file_size = NULL,
              model_3d_updated_at = NOW(),
              updated_at = NOW()
          WHERE id = ${row.id}
        `;
        report.purged++;
      }
    }

    // Forensic: hash Bravada Armless harvested GLB for attestation
    const brv = rows.find((r) =>
      String(r.global_sku).toUpperCase().includes("FIN-BRV-ARM-SOF"),
    );
    if (brv?.model_3d_glb_url) {
      report.bravadaSample = {
        sku: brv.global_sku,
        url: brv.model_3d_glb_url,
        hash: await hashUrl(brv.model_3d_glb_url),
      };
    }

    report.liveWoo = await auditLiveWooDemo();
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await sql.end();
  }
}

main().catch(async (e) => {
  console.error(e);
  try {
    await sql.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
