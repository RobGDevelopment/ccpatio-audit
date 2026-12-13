/**
 * MANDATORY pre-write backup of all 41 Buy Now parents (id, name, slug, status, images, meta_data).
 * Creds: Hub Postgres vendor_credentials.woocommerce_rest · host www.ccpatio.com · sql.end().
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/phaseAB-backup-41buynow.ts
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
} from "../../src/server/sentinel/wooReadonly";

const LIVE_HOST = "www.ccpatio.com";
const BUY_NOW_41: number[] = [
  27660, 9449, 30852, 27687, 27674, 27719, 30390, 9455, 28206, 30749, 27703,
  27650, 28276, 27630, 8598, 30439, 27748, 30438, 30777, 28147, 28325, 28316,
  27824, 27849, 27830, 27836, 30467, 27787, 27902, 27816, 27813, 30401, 28248,
  27862, 30453, 27796, 30812, 28335, 27948, 28191, 28326,
];

type WooProduct = {
  id: number;
  name: string;
  slug: string;
  status: string;
  images?: unknown[];
  meta_data?: Array<{ id?: number; key: string; value: unknown }>;
};

async function main() {
  const postgresUrl = process.env.POSTGRES_URL || process.env.DATABASE_URL || "";
  if (!postgresUrl) throw new Error("POSTGRES_URL required");
  const conn = await loadSentinelWooCredentialsFromHub(postgresUrl);
  if (conn.host !== LIVE_HOST) throw new Error(`REFUSED host ${conn.host}`);

  const products: WooProduct[] = [];
  for (const id of BUY_NOW_41) {
    const { data, status } = await sentinelWooGetJson<WooProduct>(
      conn,
      `/products/${id}?_fields=id,name,slug,status,images,meta_data`,
    );
    if (status !== 200 || !data?.id) {
      throw new Error(`GET /products/${id} failed status=${status}`);
    }
    products.push(data);
    console.log(`backed up #${id} ${data.name}`);
  }

  if (products.length !== 41) {
    throw new Error(`Backup count ${products.length} !== 41`);
  }

  const outDir = join(process.cwd(), "scripts", "audit", "_out");
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, "ccpatio-41buynow-pre-phaseAB-backup-2026-12-13.json");
  const payload = {
    generated_at: new Date().toISOString(),
    host: conn.host,
    count: products.length,
    product_ids: BUY_NOW_41,
    products,
  };
  const body = JSON.stringify(payload, null, 2);
  await writeFile(outPath, body, "utf8");
  const sha = createHash("sha256").update(body).digest("hex");
  console.log(
    JSON.stringify(
      {
        backup: outPath,
        count: products.length,
        assert_41: products.length === 41,
        sha256: sha,
        bytes: Buffer.byteLength(body),
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
