/**
 * hotfix-roster-schema-drift-guard
 *
 * Regression cover for the 2026-12-01 outages on /embed/admin/master-catalog:
 * migration 0079 reached only the local test DB, so live was missing
 * finished_goods_catalog.back_height and the roster Server Action returned 500,
 * which operators saw as "Minified React error #441".
 *
 * Pure tests only. No database connection: tests/setup-env.ts loads the live
 * .env.local, so nothing here may open one.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import {
  describeDbTarget,
  diffSchemaColumns,
  expectedSchemaColumns,
  formatSchemaDriftReport,
  hasSchemaDrift,
  type ActualColumnRow,
} from "@/server/db/schema-drift";
import {
  describeRosterLoadFailure,
  rosterTransportErrorMessage,
} from "@/server/ecommerce/roster-load-error";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

/** information_schema rows for a database that matches schema.ts exactly. */
function rowsFor(expected: Map<string, string[]>): ActualColumnRow[] {
  const rows: ActualColumnRow[] = [];
  for (const [table, columns] of expected) {
    for (const column of columns) rows.push({ table_name: table, column_name: column });
  }
  return rows;
}

/** Shape Drizzle produces: a wrapper whose `cause` is the Postgres error. */
function drizzleQueryError(pgCode: string, pgMessage: string): Error {
  const pg = Object.assign(new Error(pgMessage), { code: pgCode });
  return new Error(
    'Failed query: select "global_sku", "back_height" from "finished_goods_catalog" where "global_sku" in ($1)\nparams: FIN-BRV-ARM-SOF-72X34',
    { cause: pg },
  );
}

describe("schema drift: schema.ts vs database columns", () => {
  const expected = expectedSchemaColumns(schema);

  it("reads the real schema, including the columns from migrations 0079 and 0080", () => {
    expect(expected.size).toBeGreaterThan(50);
    expect(expected.get("finished_goods_catalog")).toContain("back_height");
    expect(expected.get("cad_asset_revisions")).toContain("bom_stale");
    expect(expected.has("cad_bom_lines")).toBe(true);
  });

  it("ignores exports that are not tables", () => {
    const columns = expectedSchemaColumns({
      notATable: { name: "x" },
      alsoNot: "finished_goods_catalog",
      real: schema.finished_goods_catalog,
    });
    expect([...columns.keys()]).toEqual(["finished_goods_catalog"]);
  });

  it("reports no drift when the database has every declared table and column", () => {
    const drift = diffSchemaColumns(expected, rowsFor(expected));
    expect(drift).toEqual({ missingTables: [], missingColumns: [] });
    expect(hasSchemaDrift(drift)).toBe(false);
  });

  it("does not flag extra tables or columns that exist only in the database", () => {
    const rows = [
      ...rowsFor(expected),
      { table_name: "finished_goods_catalog", column_name: "legacy_only_in_db" },
      { table_name: "some_supabase_internal", column_name: "id" },
    ];
    expect(hasSchemaDrift(diffSchemaColumns(expected, rows))).toBe(false);
  });

  it("catches the 0079 outage: back_height declared but missing in the database", () => {
    const rows = rowsFor(expected).filter(
      (row) =>
        !(row.table_name === "finished_goods_catalog" && row.column_name === "back_height"),
    );
    const drift = diffSchemaColumns(expected, rows);
    expect(drift.missingTables).toEqual([]);
    expect(drift.missingColumns).toEqual(["finished_goods_catalog.back_height"]);
    expect(hasSchemaDrift(drift)).toBe(true);
  });

  it("catches the 0080 gap: a missing table is reported once, not column by column", () => {
    const rows = rowsFor(expected).filter((row) => row.table_name !== "cad_bom_lines");
    const drift = diffSchemaColumns(expected, rows);
    expect(drift.missingTables).toEqual(["cad_bom_lines"]);
    expect(drift.missingColumns).toEqual([]);
  });

  it("names every missing object in the report and says what to do", () => {
    const report = formatSchemaDriftReport({
      host: "db.example.com:5432",
      kind: "remote",
      tableCount: expected.size,
      drift: {
        missingTables: ["cad_bom_lines"],
        missingColumns: ["finished_goods_catalog.back_height"],
      },
    });
    expect(report).toContain("db.example.com:5432 (remote)");
    expect(report).toContain("missing table   cad_bom_lines");
    expect(report).toContain("missing column  finished_goods_catalog.back_height");
    expect(report).toContain("Apply the migration before deploying");

    const clean = formatSchemaDriftReport({
      host: "127.0.0.1:54322",
      kind: "local",
      tableCount: expected.size,
      drift: { missingTables: [], missingColumns: [] },
    });
    expect(clean).toContain("OK:");
    expect(clean).not.toContain("DRIFT");
  });
});

describe("schema drift: database target guard", () => {
  it("classifies loopback hosts as local and everything else as remote", () => {
    expect(describeDbTarget("postgresql://postgres:postgres@127.0.0.1:54322/postgres")).toEqual({
      host: "127.0.0.1:54322",
      kind: "local",
    });
    expect(describeDbTarget("postgres://u:p@localhost:5432/db").kind).toBe("local");
    expect(
      describeDbTarget(
        "postgresql://postgres.abc:s3cret@aws-0-us-west-2.pooler.supabase.com:5432/postgres",
      ),
    ).toEqual({ host: "aws-0-us-west-2.pooler.supabase.com:5432", kind: "remote" });
  });

  it("never includes credentials in the host label", () => {
    const target = describeDbTarget("postgresql://user:hunter2@db.example.com:6543/postgres");
    expect(target.host).not.toContain("hunter2");
    expect(target.host).not.toContain("user");
  });

  it("the drift script requires --expect, refuses a mismatched host, and stays read-only", () => {
    const script = read("scripts/qa/schema-drift-check.ts");
    expect(script).toContain("--expect local|remote is required");
    expect(script).toContain("target.kind !== expectKind");
    expect(script).toContain('sql.begin("read only"');
    expect(script).not.toMatch(/\b(insert|update|delete|alter|drop|truncate|create)\s/i);
  });

  it("package.json wires the gate into qa:lifecycle and pins each script to one kind of database", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    expect(scripts["qa:schema-drift"]).toContain("--expect local");
    expect(scripts["qa:schema-drift"]).toMatch(/-e \.env\.test\.local -e \.env\.local/);
    // The live check must load .env.local alone: with dotenv-cli the first file wins.
    expect(scripts["db:drift:live"]).toContain("--expect remote");
    expect(scripts["db:drift:live"]).toContain("-e .env.local --");
    expect(scripts["db:drift:live"]).not.toContain(".env.test.local");
    expect(scripts["qa:lifecycle"]).toContain(
      "npm run qa:phase1-build && npm run qa:schema-drift && npm run qa:phase2-db",
    );
  });
});

describe("roster load failure: server-side classification", () => {
  it("explains a missing column (the production failure) without leaking SQL or params", () => {
    const failure = describeRosterLoadFailure(
      drizzleQueryError("42703", 'column "back_height" does not exist'),
    );
    expect(failure.code).toBe("schema_drift");
    expect(failure.error).toContain("column back_height");
    expect(failure.error).toContain("migration has not been applied");
    expect(failure.error).toContain("Retry will not fix this");
    expect(failure.error).not.toMatch(/select|params|FIN-BRV|Failed query/i);
  });

  it("handles the qualified and insert forms of the Postgres message, and missing tables", () => {
    expect(
      describeRosterLoadFailure(
        drizzleQueryError("42703", "column ecommerce_listings.launch_phase does not exist"),
      ).error,
    ).toContain("column ecommerce_listings.launch_phase");
    expect(
      describeRosterLoadFailure(
        drizzleQueryError(
          "42703",
          'column "bom_stale" of relation "cad_asset_revisions" does not exist',
        ),
      ).error,
    ).toContain("column cad_asset_revisions.bom_stale");
    const table = describeRosterLoadFailure(
      drizzleQueryError("42P01", 'relation "cad_bom_lines" does not exist'),
    );
    expect(table.code).toBe("schema_drift");
    expect(table.error).toContain("table cad_bom_lines");
  });

  it("still classifies schema drift when the message has no recognisable object name", () => {
    const failure = describeRosterLoadFailure(drizzleQueryError("42703", "something odd"));
    expect(failure.code).toBe("schema_drift");
    expect(failure.error).not.toContain("()");
    expect(failure.error).not.toContain("something odd");
  });

  it("maps an expired or missing embed session", () => {
    const failure = describeRosterLoadFailure(new Error("Unauthorized embed session."));
    expect(failure.code).toBe("unauthorized");
    expect(failure.error).toContain("Reload this page from GoHighLevel");
  });

  it("maps connection failures to a retryable message", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:54322"), {
      code: "ECONNREFUSED",
    });
    expect(describeRosterLoadFailure(new Error("Failed query", { cause: refused })).code).toBe(
      "database_unavailable",
    );
    const timeout = Object.assign(new Error("write CONNECT_TIMEOUT"), { code: "CONNECT_TIMEOUT" });
    expect(describeRosterLoadFailure(timeout).error).toContain("Click Retry");
  });

  it("falls back to a generic message and never echoes an unknown raw error", () => {
    const failure = describeRosterLoadFailure(
      new Error("TypeError: Cannot read properties of undefined (reading 'listings')"),
    );
    expect(failure.code).toBe("unknown");
    expect(failure.error).not.toContain("TypeError");
    for (const odd of [null, undefined, 42, "boom", {}]) {
      expect(describeRosterLoadFailure(odd).code).toBe("unknown");
    }
  });

  it("survives a circular cause chain", () => {
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b") as Error & { cause?: unknown };
    a.cause = b;
    b.cause = a;
    expect(describeRosterLoadFailure(a).code).toBe("unknown");
  });
});

describe("roster load failure: client transport message", () => {
  it("never shows the redacted React error operators saw during the outage", () => {
    const message = rosterTransportErrorMessage(
      new Error(
        "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.",
      ),
    );
    expect(message).not.toMatch(/Minified React error|react\.dev|#441/);
    expect(message).toContain("Click Retry");
  });

  it("gives specific guidance for network drops, replaced deploys and expired sessions", () => {
    expect(rosterTransportErrorMessage(new TypeError("Failed to fetch"))).toContain(
      "Check your connection",
    );
    expect(
      rosterTransportErrorMessage(
        new Error('Server Action "40ab12" was not found on the server.'),
      ),
    ).toContain("Reload this page");
    expect(rosterTransportErrorMessage(new Error("Unauthorized embed session."))).toContain(
      "GoHighLevel",
    );
  });

  it("handles non-Error values", () => {
    for (const odd of [null, undefined, 42, {}, ""]) {
      expect(rosterTransportErrorMessage(odd)).toContain("Click Retry");
    }
  });
});

describe("roster load wiring", () => {
  const actions = read("src/app/embed/admin/master-catalog/actions.ts");
  const client = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");

  function sliceFrom(source: string, marker: string, length: number): string {
    const index = source.indexOf(marker);
    expect(index).toBeGreaterThan(-1);
    return source.slice(index, index + length);
  }

  it("the boot action returns a structured failure and logs the raw error instead of swallowing it", () => {
    const body = sliceFrom(
      actions,
      "export async function loadInitialEcommerceBundleAction(",
      900,
    );
    expect(body).toContain("await getInitialEcommerceBundleAction(phase2Filter, embedToken)");
    expect(body).toContain("describeRosterLoadFailure(error)");
    expect(body).toMatch(/console\.error\(.*, error\);/);
    expect(body).toContain("return { ok: false, code: failure.code, error: failure.error }");
  });

  it("the client boots through the structured action and shows res.error, not a raw exception message", () => {
    const body = sliceFrom(client, "const loadEcommerceRoster = useCallback(", 1800);
    expect(body).toContain("loadInitialEcommerceBundleAction(phase2Filter, embedToken)");
    expect(body).toContain("if (!res.ok)");
    expect(body).toContain("Could not load the E-Commerce roster: ${res.error}");
    expect(body).toContain("rosterTransportErrorMessage(err)");
    expect(body).not.toContain("err.message");
  });

  it("Retry clears the previous error and re-enters loading before calling the server again", () => {
    const body = sliceFrom(client, "const loadEcommerceRoster = useCallback(", 1800);
    const clear = body.indexOf("setEcommerceError(null)");
    const loading = body.indexOf("setEcommerceLoading(true)");
    const call = body.indexOf("loadInitialEcommerceBundleAction(");
    expect(clear).toBeGreaterThan(-1);
    expect(loading).toBeGreaterThan(-1);
    expect(clear).toBeLessThan(call);
    expect(loading).toBeLessThan(call);
    expect(body).toMatch(/finally\s*\{[\s\S]*setEcommerceLoading\(false\)/);
    expect(client).toContain("onRetryListings={() => void loadEcommerceRoster()}");
  });
});
