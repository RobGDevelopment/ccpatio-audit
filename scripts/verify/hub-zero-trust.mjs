#!/usr/bin/env node
/**
 * verify:hub-zero-trust — Wave 4 CI gate (Red-Team Suites G-L, adapted to this repo).
 *
 *   node scripts/verify/hub-zero-trust.mjs                     # hermetic gate (CI)
 *   node scripts/verify/hub-zero-trust.mjs --live-readonly     # + GET-only live probes (.env.local)
 *   node scripts/verify/hub-zero-trust.mjs --live-readonly --woo-source=hub-db
 *   node scripts/verify/hub-zero-trust.mjs --only=php,canary
 *
 * Sections (exit 1 if any FAILs; SKIP never fails except where noted):
 *   php      Baked ccpatio-hub-shipping (v1.8.6 zero-trust contract, v1.8.7 + $25 price floor) harness on
 *            Docker php:8.2-cli + php:8.3-cli (lint, include,
 *            extract, regression mutant must FAIL, shipped ZIP when present). No Docker: FAIL on
 *            GitHub Actions, SKIP elsewhere.
 *   freight  4-zone White-Glove / NMFC packaging / destination quote suites.
 *   sync     Sync ringfence: commerce-mode non-downgrade, add-on + WAPF contracts.
 *   saga     Woo saga claim concurrency, reversal matrix, pull reconciler, integer-cent TaxJar.
 *   rbac     Partner RBAC hard-lock + SSRF gates.
 *   canary   Storefront drift canary policy + GET-only guarantees.
 *   ddl      Additive-only schema guard on the branch diff (no edited/deleted migrations, no DROP/TRUNCATE).
 *   live     (--live-readonly only) GET-only Woo probes + read-only hub DB invariants via the canary.
 *
 * Vitest sections run hermetically: dotenv-file keys are blanked and the DB URL is forced to
 * 127.0.0.1, so they can never reach a live database (matches .github/workflows/middleware.yml).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORK = join(ROOT, "tmp", "hub-zero-trust");
const NODE = process.execPath;
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const TSX = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const HARNESS = "plugin-php-harness-v186.php";
const PHP_IMAGES = ["php:8.2-cli", "php:8.3-cli"];
const IN_GHA = process.env.GITHUB_ACTIONS === "true";
const CI_DB_URL = "postgresql://postgres:postgres@127.0.0.1:5432/ccpatio";

const args = process.argv.slice(2);
const LIVE = args.includes("--live-readonly");
const WOO_SOURCE = args.find((a) => a.startsWith("--woo-source="))?.split("=")[1] ?? "env";
const ONLY = new Set(
  (args.find((a) => a.startsWith("--only="))?.split("=")[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

const watchdog = setTimeout(() => {
  console.error("HUB_ZERO_TRUST: FAIL (watchdog: 20 min exceeded)");
  process.exit(124);
}, 20 * 60_000);
watchdog.unref();

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts.timeout ?? 10 * 60_000,
    env: opts.env ?? process.env,
  });
  return {
    status: r.status,
    error: r.error ? String(r.error.message ?? r.error) : null,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
}

function parseEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[t.slice(0, eq).trim()] = v;
  }
  return out;
}

function isLocalDbUrl(raw) {
  const host = (raw ?? "").match(/@([^:/?#]+)/)?.[1] ?? "";
  return /^(localhost|127(\.\d{1,3}){3}|::1|0\.0\.0\.0)$/i.test(host);
}

/** CI-equivalent env for vitest: dotenv-file keys blanked (setup-env only fills undefined keys). */
function hermeticEnv() {
  const env = { ...process.env };
  for (const file of [".env.test.local", ".env.local"]) {
    for (const key of Object.keys(parseEnvFile(join(ROOT, file)))) {
      // Always blank dotenv-file keys so a developer shell that already exported
      // .env.local (or Windows User env) cannot shadow hermetic vitest stubs —
      // e.g. PIM_SESSION_SECRET / PRIMEVIEW_HANDOFF_TOKEN would beat GHL_EMBED_SECRET
      // in resolveExpectedPrimeviewHandoffToken and fail the partner RBAC suite.
      env[key] = "";
    }
  }
  for (const key of ["POSTGRES_URL", "DATABASE_URL"]) {
    if (!isLocalDbUrl(env[key])) env[key] = CI_DB_URL;
  }
  Object.assign(env, {
    CI: "true",
    RUN_DB_TESTS: "0",
    ALLOW_LIVE_DB_TESTS: "",
    NEXT_PUBLIC_SUPABASE_URL: env.NEXT_PUBLIC_SUPABASE_URL || "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "ci-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY || "ci-service-role",
    // Force the legacy fallback secret the partner handoff unit test stubs against.
    GHL_EMBED_SECRET: "ci-ghl-embed-secret",
    PRIMEVIEW_HANDOFF_TOKEN: "",
    PRIMEVIEW_HANDOFF_SIGNING_SECRET: "",
    PIM_SESSION_SECRET: "",
  });
  return env;
}

function tail(text, n = 25) {
  return text.trimEnd().split(/\r?\n/).slice(-n).join("\n");
}

const results = [];

async function section(id, title, fn) {
  if (ONLY.size > 0 && !ONLY.has(id)) return;
  const started = Date.now();
  console.log(`\n== [${id}] ${title} ==`);
  let res;
  try {
    res = await fn();
  } catch (error) {
    res = { status: "FAIL", detail: `threw: ${error instanceof Error ? error.message : String(error)}` };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  for (const line of res.lines ?? []) console.log(`   ${line}`);
  console.log(`-- [${id}] ${res.status} (${secs}s): ${res.detail}`);
  results.push({ id, title, status: res.status, secs, detail: res.detail });
}

function vitestSection(files) {
  return () => {
    const missing = files.filter((f) => !existsSync(join(ROOT, f)));
    if (missing.length > 0) return { status: "FAIL", detail: `missing suites: ${missing.join(", ")}` };
    mkdirSync(WORK, { recursive: true });
    const report = join(WORK, `vitest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
    const r = run(NODE, [VITEST, "run", ...files, "--reporter=dot", "--reporter=json", `--outputFile.json=${report}`], {
      env: hermeticEnv(),
    });
    let json = null;
    try {
      json = JSON.parse(readFileSync(report, "utf8"));
    } catch {
      json = null;
    }
    if (!json) {
      return { status: "FAIL", detail: `vitest produced no report (exit ${r.status}${r.error ? `, ${r.error}` : ""})`, lines: tail(r.out).split("\n") };
    }
    const rootPosix = `${ROOT.replace(/\\/g, "/")}/`;
    const rel = (name) => String(name).replace(/\\/g, "/").replace(rootPosix, "");
    const failed = [];
    const skipped = [];
    for (const file of json.testResults ?? []) {
      for (const a of file.assertionResults ?? []) {
        if (a.status === "failed") failed.push(`${rel(file.name)} > ${a.fullName}`);
        if (a.status === "pending" || a.status === "skipped" || a.status === "todo") skipped.push(`${rel(file.name)} > ${a.fullName}`);
      }
      if ((file.assertionResults ?? []).length === 0 && file.status === "failed") {
        failed.push(`${rel(file.name)}: ${String(file.message ?? "suite failed").split("\n")[0]}`);
      }
    }
    const counts = `files=${files.length} tests=${json.numTotalTests} passed=${json.numPassedTests} failed=${json.numFailedTests} skipped=${json.numPendingTests + (json.numTodoTests ?? 0)}`;
    const ok = r.status === 0 && json.success && failed.length === 0;
    return {
      status: ok ? "PASS" : "FAIL",
      detail: counts,
      lines: [
        ...skipped.slice(0, 10).map((s) => `[SKIP] ${s}`),
        ...(ok ? [] : [...failed.slice(0, 20).map((f) => `[FAIL] ${f}`), ...(failed.length === 0 ? tail(r.out).split("\n") : [])]),
      ],
    };
  };
}

// ---------------------------------------------------------------------------
// php: baked v1.8.6 harness on Docker PHP 8.2 + 8.3
// ---------------------------------------------------------------------------

function dockerAvailable() {
  const r = run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 30_000 });
  return r.status === 0 ? r.out.trim() : null;
}

function dockerPhp(image, dir, phpArgs, env = {}) {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return run("docker", ["run", "--rm", ...envArgs, "-v", `${dir}:/work`, image, "php", ...phpArgs], { timeout: 5 * 60_000 });
}

function shippedZipPath() {
  const candidates = [process.env.CCPATIO_V186_ZIP, join(homedir(), "Downloads", "ccpatio-hub-shipping-v1.8.6.zip")];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    } else if (entry === name) {
      return p;
    }
  }
  return null;
}

function extractZipPhp(zip, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  // bsdtar (Windows 10+, macOS) reads zip; Linux runners have unzip.
  let r = run("tar", ["-xf", zip, "-C", dest], { timeout: 60_000 });
  if (r.status !== 0) r = run("unzip", ["-o", "-q", zip, "-d", dest], { timeout: 60_000 });
  if (r.status !== 0) return { php: null, error: tail(r.out, 3) };
  return { php: findFile(dest, "ccpatio-hub-shipping.php"), error: null };
}

function harnessVerdict(r) {
  const fails = r.out.split(/\r?\n/).filter((l) => l.startsWith("[FAIL]"));
  const summary = r.out.match(/harness_load_mode=\S+ php=\S+ assertions=\d+ failed=\d+/)?.[0] ?? "(no summary)";
  const ok = r.status === 0 && r.out.includes("V186_HARNESS_OK") && r.out.includes("SUITE_C_PHP_OK") && fails.length === 0;
  return { ok, summary, fails };
}

function semverGte(ver, min) {
  if (!ver || !min) return false;
  const a = String(ver).split(".").map((n) => Number.parseInt(n, 10));
  const b = String(min).split(".").map((n) => Number.parseInt(n, 10));
  if (a.length !== 3 || b.length !== 3 || a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

async function phpSection() {
  const lines = [];
  const docker = dockerAvailable();
  if (!docker) {
    return IN_GHA
      ? { status: "FAIL", detail: "Docker unavailable on GitHub Actions; the PHP 8.2/8.3 harness is mandatory in CI." }
      : { status: "SKIP", detail: "Docker unavailable locally; PHP 8.2/8.3 harness not executed (CI runs it)." };
  }
  lines.push(`docker server ${docker}`);
  const dir = join(WORK, "php");
  mkdirSync(dir, { recursive: true });
  const bake = run(NODE, [TSX, "scripts/verify/bake-hub-shipping-php.ts", join(dir, "ccpatio-hub-shipping.php")], { timeout: 120_000 });
  const baked = (() => {
    try {
      return JSON.parse(bake.out.trim().split(/\r?\n/).pop() ?? "");
    } catch {
      return null;
    }
  })();
  if (bake.status !== 0 || !baked) return { status: "FAIL", detail: "bake failed", lines: tail(bake.out).split("\n") };
  lines.push(`baked ${baked.version} build=${baked.build} bytes=${baked.bytes} v186=${baked.v186} v187=${baked.v187}`);
  // v1.8.7 (PR #13.1) = the v1.8.6 zero-trust contract + the $25 price_floor_edit_guard.
  // PR #19 restores strict monotonic v1.8.x (rejects the non-monotonic 1.0.3 exception from PR #18).
  const versionCarriesZeroTrust = /^1\.8\.(?:[6-9]|[1-9][0-9]+)$/.test(baked.version);
  if (!versionCarriesZeroTrust || baked.v186 !== true) return { status: "FAIL", detail: "baked plugin does not carry the v1.8.6 zero-trust contract", lines };
  if (baked.version !== "1.8.6" && baked.v187 !== true) return { status: "FAIL", detail: `baked plugin v${baked.version} is missing the v1.8.7 price_floor_edit_guard`, lines };
  writeFileSync(join(dir, HARNESS), readFileSync(join(ROOT, "scripts", "ops", HARNESS)));
  const bakedSrc = readFileSync(join(dir, "ccpatio-hub-shipping.php"), "utf8");

  const failures = [];
  const check = (label, ok, extra = "") => {
    lines.push(`${ok ? "[PASS]" : "[FAIL]"} ${label}${extra ? ` :: ${extra}` : ""}`);
    if (!ok) failures.push(label);
  };

  for (const image of PHP_IMAGES) {
    for (const f of ["ccpatio-hub-shipping.php", HARNESS]) {
      const r = dockerPhp(image, dir, ["-l", `/work/${f}`]);
      check(`${image} php -l ${f}`, r.status === 0 && /No syntax errors detected/i.test(r.out), r.status === 0 ? "" : tail(r.out, 3));
    }
    const h = harnessVerdict(dockerPhp(image, dir, [`/work/${HARNESS}`]));
    check(`${image} harness (include/auto) on baked v${baked.version}`, h.ok && /harness_load_mode=(include|extract)/.test(h.summary), `${h.summary}${h.fails.length ? ` | ${h.fails.slice(0, 3).join(" | ")}` : ""}`);
  }
  const ex = harnessVerdict(dockerPhp("php:8.3-cli", dir, [`/work/${HARNESS}`], { CCPATIO_HARNESS_MODE: "extract" }));
  check("php:8.3-cli harness extract mode", ex.ok && ex.summary.includes("harness_load_mode=extract"), ex.summary);

  const mutated = bakedSrc.replace("$allow_commerce_downgrade = false ) {", "$allow_commerce_downgrade = true ) {");
  if (mutated === bakedSrc) {
    check("regression mutant prepared (silent commerce downgrade)", false, "anchor not found in baked PHP");
  } else {
    writeFileSync(join(dir, "mutant-ccpatio-hub-shipping.php"), mutated, "utf8");
    const m = dockerPhp("php:8.2-cli", dir, [`/work/${HARNESS}`], { CCPATIO_BAKED_PHP: "/work/mutant-ccpatio-hub-shipping.php" });
    check("php:8.2-cli harness REJECTS silent ecommerce->showroom downgrade mutant", m.status !== 0 && m.out.includes("V186_HARNESS_FAIL"), m.out.match(/failed=\d+/)?.[0] ?? `exit ${m.status}`);
  }

  const zip = shippedZipPath();
  if (!zip) {
    lines.push("[SKIP] shipped ccpatio-hub-shipping-v1.8.6.zip not present (set CCPATIO_V186_ZIP to gate the release artifact)");
  } else {
    const { php, error } = extractZipPhp(zip, join(WORK, "zip"));
    if (!php) {
      check(`shipped zip extracts ccpatio-hub-shipping.php (${zip})`, false, error ?? "php file not found in zip");
    } else {
      const src = readFileSync(php, "utf8");
      const headerVer = src.match(/Version:\s*([0-9]+\.[0-9]+\.[0-9]+)\b/)?.[1] ?? null;
      const metaVer =
        src.match(
          /content="([0-9]+\.[0-9]+\.[0-9]+)-(?:(?:pbr3d-)?zero-trust|airgap-a2-legacy-w3d|airgap-a2-hub32-w3d|airgap-a2-ux-polish)"/,
        )?.[1] ?? null;
      check(
        "shipped zip header Version >= 1.8.6 + build meta >= 1.8.6",
        semverGte(headerVer, "1.8.6") && semverGte(metaVer, "1.8.6"),
        `header=${headerVer ?? "missing"} meta=${metaVer ?? "missing"}`,
      );
      writeFileSync(join(dir, "shipped-ccpatio-hub-shipping.php"), src, "utf8");
      const z = harnessVerdict(dockerPhp("php:8.3-cli", dir, [`/work/${HARNESS}`], { CCPATIO_BAKED_PHP: "/work/shipped-ccpatio-hub-shipping.php" }));
      check(`php:8.3-cli harness on SHIPPED v${headerVer ?? "unknown"} zip`, z.ok, `${z.summary}${z.fails.length ? ` | ${z.fails.slice(0, 3).join(" | ")}` : ""}`);
    }
  }
  return {
    status: failures.length === 0 ? "PASS" : "FAIL",
    detail: failures.length === 0 ? `${lines.filter((l) => l.startsWith("[PASS]")).length} PHP checks on ${PHP_IMAGES.join(" + ")}` : `${failures.length} PHP check(s) failed`,
    lines,
  };
}

// ---------------------------------------------------------------------------
// ddl: additive-only schema guard on the branch diff
// ---------------------------------------------------------------------------

function ddlSection() {
  const lines = [];
  const explicit = (process.env.HUB_ZERO_TRUST_BASE ?? "").trim();
  const candidates = [
    explicit && !/^0+$/.test(explicit) ? explicit : null,
    process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : null,
    "origin/main",
  ].filter(Boolean);
  const base = candidates.find((ref) => run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0);
  if (!base) return { status: "FAIL", detail: `no diff base resolvable (tried ${candidates.join(", ")}); fetch history (fetch-depth: 0)` };
  const mb = run("git", ["merge-base", base, "HEAD"]);
  if (mb.status !== 0) return { status: "FAIL", detail: `git merge-base ${base} HEAD failed: ${tail(mb.out, 2)}` };
  const mergeBase = mb.out.trim();
  const diff = run("git", ["diff", "--name-status", "--no-renames", `${mergeBase}`, "--", "src/server/db/migrations", "drizzle"]);
  const entries = diff.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.split(/\t/))
    .filter(([, p]) => p && /\.sql$/i.test(p));
  const failures = [];
  for (const [status, path] of entries) {
    if (status !== "A") {
      failures.push(`${status} ${path} (existing migrations are immutable)`);
      continue;
    }
    const body = existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8").replace(/--.*$/gm, "") : "";
    const hit = body.match(/\b(DROP\s+(TABLE|COLUMN|SCHEMA|TYPE|VIEW)|TRUNCATE|DELETE\s+FROM|ALTER\s+COLUMN\s+\S+\s+TYPE|RENAME\s+(COLUMN|TO))\b/i);
    if (hit) failures.push(`A ${path} contains destructive DDL "${hit[0]}"`);
    else lines.push(`[PASS] A ${path} additive`);
  }
  const workflows = join(ROOT, ".github", "workflows");
  if (existsSync(workflows)) {
    for (const f of readdirSync(workflows)) {
      if (/drizzle-kit\s+push|db:push/.test(readFileSync(join(workflows, f), "utf8"))) failures.push(`.github/workflows/${f} runs drizzle-kit push`);
    }
  }
  lines.unshift(`base=${base} merge-base=${mergeBase.slice(0, 12)} migration .sql changes=${entries.length}`);
  for (const f of failures) lines.push(`[FAIL] ${f}`);
  return {
    status: failures.length === 0 ? "PASS" : "FAIL",
    detail: failures.length === 0 ? `additive-only (${entries.length} migration change(s), no drizzle-kit push in CI)` : `${failures.length} destructive/immutable violation(s)`,
    lines,
  };
}

// ---------------------------------------------------------------------------
// live: GET-only probes (opt-in)
// ---------------------------------------------------------------------------

function liveSection() {
  const fileEnv = { ...parseEnvFile(join(ROOT, ".env.test.local")), ...parseEnvFile(join(ROOT, ".env.local")) };
  const env = { ...fileEnv, ...process.env };
  if (!env.POSTGRES_URL) return { status: "FAIL", detail: "POSTGRES_URL not set (.env.local missing?)" };
  if (isLocalDbUrl(env.POSTGRES_URL) && fileEnv.POSTGRES_URL && !isLocalDbUrl(fileEnv.POSTGRES_URL)) {
    env.POSTGRES_URL = fileEnv.POSTGRES_URL;
  }
  const r = run(NODE, [TSX, "scripts/verify/hub-zero-trust-live.ts", `--woo-source=${WOO_SOURCE}`], { env, timeout: 120_000 });
  const line = r.out.split(/\r?\n/).find((l) => l.startsWith("HUB_ZERO_TRUST_LIVE_REPORT "));
  if (!line) return { status: "FAIL", detail: `live probe produced no report (exit ${r.status})`, lines: tail(r.out).split("\n") };
  const rep = JSON.parse(line.slice("HUB_ZERO_TRUST_LIVE_REPORT ".length));
  const c = rep.canary;
  const lines = [
    `woo-source=${rep.wooSource} host=${rep.host} GET-only requests=${rep.getOnly.requests} violations=${rep.getOnly.violations.length} hub-db read-only proven=${rep.hubDbReadOnlyProven}`,
    `invariants ${JSON.stringify(rep.invariants)}`,
  ];
  if (c) {
    lines.push(`webhooks ${JSON.stringify(c.webhooks)}`);
    lines.push(`catalog #626 ${JSON.stringify(c.catalog)} wapf ${JSON.stringify(c.wapf)}`);
    for (const f of c.findings) lines.push(`${f.severity === "P0" ? "[FAIL]" : "[WARN]"} ${f.severity} ${f.code} ${f.subject}: ${f.detail}`);
  }
  for (const e of rep.errors) lines.push(`[FAIL] ${e}`);
  for (const v of rep.getOnly.violations) lines.push(`[FAIL] GET-only violation ${v}`);
  const ok = r.status === 0 && rep.exit === 0;
  return {
    status: ok ? "PASS" : "FAIL",
    detail: c ? `${rep.host}: P0=${c.counts.P0} P1=${c.counts.P1}${rep.errors.length ? ` errors=${rep.errors.length}` : ""}` : `probe errors: ${rep.errors.join("; ")}`,
    lines,
  };
}

// ---------------------------------------------------------------------------

console.log(`verify:hub-zero-trust  root=${ROOT}  mode=${LIVE ? `live-readonly (woo-source=${WOO_SOURCE})` : "hermetic"}  gha=${IN_GHA}  node=${process.version}`);

await section("php", "Baked plugin PHP harness, v1.8.6+ zero-trust contract (Docker PHP 8.2 + 8.3)", phpSection);
await section(
  "freight",
  "4-zone White-Glove freight / NMFC packaging quotes",
  vitestSection([
    "tests/shipping-four-zone-and-packaging.test.ts",
    "tests/shipping-destination-zip-quote.test.ts",
    "tests/multi-item-packaging-and-addon-ship-alignment.test.ts",
  ]),
);
await section(
  "sync",
  "Sync ringfence / add-on / WAPF non-downgrade",
  vitestSection([
    "tests/plugin-v186-zero-trust.test.ts",
    "tests/plugin-v186-zero-trust-runtime.test.ts",
    "tests/plugin-v183-wapf-dekton-validator.test.ts",
    "tests/plugin-v180-two-mode-commerce-and-hydration.test.ts",
    "tests/top-addon-migration-to-hub-json.test.ts",
    "tests/mia-addons-woo-waf-and-db-stability.test.ts",
  ]),
);
await section(
  "saga",
  "Saga concurrency / reversal matrix / integer-cent tax",
  vitestSection([
    "tests/woo-saga-concurrency-reversals-and-reconciler.test.ts",
    "tests/woo-webhook-route.test.ts",
    "tests/woo-webhook-receiver.test.ts",
    "tests/woo-order-saga.test.ts",
    "tests/woo-post-payment-edit.test.ts",
    "tests/woo-shipping-bridge-and-taxjar.test.ts",
    "tests/woo-static-guards.test.ts",
  ]),
);
await section(
  "rbac",
  "Partner RBAC / SSRF hard-lock",
  vitestSection([
    "tests/rbac-partner-hardlock.test.ts",
    "tests/primeview-handoff-portal.test.ts",
    "tests/sectional-bundle-and-partner-access.test.ts",
  ]),
);
await section("canary", "Storefront drift canary policy + GET-only guarantees", vitestSection(["tests/storefront-drift-canary.test.ts"]));
await section("ddl", "Zero-DDL / additive-only schema guard", ddlSection);
if (LIVE) await section("live", "Live read-only probes (GET-only Woo, read-only hub DB)", liveSection);

const failed = results.filter((r) => r.status === "FAIL");
console.log("\n== verify:hub-zero-trust summary ==");
for (const r of results) console.log(`${r.status.padEnd(4)}  ${r.id.padEnd(8)} ${r.secs.padStart(6)}s  ${r.detail}`);
console.log(
  `HUB_ZERO_TRUST: ${failed.length === 0 ? "PASS" : "FAIL"} (${results.filter((r) => r.status === "PASS").length} pass, ${results.filter((r) => r.status === "SKIP").length} skip, ${failed.length} fail)`,
);
process.exitCode = failed.length === 0 ? 0 : 1;
