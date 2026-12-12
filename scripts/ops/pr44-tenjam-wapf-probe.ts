/**
 * PR #44 read-only: discover Tenjam Splash colors from Freelo #28325 + Ripple #28335 WAPF.
 * Creds from Hub vendor_credentials · www.ccpatio.com · 0 writes · sql.end via helper.
 */
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
} from "../../src/server/sentinel/wooReadonly";

type WooProduct = {
  id: number;
  name?: string;
  sku?: string;
  meta_data?: Array<{ key?: string; value?: unknown }>;
};

function meta(p: WooProduct, key: string): unknown {
  const row = (p.meta_data ?? []).find((m) => m.key === key);
  return row?.value ?? null;
}

function walk(node: unknown, out: Array<{ label: string; choices: string[] }>) {
  if (node == null) return;
  if (typeof node === "string") {
    try {
      walk(JSON.parse(node), out);
    } catch {
      /* ignore */
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const n of node) walk(n, out);
    return;
  }
  if (typeof node === "object") {
    const o = node as Record<string, unknown>;
    const label = String(o.label ?? o.name ?? o.title ?? "");
    const choices: string[] = [];
    const rawChoices = o.choices ?? o.options ?? o.values;
    if (Array.isArray(rawChoices)) {
      for (const c of rawChoices) {
        if (typeof c === "string") choices.push(c);
        else if (c && typeof c === "object") {
          const co = c as Record<string, unknown>;
          const cl = String(co.label ?? co.name ?? co.value ?? "");
          if (cl) choices.push(cl);
        }
      }
    }
    if (/color|finish|splash|body|resin|tenjam/i.test(label) && choices.length) {
      out.push({ label, choices });
    }
    for (const v of Object.values(o)) walk(v, out);
  }
}

async function main() {
  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL ?? "");
  const ids = [28325, 28335];
  const report: unknown[] = [];
  for (const id of ids) {
    const { data, status } = await sentinelWooGetJson<WooProduct>(
      conn,
      `/products/${id}?_fields=id,name,sku,meta_data`,
    );
    if (status >= 400 || !data?.id) {
      report.push({ id, status, error: "fetch failed" });
      continue;
    }
    const groups: Array<{ label: string; choices: string[] }> = [];
    walk(meta(data, "_wapf_fieldgroup"), groups);
    walk(meta(data, "_wapf_fieldgroups"), groups);
    walk(meta(data, "wapf_fieldgroup"), groups);
    report.push({
      id: data.id,
      name: data.name,
      sku: data.sku,
      finishFields: groups,
      wooWrites: 0,
    });
  }
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
