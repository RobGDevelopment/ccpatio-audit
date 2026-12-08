/**
 * GET+PUT Woo staging: prune per-product _wapf_fieldgroup Sunbrella/Ultraleather
 * image-swatch choices to Hub curated 16+4. Leaves Tenjam resin colors alone.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/prune-woo-wapf-ecommerce-fabrics.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/prune-woo-wapf-ecommerce-fabrics.ts --apply
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pruneWapfFieldGroupToHubEcommerceFabrics } from "../../src/server/ecommerce/ecommerce-wapf-fabric-lock";

function loadEnvLocal() {
  const p = resolve(process.cwd(), ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let val = m[2]!.trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]!]) process.env[m[1]!] = val;
  }
}

loadEnvLocal();

const apply = process.argv.includes("--apply");
const base = (process.env.WOOCOMMERCE_URL ?? "").replace(/\/$/, "");
const auth = Buffer.from(
  `${process.env.WOOCOMMERCE_CONSUMER_KEY}:${process.env.WOOCOMMERCE_CONSUMER_SECRET}`,
).toString("base64");

async function fetchJson(path: string, init?: RequestInit) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, json, text };
}

async function main() {
  let changed = 0;
  let scanned = 0;
  for (const type of ["variable", "simple"] as const) {
    let page = 1;
    for (;;) {
      const r = await fetchJson(
        `/wp-json/wc/v3/products?type=${type}&status=publish&per_page=50&page=${page}`,
      );
      if (!Array.isArray(r.json) || r.json.length === 0) break;
      for (const p of r.json) {
        scanned += 1;
        const meta = Array.isArray(p.meta_data) ? p.meta_data : [];
        const wapfEntry = meta.find((m: any) => m.key === "_wapf_fieldgroup");
        if (!wapfEntry) continue;
        let group =
          typeof wapfEntry.value === "string"
            ? JSON.parse(wapfEntry.value)
            : wapfEntry.value;
        if (!group || typeof group !== "object") continue;
        const { group: next, result } = pruneWapfFieldGroupToHubEcommerceFabrics(group);
        if (!result.changed) continue;
        changed += 1;
        console.log(
          JSON.stringify({
            id: p.id,
            sku: p.sku,
            name: p.name,
            removedLabels: [...new Set(result.removedLabels)],
            fieldsTouched: result.fieldsTouched,
          }),
        );
        if (apply) {
          const nextMeta = meta.map((m: any) =>
            m.key === "_wapf_fieldgroup" ? { ...m, value: next } : m,
          );
          const put = await fetchJson(`/wp-json/wc/v3/products/${p.id}`, {
            method: "PUT",
            body: JSON.stringify({ meta_data: nextMeta }),
          });
          console.log(JSON.stringify({ put_status: put.status, id: p.id }));
        }
      }
      if (r.json.length < 50) break;
      page += 1;
    }
  }
  console.log(
    JSON.stringify({ mode: apply ? "apply" : "dry-run", scanned, changed }),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
