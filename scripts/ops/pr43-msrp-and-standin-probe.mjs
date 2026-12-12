#!/usr/bin/env node
/**
 * PR #43 read-only probe via compiled TS helpers.
 * Prefer: npx tsx scripts/ops/pr43-msrp-probe.ts
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(__dirname, "pr43-msrp-probe.ts");
const r = spawnSync("npx", ["tsx", target], {
  stdio: "inherit",
  shell: true,
  env: process.env,
});
process.exit(r.status ?? 1);
