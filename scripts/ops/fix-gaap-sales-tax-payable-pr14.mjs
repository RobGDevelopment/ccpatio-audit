import "dotenv/config";
import fs from "node:fs";
import postgres from "postgres";

const url = process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("NO_DB");
  process.exit(1);
}

const sql = postgres(url, { max: 1, prepare: false });
try {
  const rows = await sql`
    SELECT id, service_name, encrypted_token, updated_at
    FROM vendor_credentials
    WHERE service_name = 'arizona_qbo_gaap_ledger_config'
  `;
  const out =
    "C:/Users/rober/Downloads/ccpatio-gaap-config-pre-fix-2026-12-10.json";
  fs.writeFileSync(
    out,
    JSON.stringify(
      rows.map((r) => ({
        id: r.id,
        service_name: r.service_name,
        encrypted_token:
          typeof r.encrypted_token === "string"
            ? JSON.parse(r.encrypted_token)
            : r.encrypted_token,
        updated_at: r.updated_at,
      })),
      null,
      2,
    ),
  );
  console.log("SNAPSHOT_ROWS", rows.length, "PATH", out);

  for (const r of rows) {
    const cfg =
      typeof r.encrypted_token === "string"
        ? JSON.parse(r.encrypted_token)
        : structuredClone(r.encrypted_token);
    const before = cfg?.accounts?.salesTaxPayable;
    if (before === "1150040029") {
      cfg.accounts.salesTaxPayable = "1150040003";
      await sql`
        UPDATE vendor_credentials
        SET encrypted_token = ${JSON.stringify(cfg)}, updated_at = NOW()
        WHERE id = ${r.id}
      `;
      console.log("UPDATED", r.id, before, "->", "1150040003");
    } else {
      console.log("SKIP", r.id, "salesTaxPayable=", before);
    }
  }

  const verify = await sql`
    SELECT encrypted_token FROM vendor_credentials
    WHERE service_name = 'arizona_qbo_gaap_ledger_config'
  `;
  for (const r of verify) {
    const cfg =
      typeof r.encrypted_token === "string"
        ? JSON.parse(r.encrypted_token)
        : r.encrypted_token;
    console.log("VERIFY salesTaxPayable=", cfg?.accounts?.salesTaxPayable);
  }
} finally {
  await sql.end({ timeout: 5 });
}
