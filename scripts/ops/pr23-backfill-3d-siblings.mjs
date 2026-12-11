/**
 * PR #23 — Hub-only sibling model_3d_glb_url backfill.
 * Dry-run default; --apply writes Hub Postgres only after HEAD 200 on source URL.
 * ZERO Woo writes. Always sql.end().
 *
 * Usage:
 *   node scripts/ops/pr23-backfill-3d-siblings.mjs
 *   node scripts/ops/pr23-backfill-3d-siblings.mjs --apply
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const APPLY = process.argv.includes("--apply");
const url = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const supabasePublic =
  (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "") ||
  "https://placeholder.supabase.co";

function harvestedPublicUrl(sku) {
  const clean = String(sku || "")
    .trim()
    .toUpperCase();
  return `${supabasePublic}/storage/v1/object/public/cad-models/harvested/${clean}/model.glb`;
}

function normalizeUrl(raw) {
  const t = String(raw ?? "").trim();
  return t.length > 0 ? t : null;
}

function wooKey(raw) {
  if (raw == null) return null;
  const t = String(raw).trim();
  if (!t || t === "0") return null;
  return t;
}

async function headOk(target) {
  try {
    const res = await fetch(target, { method: "HEAD", redirect: "follow" });
    if (res.ok) return true;
    // Some CDNs reject HEAD — fall back to ranged GET.
    const get = await fetch(target, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      redirect: "follow",
    });
    return get.ok || get.status === 206;
  } catch {
    return false;
  }
}

function planPatches(rows) {
  const byWoo = new Map();
  for (const row of rows) {
    const key = wooKey(row.woo_product_id);
    if (!key) continue;
    const list = byWoo.get(key) ?? [];
    list.push(row);
    byWoo.set(key, list);
  }

  const patches = [];
  for (const [wooProductId, members] of byWoo) {
    let sourceUrl = null;
    let sourceKind = "sibling";

    for (const m of members) {
      const u = normalizeUrl(m.model_3d_glb_url);
      if (u) {
        sourceUrl = u;
        sourceKind = "sibling";
        break;
      }
    }

    if (!sourceUrl) {
      for (const m of members) {
        const candidate = harvestedPublicUrl(m.global_sku);
        // Defer HEAD to apply loop — mark as vault candidate.
        sourceUrl = candidate;
        sourceKind = "vault";
        // Keep first SKU vault path; verify later.
        break;
      }
    }

    if (!sourceUrl) continue;

    // For vault-only groups we still need HEAD proof per candidate SKU.
    if (sourceKind === "vault") {
      // Will re-resolve below after verifying which vault URL works.
      for (const m of members) {
        if (normalizeUrl(m.model_3d_glb_url)) continue;
        patches.push({
          id: m.id,
          sku: m.global_sku,
          wooProductId,
          sourceUrl: harvestedPublicUrl(m.global_sku),
          sourceKind: "vault",
          isActive: m.is_active !== false,
          needsVaultResolve: true,
          members,
        });
      }
      continue;
    }

    for (const m of members) {
      if (normalizeUrl(m.model_3d_glb_url)) continue;
      patches.push({
        id: m.id,
        sku: m.global_sku,
        wooProductId,
        sourceUrl,
        sourceKind,
        isActive: m.is_active !== false,
        needsVaultResolve: false,
      });
    }
  }
  return patches;
}

const sql = postgres(url, {
  max: 1,
  prepare: false,
  connect_timeout: 20,
  idle_timeout: 20,
});

try {
  const before = await sql`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE coalesce(trim(model_3d_glb_url), '') <> '')::int AS with_glb,
      COUNT(*) FILTER (WHERE coalesce(trim(model_3d_glb_url), '') = '')::int AS without_glb
    FROM ecommerce_listings
  `;
  console.log("BEFORE:", JSON.stringify(before[0], null, 2));

  const rows = await sql`
    SELECT
      el.id,
      el.global_sku,
      sm.woo_product_id,
      el.model_3d_glb_url,
      el.is_active
    FROM ecommerce_listings el
    JOIN sku_mappings sm ON sm.global_sku = el.global_sku
    WHERE sm.woo_product_id IS NOT NULL
      AND trim(sm.woo_product_id::text) <> ''
      AND trim(sm.woo_product_id::text) <> '0'
    ORDER BY sm.woo_product_id, el.global_sku
  `;

  const planned = planPatches(rows);
  console.log(`Planned candidate patches: ${planned.length}`);

  // Collapse vault groups: find one verified vault URL per woo_product_id.
  const verifiedByWoo = new Map();
  const ready = [];

  for (const p of planned) {
    if (!p.needsVaultResolve) {
      if (!verifiedByWoo.has(p.wooProductId)) {
        const ok = await headOk(p.sourceUrl);
        if (!ok) {
          console.warn(`SKIP woo ${p.wooProductId}: sibling URL HEAD failed ${p.sourceUrl}`);
          verifiedByWoo.set(p.wooProductId, null);
          continue;
        }
        verifiedByWoo.set(p.wooProductId, p.sourceUrl);
      }
      const url = verifiedByWoo.get(p.wooProductId);
      if (!url) continue;
      ready.push({ ...p, sourceUrl: url });
      continue;
    }

    if (verifiedByWoo.has(p.wooProductId)) {
      const url = verifiedByWoo.get(p.wooProductId);
      if (!url) continue;
      ready.push({
        id: p.id,
        sku: p.sku,
        wooProductId: p.wooProductId,
        sourceUrl: url,
        sourceKind: "vault",
        isActive: p.isActive,
      });
      continue;
    }

    let found = null;
    for (const m of p.members) {
      const candidate = harvestedPublicUrl(m.global_sku);
      if (await headOk(candidate)) {
        found = candidate;
        break;
      }
    }
    verifiedByWoo.set(p.wooProductId, found);
    if (!found) {
      console.warn(`SKIP woo ${p.wooProductId}: no verified vault/sibling GLB`);
      continue;
    }
    ready.push({
      id: p.id,
      sku: p.sku,
      wooProductId: p.wooProductId,
      sourceUrl: found,
      sourceKind: "vault",
      isActive: p.isActive,
    });
  }

  // Deduplicate by id
  const byId = new Map();
  for (const r of ready) byId.set(r.id, r);
  const toApply = [...byId.values()].sort((a, b) => a.sku.localeCompare(b.sku));

  console.log(`Verified patches: ${toApply.length}`);
  console.log(
    "SAMPLE:",
    JSON.stringify(
      toApply.slice(0, 15).map((p) => ({
        sku: p.sku,
        woo: p.wooProductId,
        kind: p.sourceKind,
        active: p.isActive,
        url: p.sourceUrl,
      })),
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("DRY-RUN — pass --apply to write Hub Postgres.");
  } else {
    let updated = 0;
    await sql.begin(async (tx) => {
      for (const p of toApply) {
        const res = await tx`
          UPDATE ecommerce_listings
          SET
            model_3d_glb_url = ${p.sourceUrl},
            updated_at = NOW()
          WHERE id = ${p.id}::uuid
            AND coalesce(trim(model_3d_glb_url), '') = ''
          RETURNING id, global_sku
        `;
        if (res.length) updated += 1;
      }
    });
    console.log(`APPLIED: ${updated} rows`);
  }

  const after = await sql`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE coalesce(trim(model_3d_glb_url), '') <> '')::int AS with_glb,
      COUNT(*) FILTER (WHERE coalesce(trim(model_3d_glb_url), '') = '')::int AS without_glb
    FROM ecommerce_listings
  `;
  console.log("AFTER:", JSON.stringify(after[0], null, 2));
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        wooWrites: 0,
        verifiedPatches: toApply.length,
        before: before[0],
        after: after[0],
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
