/**
 * Rollback _wapf_fieldgroup for the 45 Phase-2 target products from
 * reports/hub-woo-swatch-parity-YYYY/wapf-fieldgroup-readonly-backup.json.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-wapf-45.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-wapf-45.ts --product=27630
 *   CONFIRM_WAPF_ROLLBACK=YES npx dotenv -e .env.local -- npx tsx scripts/ops/rollback-wapf-45.ts --apply
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
  type SentinelWooConn,
} from "../../src/server/sentinel/wooReadonly";

const TARGET_PRODUCT_IDS: number[] = [
  30852, 30777, 30749, 30812, 30467, 30439, 30453, 30438, 30401, 30390, 28276,
  28248, 28288, 28262, 28206, 28227, 28202, 28191, 27948, 28147, 27902, 27945,
  27862, 27927, 27830, 27849, 27836, 27824, 27816, 27813, 27796, 27787, 27767,
  27754, 27748, 27719, 27703, 27660, 27687, 27674, 27650, 27630, 9455, 9449,
  8598,
];

const EXCLUDED = new Set([28326, 28316, 28325, 28335, 28337, 29163, 28305]);

function findBackupPath(): string {
  const reports = join(process.cwd(), "reports");
  const dirs = readdirSync(reports)
    .filter((d) => d.startsWith("hub-woo-swatch-parity-20"))
    .sort()
    .reverse();
  for (const d of dirs) {
    const p = join(reports, d, "wapf-fieldgroup-readonly-backup.json");
    if (existsSync(p)) return p;
  }
  throw new Error("wapf-fieldgroup-readonly-backup.json not found under reports/");
}

type MetaRow = { id?: number; key: string; value: unknown };

async function getProduct(conn: SentinelWooConn, id: number) {
  const { data, status } = await sentinelWooGetJson<{
    id: number;
    name?: string;
    meta_data?: MetaRow[];
  }>(conn, `/products/${id}?_fields=id,name,meta_data`);
  if (status !== 200 || !data?.id) throw new Error(`GET ${id} failed status ${status}`);
  return data;
}

async function putWapf(
  conn: SentinelWooConn,
  id: number,
  metaId: number,
  value: unknown,
): Promise<{ status: number; body: string }> {
  const url = `${conn.baseUrl}/wp-json/wc/v3/products/${id}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: conn.authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CCPatio-Hub-WapfRollback/1.0",
    },
    body: JSON.stringify({
      meta_data: [{ id: metaId, key: "_wapf_fieldgroup", value }],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  return { status: res.status, body: (await res.text()).slice(0, 400) };
}

function fieldChoiceFingerprint(group: unknown): {
  fields: number;
  choices: number;
  slugs: string[];
} {
  const g = group as {
    fields?: Array<{ options?: { choices?: Array<{ slug?: string }> } }>;
  };
  const fields = Array.isArray(g?.fields) ? g.fields! : [];
  const slugs: string[] = [];
  let choices = 0;
  for (const f of fields) {
    for (const c of f.options?.choices || []) {
      choices += 1;
      if (c.slug) slugs.push(String(c.slug));
    }
  }
  return { fields: fields.length, choices, slugs: slugs.sort() };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dryRun = !apply;
  const productArg = process.argv.find((a) => a.startsWith("--product="));
  const onlyId = productArg ? Number(productArg.split("=")[1]) : null;

  if (apply && process.env.CONFIRM_WAPF_ROLLBACK !== "YES" && onlyId == null) {
    throw new Error(
      "Refuse full apply without CONFIRM_WAPF_ROLLBACK=YES (single --product= ok)",
    );
  }

  const backupPath = findBackupPath();
  const backup = JSON.parse(readFileSync(backupPath, "utf8")) as Record<string, unknown>;
  const ids = onlyId != null ? [onlyId] : TARGET_PRODUCT_IDS;

  for (const id of ids) {
    if (EXCLUDED.has(id)) throw new Error(`Refusing excluded product #${id}`);
    if (!TARGET_PRODUCT_IDS.includes(id)) {
      throw new Error(`#${id} is not in the 45-target list`);
    }
    if (!backup[String(id)]) throw new Error(`Backup missing product #${id}`);
  }

  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL || "");
  const results: Array<Record<string, unknown>> = [];

  for (const id of ids) {
    const value = backup[String(id)];
    const live = await getProduct(conn, id);
    const wapfRows = (live.meta_data || []).filter((m) => m.key === "_wapf_fieldgroup");
    const metaId = wapfRows[0]?.id;
    const fpBackup = fieldChoiceFingerprint(value);
    const liveValue =
      typeof wapfRows[0]?.value === "string"
        ? JSON.parse(String(wapfRows[0].value))
        : wapfRows[0]?.value;
    const fpLive = fieldChoiceFingerprint(liveValue);
    const valid =
      typeof metaId === "number" &&
      wapfRows.length === 1 &&
      fpBackup.fields > 0 &&
      fpBackup.choices > 0;
    const payload: Record<string, unknown> = {
      productId: id,
      name: live.name,
      metaId,
      wapfRowCount: wapfRows.length,
      fpBackup,
      fpLive,
      valid,
    };
    if (!valid) {
      results.push({ ...payload, error: "invalid restoration payload" });
      continue;
    }
    if (dryRun) {
      results.push({ ...payload, mode: "dry-run", wouldPut: true });
      continue;
    }
    const put = await putWapf(conn, id, metaId as number, value);
    results.push({ ...payload, mode: "apply", putStatus: put.status, putBody: put.body });
    if (put.status !== 200) {
      writeFileSync(
        join(process.cwd(), "reports", "hub-woo-swatch-parity-work", "rollback-abort.json"),
        JSON.stringify({ abortedAt: id, results }, null, 2),
      );
      throw new Error(`PUT #${id} failed status ${put.status}`);
    }
  }

  const outDir = join(process.cwd(), "reports", "hub-woo-swatch-parity-work");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(
    outDir,
    `rollback-wapf-45-${dryRun ? "dry-run" : "apply"}${onlyId != null ? `-${onlyId}` : ""}.json`,
  );
  const summary = {
    backupPath,
    mode: apply ? "apply" : "dry-run",
    onlyId,
    count: results.length,
    validCount: results.filter((r) => r.valid).length,
    results,
  };
  writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.validCount !== summary.count) process.exit(2);
  console.log(`ROLLBACK ${summary.mode.toUpperCase()} OK ${summary.validCount}/${summary.count}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
