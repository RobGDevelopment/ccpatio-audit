/**
 * Wave 5 Part 1 — read-only forensics (P1 table inputs, #30925, order #30392, DDL pre-check).
 * Usage (from worktree with .env.local): npx tsx scripts/ops/wave5-part1-forensics.ts
 */
import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "@/server/db/client";
import { resolveWooRestConfig } from "@/server/woocommerce/woo-rest-client";

const watchdog = setTimeout(() => {
  console.error("watchdog 90s");
  process.exit(124);
}, 90_000);
watchdog.unref();

async function wooGet(path: string): Promise<{ status: number; json: any }> {
  delete process.env.WOOCOMMERCE_URL;
  delete process.env.WOOCOMMERCE_CONSUMER_KEY;
  delete process.env.WOOCOMMERCE_CONSUMER_SECRET;
  const cfg = await resolveWooRestConfig();
  if (!cfg) throw new Error("Woo REST credentials missing (hub DB + env)");
  const auth = "Basic " + Buffer.from(`${cfg.consumerKey}:${cfg.consumerSecret}`).toString("base64");
  const res = await fetch(`${cfg.baseUrl}/wp-json/wc/v3${path}`, {
    headers: { Authorization: auth, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, json: await res.json() };
}

async function main() {
  const db = getDb();
  await db.execute(sql`set default_transaction_read_only = on`);

  const parent = (await wooGet("/products/30795")).json;
  const variation = await wooGet("/products/30795/variations/30925");
  const order30392 = await wooGet("/orders/30392");
  const maxOrder = await wooGet("/orders?orderby=id&order=desc&per_page=1");
  const maxProduct = await wooGet("/products?orderby=id&order=desc&per_page=1&status=any");

  const listings = (await db.execute(sql`
    SELECT global_sku, woo_sku, product_name, aluminum_msrp, sale_price, variation_kind, archived_at
    FROM ecommerce_listings
    WHERE global_sku ILIKE 'FIN-CAB-MIS-12X24%'
       OR woo_sku ILIKE 'FIN-CAB-MIS-12X24%'
    ORDER BY global_sku
  `)) as unknown as Array<Record<string, unknown>>;

  const dekton = (await db.execute(sql`
    SELECT global_sku, is_active, katana_matched_sku, item_type, category
    FROM sku_mappings
    WHERE upper(global_sku) IN ('DKT-ALDEM','DKT-AURA','DKT-NILIUM','DKT-LUMINA','DKT-EDORA','DKT-STRATO')
    ORDER BY global_sku
  `)) as unknown as Array<Record<string, unknown>>;

  const fabricSkus = (await db.execute(sql`
    SELECT global_sku, is_active, katana_matched_sku, item_type FROM sku_mappings
    WHERE upper(global_sku) IN ('FAB-CRU-ASH','FAB-DUM-STU','FAB-POS-SAP','FAB-SNO-CAP')
       OR upper(global_sku) LIKE 'FAB-CRU%'
       OR upper(global_sku) LIKE 'FAB-DUM%'
       OR upper(global_sku) LIKE 'FAB-POS%'
       OR upper(global_sku) LIKE 'FAB-SNO%'
    ORDER BY global_sku LIMIT 40
  `)) as unknown as Array<Record<string, unknown>>;

  const punch: unknown[] = [];
  for (const id of [27687, 28049]) {
    const p = await wooGet(`/products/${id}`);
    const vars = await wooGet(`/products/${id}/variations?per_page=100`);
    punch.push({
      id,
      name: p.json?.name,
      sku: p.json?.sku,
      type: p.json?.type,
      default_attributes: p.json?.default_attributes,
      attributes: (p.json?.attributes || []).map((a: any) => ({
        id: a.id,
        name: a.name,
        slug: a.slug,
        options: a.options,
        variation: a.variation,
      })),
      variations: (vars.json || []).map((v: any) => ({
        id: v.id,
        sku: v.sku,
        price: v.price,
        purchasable: v.purchasable,
        attrs: v.attributes,
      })),
    });
  }

  const cat = await wooGet("/products?category=626&per_page=100&type=variable&status=publish");
  const withDefaults = (cat.json || [])
    .filter((p: any) => Array.isArray(p.default_attributes) && p.default_attributes.length > 0)
    .map((p: any) => ({ id: p.id, name: p.name, sku: p.sku, default_attributes: p.default_attributes }));

  const sourceCol = (await db.execute(sql`
    SELECT data_type, udt_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='incoming_webhooks' AND column_name='source'
  `)) as unknown as Array<Record<string, unknown>>;

  const enumLabels = (await db.execute(sql`
    SELECT e.enumlabel
    FROM pg_type t JOIN pg_enum e ON t.oid = e.enumtypid
    WHERE t.typname = (
      SELECT udt_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='incoming_webhooks' AND column_name='source'
    )
    ORDER BY e.enumsortorder
  `)) as unknown as Array<Record<string, unknown>>;

  const ledgerTriage = (await db.execute(sql`
    SELECT reason, count(*)::int AS n FROM ledger_triage GROUP BY reason ORDER BY reason
  `)) as unknown as Array<Record<string, unknown>>;

  const cats = parent.categories || [];
  const report = {
    variation30925: {
      parentId: parent.id,
      parentTitle: parent.name,
      parentSku: parent.sku,
      in626: cats.some((c: any) => Number(c.id) === 626 || c.slug === "online-product"),
      categories: cats,
      variationHttp: variation.status,
      variation: {
        id: variation.json?.id,
        sku: variation.json?.sku,
        price: variation.json?.price,
        regular_price: variation.json?.regular_price,
        sale_price: variation.json?.sale_price,
        purchasable: variation.json?.purchasable,
        status: variation.json?.status,
        stock_status: variation.json?.stock_status,
        attributes: variation.json?.attributes,
      },
    },
    hubListings: listings,
    dekton,
    fabricSkus,
    order30392: {
      http: order30392.status,
      status: order30392.json?.status,
      total: order30392.json?.total,
      date: order30392.json?.date_created_gmt,
    },
    maxIds: {
      maxOrderId: maxOrder.json?.[0]?.id ?? null,
      maxProductId: maxProduct.json?.[0]?.id ?? null,
    },
    punch27687_28049: punch,
    cat626WithDefaultAttributes: withDefaults,
    ddl: { sourceCol, enumLabels, ledgerTriage },
  };

  const outPath = `${process.env.TEMP}/ccpatio-wave5-forensics/part1-report.json`;
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        saved: outPath,
        parentId: parent.id,
        parentSku: parent.sku,
        in626: report.variation30925.in626,
        varSku: variation.json?.sku,
        varPrice: variation.json?.price,
        varRegular: variation.json?.regular_price,
        varPurchasable: variation.json?.purchasable,
        listings,
        dekton,
        fabricSkus,
        order30392: report.order30392,
        maxIds: report.maxIds,
        defaultsCount: withDefaults.length,
        withDefaults,
        sourceCol,
        cloverInEnum: enumLabels.some((r) => r.enumlabel === "clover"),
        enumLabels: enumLabels.map((r) => r.enumlabel),
        ledgerTriage,
      },
      null,
      2,
    ),
  );

  await closeDb();
  process.exit(0);
}

main().catch(async (error) => {
  console.error(error);
  try {
    await closeDb();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
