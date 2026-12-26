import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const WAVE1_SCRIPTS = [
  "scripts/audit/preflight-qbo-and-integrations-golive.ts",
  "scripts/audit/export-catalog-reconciliation-pack.ts",
  "scripts/audit/verify-live-v1823.ts",
] as const;

const ALL_AUDITED_SCRIPTS = [
  ...WAVE1_SCRIPTS,
  "scripts/audit/all-eo-forensic-audit.ts",
] as const;

describe("Wave 1 read-only audit scripts static guards", () => {
  it.each(ALL_AUDITED_SCRIPTS)(
    "%s enforces GET-only fetch guard, read-only SQL, and zero forbidden patterns",
    (relPath) => {
      const src = read(relPath);

      // No server-only import (unresolvable under Vitest)
      expect(src).not.toMatch(/import\s+["']server-only["']/);

      // No console log/debug calls or debugger statements
      expect(src).not.toMatch(/\bconsole\.(log|debug)\s*\(/);
      expect(src).not.toMatch(/\bdebugger\b/);
      expect(src).toContain("process.stdout.write");

      // No SELECT *
      expect(src).not.toMatch(/\bselect\s+\*/i);

      // Guarded GET-only global fetch + startup self-test
      expect(src).toContain("globalThis.fetch =");
      expect(src).toMatch(/method\s*!==\s*"GET"/);
      expect(src).toContain("AUDIT GUARD");

      // Single-connection read-only Postgres transaction + explicit read-only assertion
      expect(src).toMatch(/max:\s*1/);
      expect(src).toMatch(/prepare:\s*false/);
      expect(src).toContain('begin("read only"');
      expect(src).toMatch(/show transaction_read_only/i);
      expect(src).toMatch(/transaction_read_only\s*!==\s*"on"/);

      // No outbound HTTP write methods or DB mutations in script source
      expect(src).not.toMatch(/\b(INSERT\s+INTO|DELETE\s+FROM|DROP\s+TABLE|TRUNCATE\s+)\b/i);
    },
  );

  it.each(WAVE1_SCRIPTS)(
    "%s uses AbortSignal.timeout(8000) and bounded SQL LIMITs",
    (relPath) => {
      const src = read(relPath);
      expect(src).toContain("AbortSignal.timeout(8000)");
      expect(src).toMatch(/\blimit\s+\d+/i);
      // No barrel imports from @/lib/katana or @/server/db
      expect(src).not.toMatch(/from\s+["'][^"']*\/lib\/katana["']/);
      expect(src).not.toMatch(/from\s+["'][^"']*\/server\/db["']/);
    },
  );

  it("preflight-qbo-and-integrations-golive.ts covers A-1..A-9, I-1..I-8, I-1b, and CLI flags", () => {
    const src = read("scripts/audit/preflight-qbo-and-integrations-golive.ts");
    for (const id of [
      "A-1",
      "A-2",
      "A-3",
      "A-4",
      "A-5",
      "A-6",
      "A-7",
      "A-8",
      "A-9",
      "I-1",
      "I-1b",
      "I-2",
      "I-3",
      "I-4",
      "I-5",
      "I-6",
      "I-7",
      "I-8",
    ]) {
      expect(src).toContain(`"${id}"`);
    }
    expect(src).toContain("--json");
    expect(src).toContain("--expect-live");
    expect(src).toContain("--export-burn-in");
    expect(src).toContain("qbo-burn-in.csv");
    expect(src).toContain("pg_try_advisory_xact_lock");
  });

  it("export-catalog-reconciliation-pack.ts covers sections A through I", () => {
    const src = read("scripts/audit/export-catalog-reconciliation-pack.ts");
    for (const file of [
      "section-a-27862-naming.csv",
      "section-b-missing-prices.csv",
      "section-c-divergent-later.csv",
      "section-d-channel-sync-failures.csv",
      "section-e-28199.csv",
      "section-f-orphans-and-30749-28227-27945.csv",
      "section-g-fin-brv-swg-72x12-photo.csv",
      "section-h-feed-missing-shipping.csv",
      "section-i-top20-parents-faq-template.csv",
    ]) {
      expect(src).toContain(file);
    }
  });

  it("verify-live-v1823.ts supports --bust and 8000ms Playwright navigation", () => {
    const src = read("scripts/audit/verify-live-v1823.ts");
    expect(src).toContain("--bust=");
    expect(src).toContain("timeout: 8000");
    expect(src).toMatch(/attempt\s*<=\s*2/);
  });
});
