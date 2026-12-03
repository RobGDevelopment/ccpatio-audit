/**
 * Read-only QBO historical sufficiency probe for institutional proforma packaging.
 * Usage: npx dotenv -e .env.local -- tsx scripts/qa/qbo-proforma-readiness.ts
 */
import fs from "node:fs";
import path from "node:path";
import { loadBackofficeProformaPackage } from "@/server/backoffice/hud-data";

async function main() {
  const { pkg, readinessMarkdown, source } = await loadBackofficeProformaPackage({
    allowSyntheticFallback: true,
  });

  const outDir = path.join(process.cwd(), "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "qbo-proforma-readiness.md");
  fs.writeFileSync(outPath, readinessMarkdown, "utf8");

  const jsonPath = path.join(outDir, "qbo-proforma-package-preview.json");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        source,
        generatedAt: pkg.generatedAt,
        companyName: pkg.companyName,
        realmId: pkg.realmId,
        kpis: pkg.kpis,
        burn: pkg.burn,
        years: pkg.years.map((y) => ({
          year: y.year,
          kind: y.kind,
          totalRevenue: y.totals.totalRevenue,
          ebitda: y.totals.ebitda,
          netCashBurn: y.totals.netCashBurn,
        })),
        dataQuality: pkg.dataQuality,
      },
      null,
      2,
    ),
    "utf8",
  );

  process.stdout.write(`source=${source}\n`);
  process.stdout.write(`wrote ${outPath}\n`);
  process.stdout.write(`wrote ${jsonPath}\n`);
  process.stdout.write(`ttmRevenue=${pkg.kpis.ttmRevenue}\n`);
  process.stdout.write(`notes=${pkg.dataQuality.length}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
