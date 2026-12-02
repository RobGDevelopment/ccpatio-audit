/**
 * Read-only schema drift gate: `src/server/db/schema.ts` vs the database that
 * POSTGRES_URL points at.
 *
 *   npm run qa:schema-drift   local test DB (part of qa:lifecycle)
 *   npm run db:drift:live     live DB, run before every production deploy
 *
 * `--expect local|remote` is required. The script refuses to run when the
 * resolved host is not the kind the caller asked for, so a mis-layered env file
 * cannot make a "live" check quietly pass against the local database (or the
 * reverse). That exact mix-up caused the 2026-12-01 outage.
 *
 * Never writes: the only query runs inside a READ ONLY transaction.
 *
 * Exit codes: 0 in sync, 1 drift found, 2 refused or could not run.
 */

import postgres from "postgres";
import * as schema from "../../src/server/db/schema";
import {
  describeDbTarget,
  diffSchemaColumns,
  expectedSchemaColumns,
  formatSchemaDriftReport,
  hasSchemaDrift,
  type ActualColumnRow,
  type DbHostKind,
} from "../../src/server/db/schema-drift";

function readExpectFlag(argv: string[]): DbHostKind | null {
  const index = argv.indexOf("--expect");
  const value = index > -1 ? argv[index + 1] : undefined;
  return value === "local" || value === "remote" ? value : null;
}

async function main(): Promise<number> {
  const expectKind = readExpectFlag(process.argv.slice(2));
  if (!expectKind) {
    console.error("schema drift check: --expect local|remote is required.");
    return 2;
  }

  const url = process.env.POSTGRES_URL?.trim();
  if (!url) {
    console.error("schema drift check: POSTGRES_URL is not set.");
    return 2;
  }

  const target = describeDbTarget(url);
  if (target.kind !== expectKind) {
    console.error(
      `schema drift check REFUSED: expected a ${expectKind} database but POSTGRES_URL resolves to ${target.host} (${target.kind}).`,
    );
    console.error(
      "Check which env files were loaded. With dotenv-cli the first -e file wins.",
    );
    return 2;
  }

  const expected = expectedSchemaColumns(schema);
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    ssl: target.kind === "local" ? false : "require",
    onnotice: () => {},
  });

  try {
    const rows = await sql.begin("read only", async (tx) => {
      return tx<ActualColumnRow[]>`
        select table_name, column_name
        from information_schema.columns
        where table_schema = 'public'`;
    });
    const drift = diffSchemaColumns(expected, rows);
    const report = formatSchemaDriftReport({
      host: target.host,
      kind: target.kind,
      tableCount: expected.size,
      drift,
    });
    if (hasSchemaDrift(drift)) {
      console.error(report);
      return 1;
    }
    console.log(report);
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`schema drift check could not run: ${message}`);
    process.exitCode = 2;
  });
