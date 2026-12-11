/**
 * PR #18 Hub DB: Fly Table $500 + assign to Bravada sofa families;
 * bump any priceOverride 480 → 500; ensure chaise Arms/Casters/Ironwood/Headrest.
 * WRITE script — run intentionally after merge. Always awaits sql.end().
 */
import postgres from "postgres";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const FLY = "FIN-OCN-TAB-34X12";
const ARMS = "FIN-ESY-MIS-ARMS";
const CASTERS = "FIN-ESY-CHS";
const IRONWOOD = "ADDON-IRONWOOD-UPGRADE";
const HEADREST = "ADDON-HEADREST-FABRIC";

const FLY_FAMILY_RE =
  /^(FIN-BRV-(SOF|ARM-SOF|LOV-SOF|COR-SOF)-|FIN-BRV-LOV-)/i;
const CHAISE_RE =
  /(SGL-CHS|DOU-CHS|TRA-.*CHS|SINGLE CHAISE|DOUBLE CHAISE|TRANSITIONAL.*CHAISE)/i;

function upsertAddon(list, addonSku, priceOverride) {
  const out = Array.isArray(list) ? [...list] : [];
  const idx = out.findIndex(
    (a) => String(a?.addonSku ?? "").toUpperCase() === addonSku.toUpperCase(),
  );
  const entry = {
    addonSku,
    enabled: true,
    priceOverride: priceOverride ?? null,
  };
  if (idx >= 0) {
    out[idx] = {
      ...out[idx],
      ...entry,
      priceOverride:
        priceOverride != null ? priceOverride : out[idx].priceOverride ?? null,
    };
  } else {
    out.push(entry);
  }
  return out;
}

function bumpFlyPrice(list) {
  return (Array.isArray(list) ? list : []).map((a) => {
    if (String(a?.addonSku ?? "").toUpperCase() !== FLY) return a;
    const po = a.priceOverride;
    if (po === 480 || po === "480" || Number(po) === 480) {
      return { ...a, enabled: true, priceOverride: 500 };
    }
    if (po == null) return { ...a, enabled: true, priceOverride: 500 };
    return { ...a, enabled: a.enabled !== false, priceOverride: Number(po) === 480 ? 500 : po };
  });
}

const sql = postgres(process.env.POSTGRES_URL, {
  max: 1,
  prepare: false,
  idle_timeout: 5,
  connect_timeout: 15,
});

try {
  const rows = await sql`
    SELECT id, global_sku, product_name, assigned_addons
    FROM ecommerce_listings
    WHERE archived_at IS NULL
      AND (
        global_sku ILIKE 'FIN-BRV-%'
        OR global_sku ILIKE 'FIN-OCN-%CHS%'
        OR global_sku ILIKE 'FIN-BRK-%CHS%'
        OR product_name ILIKE '%chaise%'
        OR assigned_addons::text ILIKE '%FIN-OCN-TAB-34X12%'
        OR assigned_addons::text ILIKE '%480%'
      )
  `;

  let updated = 0;
  for (const r of rows) {
    let next = bumpFlyPrice(r.assigned_addons);
    const sku = r.global_sku;
    const name = r.product_name ?? "";

    if (FLY_FAMILY_RE.test(sku) || /bravada (sofa|loveseat|armless sofa|corner sofa)/i.test(name)) {
      next = upsertAddon(next, FLY, 500);
    }
    if (CHAISE_RE.test(sku) || /chaise/i.test(name)) {
      next = upsertAddon(next, ARMS, 200);
      next = upsertAddon(next, CASTERS, 200);
      next = upsertAddon(next, IRONWOOD, 200);
      next = upsertAddon(next, HEADREST, 0);
    }

    const before = JSON.stringify(r.assigned_addons ?? []);
    const after = JSON.stringify(next);
    if (before === after) continue;

    await sql`
      UPDATE ecommerce_listings
      SET assigned_addons = ${sql.json(next)}, updated_at = NOW()
      WHERE id = ${r.id}
    `;
    updated += 1;
    console.log("UPDATED", sku);
  }
  console.log("DONE updated=", updated, "scanned=", rows.length);
} finally {
  await sql.end();
}
