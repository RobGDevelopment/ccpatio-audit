#!/usr/bin/env node
// Journal parity check (read-only, no DB access).
//
// Fails when:
//   - a src/server/db/migrations/*.sql file has no matching `tag` in meta/_journal.json
//   - a journal entry points at a .sql file that does not exist
//   - a tag appears more than once
//   - `idx` is not 0..n-1 in order
//   - `when` is not strictly increasing
//   - `version` is not "7"
//
// Usage: node scripts/verify/journal-parity.mjs [migrationsDir]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationsDir = path.resolve(
  process.argv[2] ?? path.join(repoRoot, "src", "server", "db", "migrations"),
);
const journalPath = path.join(migrationsDir, "meta", "_journal.json");

const problems = [];

let journal;
try {
  journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
} catch (err) {
  console.error(`journal-parity: cannot read ${journalPath}: ${err.message}`);
  process.exit(1);
}

const entries = Array.isArray(journal?.entries) ? journal.entries : [];
if (entries.length === 0) problems.push("journal has no entries");

const sqlStems = fs
  .readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .map((name) => name.slice(0, -".sql".length))
  .sort();

const tagCounts = new Map();
let prevWhen = -Infinity;

entries.forEach((entry, i) => {
  const label = `entry[${i}] (${entry?.tag ?? "no tag"})`;
  if (entry?.idx !== i) problems.push(`${label}: idx ${entry?.idx} expected ${i}`);
  if (entry?.version !== "7") problems.push(`${label}: version ${JSON.stringify(entry?.version)} expected "7"`);
  if (typeof entry?.when !== "number" || !Number.isFinite(entry.when)) {
    problems.push(`${label}: when is not a number`);
  } else {
    if (entry.when <= prevWhen) {
      problems.push(`${label}: when ${entry.when} is not greater than previous ${prevWhen}`);
    }
    prevWhen = entry.when;
  }
  if (typeof entry?.tag === "string") {
    tagCounts.set(entry.tag, (tagCounts.get(entry.tag) ?? 0) + 1);
  } else {
    problems.push(`${label}: tag missing`);
  }
});

for (const [tag, count] of tagCounts) {
  if (count > 1) problems.push(`tag ${tag} appears ${count} times`);
}

const sqlSet = new Set(sqlStems);
const missing = sqlStems.filter((stem) => !tagCounts.has(stem));
const orphaned = [...tagCounts.keys()].filter((tag) => !sqlSet.has(tag)).sort();
for (const stem of missing) problems.push(`missing journal entry for ${stem}.sql`);
for (const tag of orphaned) problems.push(`journal tag ${tag} has no .sql file`);

const summary = {
  sql_files: sqlStems.length,
  journal_entries: entries.length,
  missing: missing.length,
  orphaned: orphaned.length,
  last: entries.length ? { idx: entries.at(-1).idx, tag: entries.at(-1).tag, when: entries.at(-1).when } : null,
};

if (problems.length > 0) {
  for (const problem of problems) console.error(`journal-parity: FAIL ${problem}`);
  console.error(`journal-parity: ${JSON.stringify(summary)}`);
  process.exit(1);
}

console.log(`journal-parity: PASS ${JSON.stringify(summary)}`);
