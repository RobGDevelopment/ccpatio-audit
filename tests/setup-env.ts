import fs from "node:fs";
import path from "node:path";

const DB_URL_KEYS = ["POSTGRES_URL", "DATABASE_URL"] as const;

function isLocalDbHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

function dbUrlHostname(raw: string): string | null {
  try {
    return new URL(raw).hostname || null;
  } catch {
    return raw.match(/@([^:/?#]+)/)?.[1] ?? null;
  }
}

/**
 * Refuse to run Vitest when a database URL points anywhere but this machine.
 * `ALLOW_LIVE_DB_TESTS=1` is the only override.
 */
export function assertTestDatabaseIsLocal(
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.ALLOW_LIVE_DB_TESTS === "1") return;
  for (const key of DB_URL_KEYS) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    const hostname = dbUrlHostname(raw);
    if (hostname && isLocalDbHostname(hostname)) continue;
    throw new Error(
      `[tests/setup-env] FATAL: ${key} points at non-local host "${hostname ?? "unparseable"}". ` +
        "Vitest refuses to run against a remote/production database. Put a 127.0.0.1 URL in " +
        ".env.test.local, or set ALLOW_LIVE_DB_TESTS=1 if you really mean it.",
    );
  }
}

function loadEnvFile(fileName: string): void {
  const envPath = path.join(__dirname, "..", fileName);
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/** Shell env wins, then `.env.test.local`, then `.env.local` (first writer wins). */
loadEnvFile(".env.test.local");
loadEnvFile(".env.local");
assertTestDatabaseIsLocal();
