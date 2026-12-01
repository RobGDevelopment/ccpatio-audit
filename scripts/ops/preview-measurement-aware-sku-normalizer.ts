/**
 * Read-only dry-run: resolve Mia priority products + all 108 E-Commerce=TRUE
 * workbook rows through the measurement-aware SKU normalizer against Hub.
 *
 * Never writes Hub / Woo. Never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/preview-measurement-aware-sku-normalizer.ts
 */
import { loadEnvConfig } from "@next/env";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { loadHubSkuRoster } from "@/server/ecommerce/hub-sku-roster";
import {
  guardDownstreamDispatch,
  normalizeAndResolveSku,
  type NormalizeSkuInput,
  type SkuNormalizationResult,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";

loadEnvConfig(process.cwd());

const WORKBOOK = join(
  process.cwd(),
  "docs/data_sheets/Copy of E-Commerce - Website Product Info.xlsx",
);
const OUT_DIR = join(
  process.cwd(),
  "audits",
  "measurement-aware-sku-normalizer-dry-run",
);

/** Mia priority showcase rows (bar/counter, Kindle/Tenjam, Bravada 72 SSOT). */
const MIA_PRIORITY: NormalizeSkuInput[] = [
  {
    title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
    collection: "Bravada",
    externalSku: "FIN-BRV-ARM-SOF-72X34",
    steelMsrp: 2880,
    aluminumMsrp: 3312,
  },
  {
    title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
    collection: "Bravada",
    externalSku: "FIN-BRV-ARM-SOF-72X34",
    steelMsrp: 3360,
    aluminumMsrp: 3864, // Row 19 / dev2 — must quarantine, not overwrite Hub
  },
  {
    title: 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18" x 30" SH',
    collection: "Ocean",
    steelMsrp: 810,
  },
  {
    title: 'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH',
    collection: "Ocean",
    steelMsrp: 780,
  },
  { title: "KINDLE LIVING HEATER", collection: "Kindle", steelMsrp: 4995 },
  { title: "KINDLE LIVING LUMEN LAMP", collection: "Kindle", steelMsrp: 4975 },
  { title: "KINDLE LIVING ACCESSORY", collection: "Kindle" },
  { title: "TENJAM FREELO CHAIR", collection: "Tenjam", steelMsrp: 499.99 },
  { title: "TENJAM MOON CHAIR", collection: "Tenjam", steelMsrp: 749.99 },
];

function toNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function cleanTitle(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  // Workbook often stores "TITLE:TITLE"
  const parts = s.split(":");
  if (parts.length === 2 && parts[0]!.trim() === parts[1]!.trim()) {
    return parts[0]!.trim();
  }
  return s;
}

function loadEcommerceTrueRows(): NormalizeSkuInput[] {
  const wb = XLSX.readFile(WORKBOOK);
  const sh = wb.Sheets["Website Products"];
  if (!sh) throw new Error("Missing Website Products sheet");
  const rows = XLSX.utils.sheet_to_json(sh, {
    header: 1,
    defval: null,
  }) as unknown[][];
  const header = (rows[5] ?? []).map((h) => String(h ?? "").trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const ecomCol = idx["E-Commerce"];
  const out: NormalizeSkuInput[] = [];
  for (const row of rows.slice(6)) {
    if (!Array.isArray(row)) continue;
    const flag = ecomCol != null ? row[ecomCol] : null;
    const isTrue =
      flag === true || flag === 1 || String(flag ?? "").toUpperCase() === "TRUE";
    if (!isTrue) continue;
    out.push({
      title: cleanTitle(row[idx["Product/Service full name"]!]),
      collection: String(row[idx["Collections"]!] ?? "").trim() || null,
      externalSku: String(row[idx["Code"]!] ?? "").trim() || null,
      lengthIn: toNum(row[idx["Length"]!]),
      depthIn: toNum(row[idx["Depth"]!]),
      heightIn: toNum(row[idx["Height"]!]),
      seatHeightIn: toNum(row[idx["Sit Height"]!]),
      steelMsrp: toNum(row[idx["MSRP"]!]),
      aluminumMsrp: toNum(row[idx["MSRP w/Aluminum Frame"]!]),
    });
  }
  return out;
}

type PreviewRow = {
  source: "mia_priority" | "workbook_ecom_true";
  title: string | null | undefined;
  externalSku: string | null | undefined;
  proposedSku: string;
  canonicalSku: string | null;
  action: SkuNormalizationResult["action"];
  collision: SkuNormalizationResult["collision"];
  blockDownstream: boolean;
  reasons: string[];
  katanaAllowed: boolean;
  factoryAllowed: boolean;
};

function preview(
  source: PreviewRow["source"],
  input: NormalizeSkuInput,
  roster: Awaited<ReturnType<typeof loadHubSkuRoster>>,
): PreviewRow {
  const result = normalizeAndResolveSku(input, roster);
  return {
    source,
    title: input.title,
    externalSku: input.externalSku,
    proposedSku: result.proposedSku,
    canonicalSku: result.canonicalSku,
    action: result.action,
    collision: result.collision,
    blockDownstream: result.blockDownstream,
    reasons: result.reasons,
    katanaAllowed: guardDownstreamDispatch(result, "katana").allowed,
    factoryAllowed: guardDownstreamDispatch(result, "factory").allowed,
  };
}

async function main() {
  console.log("=== Measurement-aware SKU normalizer DRY-RUN (read-only) ===");
  const roster = await loadHubSkuRoster();
  console.log(`Hub FIN-* roster loaded: ${roster.length}`);

  const bravada = roster.find(
    (r) => r.globalSku === "FIN-BRV-ARM-SOF-72X34",
  );
  console.log(
    "Hub FIN-BRV-ARM-SOF-72X34 SSOT:",
    bravada
      ? {
          steelMsrp: bravada.steelMsrp,
          aluminumMsrp: bravada.aluminumMsrp,
          productName: bravada.productName,
        }
      : "NOT FOUND",
  );

  const workbookRows = loadEcommerceTrueRows();
  console.log(`Workbook E-Commerce=TRUE rows: ${workbookRows.length}`);

  const miaRows = MIA_PRIORITY.map((input) =>
    preview("mia_priority", input, roster),
  );
  const ecomRows = workbookRows.map((input) =>
    preview("workbook_ecom_true", input, roster),
  );
  const all = [...miaRows, ...ecomRows];

  const summary = {
    hubRosterCount: roster.length,
    miaPriorityCount: miaRows.length,
    workbookEcomTrueCount: ecomRows.length,
    byAction: {} as Record<string, number>,
    byCollision: {} as Record<string, number>,
    quarantined: all.filter((r) => r.blockDownstream).length,
    blockedKatana: all.filter((r) => !r.katanaAllowed).length,
    bravadaHubSteel: bravada?.steelMsrp ?? null,
    bravadaHubAluminum: bravada?.aluminumMsrp ?? null,
  };
  for (const row of all) {
    summary.byAction[row.action] = (summary.byAction[row.action] ?? 0) + 1;
    summary.byCollision[row.collision] =
      (summary.byCollision[row.collision] ?? 0) + 1;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const outPath = join(OUT_DIR, "preview.json");
  writeFileSync(
    outPath,
    JSON.stringify({ summary, miaPriority: miaRows, workbook: ecomRows }, null, 2),
    "utf8",
  );

  console.log("\n--- Mia priority ---");
  for (const row of miaRows) {
    console.log(
      `${row.action.padEnd(10)} ${row.collision.padEnd(22)} → ${row.canonicalSku ?? "null"} | ${row.title}`,
    );
  }
  console.log("\n--- Summary ---");
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nWrote ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
