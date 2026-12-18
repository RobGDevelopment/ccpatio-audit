#!/usr/bin/env tsx
/**
 * PR-03 — Owner-run CSV loader for `katana_supplier_vendor_map`.
 *
 * Defaults strictly to `--dry-run` (zero database connections or mutations).
 * Writing to Postgres requires BOTH `--apply` AND `--approved-by=<name>`.
 *
 * Usage:
 *   npx tsx scripts/ops/seed-supplier-vendor-map.ts --csv <path/to/map.csv>
 *   npx dotenv -e .env.local -- tsx scripts/ops/seed-supplier-vendor-map.ts --csv <path/to/map.csv> --apply --approved-by="Rob G"
 *
 * Required CSV columns:
 *   katana_supplier_id,supplier_name,qbo_vendor_id,qbo_account_id
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseSupplierVendorMapCsv } from "@/server/katana/supplier-vendor-map";

type ParsedArgs = {
  csvPath: string | null;
  apply: boolean;
  approvedBy: string;
  help: boolean;
};

export function parseSeedCliArgs(argv: readonly string[]): ParsedArgs {
  let csvPath: string | null = null;
  let apply = false;
  let dryRunExplicit = false;
  let approvedBy = "";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--apply") {
      apply = true;
    } else if (arg === "--dry-run") {
      dryRunExplicit = true;
    } else if (arg === "--csv") {
      csvPath = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--csv=")) {
      csvPath = arg.slice("--csv=".length);
    } else if (arg === "--approved-by") {
      approvedBy = (argv[i + 1] ?? "").trim();
      i += 1;
    } else if (arg.startsWith("--approved-by=")) {
      approvedBy = arg.slice("--approved-by=".length).trim();
    }
  }

  // If both --dry-run and --apply are passed, fail closed to dry-run.
  if (dryRunExplicit) {
    apply = false;
  }

  return { csvPath, apply, approvedBy, help };
}

function printUsage(): void {
  console.log(
    [
      "Usage:",
      "  npx tsx scripts/ops/seed-supplier-vendor-map.ts --csv <path> [--dry-run]",
      "  npx tsx scripts/ops/seed-supplier-vendor-map.ts --csv <path> --apply --approved-by=<name>",
      "",
      "Required CSV headers: katana_supplier_id,supplier_name,qbo_vendor_id,qbo_account_id",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const args = parseSeedCliArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }

  if (!args.csvPath || !args.csvPath.trim()) {
    console.error("seed-supplier-vendor-map: --csv <path> is required.");
    printUsage();
    process.exit(1);
  }

  if (args.apply && !args.approvedBy) {
    console.error(
      "seed-supplier-vendor-map: --apply requires explicit --approved-by=<name>.",
    );
    process.exit(1);
  }

  const resolvedPath = path.resolve(args.csvPath);
  const csvText = readFileSync(resolvedPath, "utf8");
  const parsed = parseSupplierVendorMapCsv(
    csvText,
    args.approvedBy || "dry-run-preview",
  );

  if (parsed.errors.length > 0) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          mode: args.apply ? "apply" : "dry-run",
          csvPath: resolvedPath,
          validRows: parsed.rows.length,
          errors: parsed.errors,
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  if (!args.apply) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "dry-run",
          csvPath: resolvedPath,
          rowCount: parsed.rows.length,
          preview: parsed.rows.slice(0, 10),
          message:
            "Dry run complete (zero DB writes). Pass --apply --approved-by=<name> to upsert into katana_supplier_vendor_map.",
        },
        null,
        2,
      ),
    );
    return;
  }

  const { getDb } = await import("@/server/db/client");
  const { katana_supplier_vendor_map } = await import("@/server/db/schema");
  const db = getDb();
  const approvedAt = new Date();

  await db.transaction(async (tx) => {
    for (const row of parsed.rows) {
      await tx
        .insert(katana_supplier_vendor_map)
        .values({
          katana_supplier_id: row.katanaSupplierId,
          supplier_name: row.supplierName,
          qbo_vendor_id: row.qboVendorId,
          qbo_account_id: row.qboAccountId,
          approved_by: args.approvedBy,
          approved_at: approvedAt,
        })
        .onConflictDoUpdate({
          target: katana_supplier_vendor_map.katana_supplier_id,
          set: {
            supplier_name: row.supplierName,
            qbo_vendor_id: row.qboVendorId,
            qbo_account_id: row.qboAccountId,
            approved_by: args.approvedBy,
            approved_at: approvedAt,
          },
        });
    }
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: "apply",
        csvPath: resolvedPath,
        approvedBy: args.approvedBy,
        upsertedCount: parsed.rows.length,
      },
      null,
      2,
    ),
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith("seed-supplier-vendor-map.ts");

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(
      "seed-supplier-vendor-map: fatal error:",
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}
