/**
 * Rollback Track 1 mutations (stock + _w3d_* meta) from pre-track1-backup.json.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-track1.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-track1.ts --product=30749 --dry-run
 *   CONFIRM_TRACK1_ROLLBACK=YES npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-track1.ts --apply
 *   CONFIRM_TRACK1_ROLLBACK=YES npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-track1.ts --product=30749 --apply
 */
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
  type SentinelWooConn,
} from "../../src/server/sentinel/wooReadonly";

const FOCUS_DEFAULT = [30749, 28147, 28191, 30390, 30438, 27660, 28316, 27687, 27674];

type Meta = { id?: number; key: string; value: unknown };

function findBackupPath(): string {
  const reports = join(process.cwd(), "reports");
  const dirs = readdirSync(reports)
    .filter((d) => d.startsWith("track1-v1815-"))
    .sort()
    .reverse();
  for (const d of dirs) {
    const p = join(reports, d, "pre-track1-backup.json");
    if (existsSync(p)) return p;
  }
  throw new Error("pre-track1-backup.json not found under reports/track1-v1815-*");
}

async function putProduct(
  conn: SentinelWooConn,
  id: number,
  body: Record<string, unknown>,
): Promise<{ status: number; body: string }> {
  const url = `${conn.baseUrl}/wp-json/wc/v3/products/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: conn.authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CCPatio-Hub-Track1Rollback/1.0",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  return { status: res.status, body: (await res.text()).slice(0, 500) };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dryRun = !apply;
  const productArg = process.argv.find((a) => a.startsWith("--product="));
  const onlyId = productArg ? Number(productArg.split("=")[1]) : null;

  if (apply && process.env.CONFIRM_TRACK1_ROLLBACK !== "YES" && onlyId == null) {
    throw new Error(
      "Refuse full apply without CONFIRM_TRACK1_ROLLBACK=YES (single --product= ok with --apply)",
    );
  }

  const backupPath = findBackupPath();
  const backup = JSON.parse(readFileSync(backupPath, "utf8")) as {
    products: Record<
      string,
      {
        manage_stock?: boolean;
        stock_status?: string;
        _snapshot?: { w3dMetaFull?: Meta[]; w3dMeta?: Meta[] };
        meta_data?: Meta[];
      }
    >;
  };

  const ids = onlyId != null ? [onlyId] : FOCUS_DEFAULT;
  for (const id of ids) {
    if (!backup.products[String(id)]) {
      throw new Error(`Backup missing product #${id}`);
    }
  }

  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL || "");
  const results: Array<Record<string, unknown>> = [];

  for (const id of ids) {
    const snap = backup.products[String(id)]!;
    const live = await sentinelWooGetJson<{
      id: number;
      name?: string;
      manage_stock?: boolean;
      stock_status?: string;
      meta_data?: Meta[];
    }>(conn, `/products/${id}?_fields=id,name,manage_stock,stock_status,meta_data`);
    if (live.status !== 200 || !live.data?.id) {
      throw new Error(`Live GET #${id} failed status=${live.status}`);
    }

    const w3dBackup =
      snap._snapshot?.w3dMetaFull ||
      snap._snapshot?.w3dMeta ||
      (snap.meta_data || []).filter((m) => String(m.key || "").startsWith("_w3d_"));

    const liveMeta = live.data.meta_data || [];
    const metaPayload: Meta[] = [];
    for (const row of w3dBackup) {
      const liveRow = liveMeta.find((m) => m.key === row.key);
      if (!liveRow?.id) {
        results.push({
          productId: id,
          error: `missing live meta id for ${row.key}`,
        });
        continue;
      }
      metaPayload.push({ id: liveRow.id, key: row.key, value: row.value });
    }

    const payload: Record<string, unknown> = {
      manage_stock: snap.manage_stock === true,
      stock_status: snap.stock_status || "instock",
    };
    if (metaPayload.length) payload.meta_data = metaPayload;

    const plan = {
      productId: id,
      name: live.data.name,
      dryRun,
      restoreStock: {
        manage_stock: payload.manage_stock,
        stock_status: payload.stock_status,
      },
      liveStock: {
        manage_stock: live.data.manage_stock,
        stock_status: live.data.stock_status,
      },
      w3dMetaRestoreCount: metaPayload.length,
      w3dKeys: metaPayload.map((m) => m.key),
    };

    if (dryRun) {
      results.push({ ...plan, status: "dry-run" });
      console.log(JSON.stringify({ ...plan, status: "dry-run" }));
      continue;
    }

    const put = await putProduct(conn, id, payload);
    results.push({ ...plan, putStatus: put.status, putBody: put.body });
    console.log(JSON.stringify({ ...plan, putStatus: put.status }));
    if (put.status < 200 || put.status >= 300) {
      throw new Error(`PUT #${id} failed status=${put.status} body=${put.body}`);
    }
  }

  const outDir = join(backupPath, "..");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `rollback-track1-${dryRun ? "dryrun" : "apply"}-${Date.now()}.json`);
  writeFileSync(outPath, JSON.stringify({ backupPath, results }, null, 2));
  console.log(dryRun ? "ROLLBACK_DRYRUN_OK" : "ROLLBACK_APPLY_OK", outPath);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
