/**
 * Read-only SKU / item-id alignment census (Hub ↔ Woo ↔ Katana ↔ QBO ↔ Clover).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/sku-alignment-census.ts
 * Never writes. Does not flip ledger / factory modes.
 */

import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { closeDb } from "@/server/db/client";
import { runSkuAlignmentCensus } from "@/server/catalog/sku-alignment-census";

async function main() {
  const census = await runSkuAlignmentCensus();
  const text = JSON.stringify(census, null, 2);
  console.log(text);

  const outPath = resolve(process.cwd(), "tmp", "sku-alignment-census.json");
  try {
    writeFileSync(outPath, `${text}\n`, "utf8");
    console.error(`Wrote ${outPath}`);
  } catch (error) {
    console.error(
      `Could not write ${outPath}:`,
      error instanceof Error ? error.message : error,
    );
  }

  const fg = census.quoteableFinishedGoods;
  console.error(
    `\nSummary: quoteable FIN ${fg.total} · Katana-linked ${fg.quoteReadyKatanaLinked} · missing Katana ${fg.missingKatanaVariantId} · missing logistics ${fg.missingLogisticsProfile} · missing Woo ${fg.missingWooProductId} · missing QBO ${fg.missingQboItemId} · missing Clover ${fg.missingCloverItemId}`,
  );
  console.error(
    `Add-ons: active ${census.storefrontAddons.totalActive} · missing Katana ${census.storefrontAddons.missingKatanaVariantId}`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb().catch(() => undefined);
  });
