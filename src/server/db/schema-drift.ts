/**
 * Schema drift detection: Drizzle `schema.ts` vs what a database actually has.
 *
 * Pure helpers only (no connection, no env). The runner lives in
 * `scripts/qa/schema-drift-check.ts`.
 *
 * Why this exists: on 2026-12-01 migration 0079 was applied to the local test
 * database instead of live, so `finished_goods_catalog.back_height` existed in
 * `schema.ts` but not in production and every all-column read of that table
 * failed. Migration 0080 was then deployed in code before it reached live.
 * Both would have been caught by comparing these two lists before deploy.
 *
 * Scope: tables and columns in the `public` schema. Missing objects are the
 * failure mode that breaks queries, so that is all this reports. It does not
 * compare column types, indexes, constraints or extra database-only objects.
 */

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

/** table name → column names, as declared in `schema.ts`. */
export type ExpectedSchemaColumns = Map<string, string[]>;

export type ActualColumnRow = { table_name: string; column_name: string };

export type SchemaDrift = {
  /** Tables declared in `schema.ts` that the database does not have. */
  missingTables: string[];
  /** `table.column` entries declared in `schema.ts` that the database does not have. */
  missingColumns: string[];
};

export type DbHostKind = "local" | "remote";

/** Collect every `public` pgTable exported by a Drizzle schema module. */
export function expectedSchemaColumns(
  schemaModule: Record<string, unknown>,
): ExpectedSchemaColumns {
  const expected: ExpectedSchemaColumns = new Map();
  for (const value of Object.values(schemaModule)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    if (config.schema && config.schema !== "public") continue;
    expected.set(
      config.name,
      config.columns.map((column) => column.name),
    );
  }
  return expected;
}

/** Compare declared tables/columns with `information_schema.columns` rows. */
export function diffSchemaColumns(
  expected: ExpectedSchemaColumns,
  actualRows: Iterable<ActualColumnRow>,
): SchemaDrift {
  const actual = new Map<string, Set<string>>();
  for (const row of actualRows) {
    const columns = actual.get(row.table_name) ?? new Set<string>();
    columns.add(row.column_name);
    actual.set(row.table_name, columns);
  }

  const missingTables: string[] = [];
  const missingColumns: string[] = [];
  for (const [table, columns] of expected) {
    const have = actual.get(table);
    if (!have) {
      missingTables.push(table);
      continue;
    }
    for (const column of columns) {
      if (!have.has(column)) missingColumns.push(`${table}.${column}`);
    }
  }
  missingTables.sort();
  missingColumns.sort();
  return { missingTables, missingColumns };
}

export function hasSchemaDrift(drift: SchemaDrift): boolean {
  return drift.missingTables.length > 0 || drift.missingColumns.length > 0;
}

/**
 * Host (with port) of a Postgres connection string, and whether it is a
 * loopback database. Never returns credentials.
 */
export function describeDbTarget(connectionString: string): {
  host: string;
  kind: DbHostKind;
} {
  let host = "";
  let hostname = "";
  try {
    const url = new URL(connectionString);
    host = url.host;
    hostname = url.hostname;
  } catch {
    const match = connectionString.match(/@([^/?#]+)/);
    host = match?.[1] ?? "";
    hostname = host.replace(/:\d+$/, "");
  }
  const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLocal = bare === "127.0.0.1" || bare === "localhost" || bare === "::1";
  return { host: host || "(unknown host)", kind: isLocal ? "local" : "remote" };
}

/** Operator-facing report. One line per missing object. */
export function formatSchemaDriftReport(input: {
  host: string;
  kind: DbHostKind;
  tableCount: number;
  drift: SchemaDrift;
}): string {
  const { host, kind, tableCount, drift } = input;
  const lines = [
    `schema drift check: ${host} (${kind}), ${tableCount} tables declared in schema.ts`,
  ];
  if (!hasSchemaDrift(drift)) {
    lines.push("OK: every table and column in schema.ts exists in this database.");
    return lines.join("\n");
  }
  lines.push(
    `DRIFT: ${drift.missingTables.length} missing table(s), ${drift.missingColumns.length} missing column(s).`,
  );
  for (const table of drift.missingTables) lines.push(`  missing table   ${table}`);
  for (const column of drift.missingColumns) lines.push(`  missing column  ${column}`);
  lines.push(
    "A migration in src/server/db/migrations has not been applied to this database.",
    "Code that reads these objects will fail here. Apply the migration before deploying.",
  );
  return lines.join("\n");
}
