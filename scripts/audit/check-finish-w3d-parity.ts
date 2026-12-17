/**
 * Read-only parity audit: `ecommerce_finish_assets` vs the 32-row W3D seed registry.
 *
 * For every seed row it reports: DB presence, active/disabled status, Hub display
 * name vs live W3D label (e.g. Entzo -> Edora), DB 2K texture vs seed 2048px URL,
 * DB repeat vs seed scale, and what `W3D_SWATCH_SYNC_MODE=live` (source "hub")
 * would actually push, including calibration fallbacks.
 *
 * SELECT-only: the session is opened with default_transaction_read_only=on and
 * the single query runs inside a READ ONLY transaction. No writes are possible.
 *
 *   npx dotenv -e .env.local -- tsx scripts/audit/check-finish-w3d-parity.ts [--json]
 *
 * Connection: POSTGRES_URL (Hub default), else DATABASE_URL.
 */
import postgres from "postgres";
import { isAllowedW3dPushUrl } from "../../src/server/shipping/w3d-swatch-hub-push";
import {
  isW3dHubFinishDisabled,
  isW3dPoisonTextureUrl,
  mapHubFinishToW3dSwatch,
  type W3dHubFinishInput,
} from "../../src/server/shipping/w3d-swatch-finish-mapper";
import { W3D_SWATCH_REGISTRY } from "../../src/server/shipping/w3d-swatch-registry-v1821";

type DbRow = {
  sku: string;
  display_name: string | null;
  finish_category: string | null;
  material_family: string | null;
  texture_2k_url: string | null;
  pattern_repeat_w_in: string | null;
  repeat_inches_x: string | null;
  uploaded_by: string | null;
};

type ParityRow = {
  sku: string;
  liveLabel: string;
  group: string;
  inDb: boolean;
  status: "active" | "disabled" | "missing";
  hubName: string | null;
  nameDrift: "none" | "case" | "name";
  textureDrift: "none" | "differs" | "missing" | "not_allowlisted" | "poison";
  seedScale: number | null;
  dbScale: number | null;
  scaleDrift: "none" | "differs" | "missing" | "out_of_bounds" | "n/a";
  liveWouldChange: string[];
  calibrationFallback: string[];
};

const SCALE_EPS = 0.01;

function num(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function compareFinishToSeed(db: DbRow | undefined, seed: (typeof W3D_SWATCH_REGISTRY)[number]): ParityRow {
  const base: ParityRow = {
    sku: seed.sku,
    liveLabel: seed.label,
    group: seed.group,
    inDb: !!db,
    status: "missing",
    hubName: null,
    nameDrift: "none",
    textureDrift: "missing",
    seedScale: seed.scale,
    dbScale: null,
    scaleDrift: seed.group === "dekton" ? "n/a" : "missing",
    liveWouldChange: [],
    calibrationFallback: [],
  };
  if (!db) return base;

  const input: W3dHubFinishInput = db;
  base.status = isW3dHubFinishDisabled(input) ? "disabled" : "active";
  base.hubName = db.display_name;
  const name = (db.display_name ?? "").trim();
  base.nameDrift = name === seed.label ? "none" : name.toLowerCase() === seed.label.toLowerCase() ? "case" : "name";

  const tex = db.texture_2k_url?.trim() ?? "";
  base.textureDrift = !tex
    ? "missing"
    : !isAllowedW3dPushUrl(tex)
      ? "not_allowlisted"
      : isW3dPoisonTextureUrl(tex)
        ? "poison"
        : tex === seed.url
          ? "none"
          : "differs";

  if (seed.group !== "dekton") {
    const raw = db.pattern_repeat_w_in ?? db.repeat_inches_x;
    const n = num(raw);
    base.dbScale = n !== null && Number.isFinite(n) ? n : null;
    base.scaleDrift =
      n === null
        ? "missing"
        : !Number.isFinite(n) || n < 0.25 || n > 200
          ? "out_of_bounds"
          : seed.scale !== null && Math.abs(n - seed.scale) <= SCALE_EPS
            ? "none"
            : "differs";
  }

  const out = mapHubFinishToW3dSwatch(input, { source: "hub" });
  if ("skip" in out) {
    base.liveWouldChange.push(`skip: ${out.skip}`);
  } else if (out.row.removed === true) {
    base.liveWouldChange.push("tombstone (finish disabled in Hub)");
  } else {
    if (out.row.url !== seed.url) base.liveWouldChange.push("url");
    if ((out.row.scale ?? null) !== seed.scale) base.liveWouldChange.push(`scale ${seed.scale} -> ${out.row.scale}`);
    if (out.fallback) base.calibrationFallback = out.fallback.reasons;
  }
  return base;
}

async function main(): Promise<void> {
  const url = process.env.POSTGRES_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!url) {
    console.error("No POSTGRES_URL / DATABASE_URL in env. Run with: npx dotenv -e .env.local -- tsx scripts/audit/check-finish-w3d-parity.ts");
    process.exit(2);
  }
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 15,
    connection: { default_transaction_read_only: true, application_name: "finish-w3d-parity-audit" },
  });
  let rows: DbRow[];
  try {
    rows = (await sql.begin("read only", async (tx) =>
      tx<DbRow[]>`
        select sku, display_name, finish_category, material_family, texture_2k_url,
               pattern_repeat_w_in::text as pattern_repeat_w_in,
               repeat_inches_x::text as repeat_inches_x,
               uploaded_by
        from ecommerce_finish_assets
        where upper(sku) in ${tx(W3D_SWATCH_REGISTRY.map((r) => r.sku.toUpperCase()))}
      `,
    )) as DbRow[];
  } finally {
    await sql.end({ timeout: 5 });
  }

  const bySku = new Map(rows.map((r) => [r.sku.toUpperCase(), r]));
  const report = W3D_SWATCH_REGISTRY.map((seed) => compareFinishToSeed(bySku.get(seed.sku.toUpperCase()), seed));

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const count = (pred: (r: ParityRow) => boolean) => report.filter(pred).length;
  console.log("== ecommerce_finish_assets vs W3D seed (32) · READ ONLY ==");
  console.log(`in DB          ${count((r) => r.inDb)}/32   missing ${count((r) => !r.inDb)}   disabled ${count((r) => r.status === "disabled")}`);
  console.log(`name drift     ${count((r) => r.nameDrift === "name")} (case-only ${count((r) => r.nameDrift === "case")})`);
  console.log(`texture drift  ${count((r) => r.textureDrift !== "none")}`);
  console.log(`scale drift    ${count((r) => r.scaleDrift !== "none" && r.scaleDrift !== "n/a")}`);
  console.log(`live would change ${count((r) => r.liveWouldChange.length > 0)} · fallbacks ${count((r) => r.calibrationFallback.length > 0)}`);
  console.log("");
  for (const r of report) {
    const issues: string[] = [];
    if (r.status !== "active") issues.push(r.status);
    if (r.nameDrift !== "none") issues.push(`name "${r.hubName}" -> "${r.liveLabel}"`);
    if (r.textureDrift !== "none") issues.push(`tex:${r.textureDrift}`);
    if (r.scaleDrift !== "none" && r.scaleDrift !== "n/a") issues.push(`scale:${r.scaleDrift} db=${r.dbScale} seed=${r.seedScale}`);
    if (r.liveWouldChange.length) issues.push(`LIVE: ${r.liveWouldChange.join(", ")}`);
    if (r.calibrationFallback.length) issues.push(`fallback: ${r.calibrationFallback.join("; ")}`);
    if (issues.length) console.log(`${r.sku.padEnd(20)} ${r.liveLabel.padEnd(18)} ${issues.join(" | ")}`);
  }
  if (report.every((r) => r.liveWouldChange.length === 0)) {
    console.log("No live changes: W3D_SWATCH_SYNC_MODE=live would push the seed values unchanged.");
  }
}

if (process.argv[1] && /check-finish-w3d-parity/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
