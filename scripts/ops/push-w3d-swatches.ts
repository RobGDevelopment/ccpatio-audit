/**
 * Push W3D swatches from Hub to WordPress (ccpatio-hub-shipping v1.8.22+).
 *
 * Default is a LOCAL dry run: builds, validates and signs the request and prints
 * a preview. No network call is made unless --remote-dry-run or --execute is passed.
 *
 *   npx tsx scripts/ops/push-w3d-swatches.ts                       # local dry run, full 32-row seed
 *   npx tsx scripts/ops/push-w3d-swatches.ts --labels="Canvas Navy,Aura"
 *   npx tsx scripts/ops/push-w3d-swatches.ts --file=tmp/new-fabric.json
 *   npx tsx scripts/ops/push-w3d-swatches.ts --tombstone="Crush Ash"
 *   npx tsx scripts/ops/push-w3d-swatches.ts --purge-ids=27660,30749
 *   npx tsx scripts/ops/push-w3d-swatches.ts --purge-only --purge-ids=30749
 *
 * Network modes (load env first: npx dotenv -e .env.local -- tsx ...):
 *   --remote-dry-run   signed POST with dry_run:true. NOT write-free: WordPress still
 *                      updates its sync_state option, sync lock and nonce transient.
 *   --execute          live upsert + PDP cache purge.
 *
 * Target: --base-url=https://... or WOOCOMMERCE_URL (default https://www.ccpatio.com).
 * Secret: WOO_SHIPPING_QUOTE_SECRET (the value baked into the plugin's shared_secret),
 *         else the Hub's derived fallback. Never printed.
 */
import { readFileSync } from "node:fs";
import {
  buildW3dRegistrySubsetPush,
  buildW3dSeedSwatchPush,
  pushW3dSwatchesToWordPress,
  W3dSwatchPushValidationError,
  w3dTombstones,
  type PushW3dSwatchesResult,
} from "../../src/server/shipping/w3d-swatch-hub-push";

const DEFAULT_BASE_URL = "https://www.ccpatio.com";
const PREVIEW_SECRET = "local-dry-run-preview-secret";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string): string | undefined => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function usage(): never {
  console.log(
    [
      "push-w3d-swatches (default: local dry run, no network)",
      "  --labels=A,B        registry subset instead of full 32-row seed",
      "  --file=path.json    custom rows ([...] or { swatches: [...] })",
      "  --tombstone=A,B     add { label, removed: true } rows",
      "  --purge-ids=1,2     purge_product_ids",
      "  --purge-only        send no swatches, only purge ids",
      "  --base-url=https:// target (else WOOCOMMERCE_URL, else www.ccpatio.com)",
      "  --remote-dry-run    signed POST, dry_run:true (WP still writes sync state)",
      "  --execute           live upsert",
    ].join("\n"),
  );
  process.exit(0);
}

async function resolveSecret(remote: boolean): Promise<{ secret: string; source: string }> {
  const explicit = process.env.WOO_SHIPPING_QUOTE_SECRET?.trim();
  if (explicit) return { secret: explicit, source: "WOO_SHIPPING_QUOTE_SECRET" };
  if (!remote) return { secret: PREVIEW_SECRET, source: "preview (no env secret; signature is illustrative)" };
  const { resolveWooShippingQuoteSecret } = await import("../../src/server/shipping/woo-checkout-quote");
  const r = resolveWooShippingQuoteSecret();
  return { secret: r.secret, source: r.source };
}

function printResult(r: PushW3dSwatchesResult, secretSource: string): void {
  const line = (k: string, v: unknown) => console.log(`${k.padEnd(15)} ${v}`);
  console.log("");
  console.log(`== W3D swatch push · ${r.mode.toUpperCase()} ==`);
  line("endpoint", r.endpoint);
  line("rows", `${r.rowCount} (${r.tombstoneCount} tombstone)`);
  line("purge_ids", r.purgeProductIds.length ? r.purgeProductIds.join(",") : "(all phase-1 PDPs on success)");
  line("secret", secretSource);
  line("timestamp", r.request.timestamp);
  line("nonce", r.request.nonce);
  line("signature", `${r.request.signature.slice(0, 16)}...`);
  line("body_bytes", Buffer.byteLength(r.request.rawBody, "utf8"));
  line("posted", r.posted ? "YES" : "no (local only)");

  if (!r.posted) {
    console.log("");
    console.log("-- payload preview --");
    const preview = JSON.parse(r.request.rawBody) as { swatches?: unknown[] };
    for (const row of (preview.swatches ?? []).slice(0, 6)) console.log(JSON.stringify(row));
    if ((preview.swatches?.length ?? 0) > 6) console.log(`... +${preview.swatches!.length - 6} more`);
    console.log("");
    console.log("No network call made. Add --remote-dry-run or --execute to POST.");
    return;
  }

  const res = r.response ?? {};
  console.log("");
  line("http", r.httpStatus ?? "(no response)");
  line("shape", res.shape ?? "-");
  line("persisted", res.persisted ?? "-");
  line("synced", res.synced ?? "-");
  line("ok", res.ok ?? "-");
  line("failed", res.failed?.length ? "" : "[]");
  for (const f of res.failed ?? []) console.log(`  - ${f.label ?? "?"}: ${f.error ?? "?"}`);
  line("last_good_hash", res.last_good_hash ? `${res.last_good_hash.slice(0, 16)}...` : "(empty)");
  line("hash", res.hash ? `${res.hash.slice(0, 16)}...` : "-");
  line("plugin_ver", res.plugin_ver ?? "-");
  if (r.error) line("ERROR", r.error);
}

async function main(): Promise<void> {
  if (flag("help") || flag("h")) usage();

  const execute = flag("execute");
  const remoteDryRun = flag("remote-dry-run");
  if (execute && remoteDryRun) throw new Error("pass only one of --execute / --remote-dry-run");
  const remote = execute || remoteDryRun;

  let swatches: unknown[] | undefined;
  if (!flag("purge-only")) {
    const labels = list(opt("labels"));
    const tombs = list(opt("tombstone"));
    const file = opt("file");
    if (file) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      swatches = Array.isArray(parsed) ? parsed : (parsed as { swatches?: unknown[] }).swatches;
      if (!Array.isArray(swatches)) throw new Error(`--file ${file}: expected an array or { swatches: [] }`);
    } else if (labels.length || tombs.length) {
      swatches = [];
    } else {
      swatches = buildW3dSeedSwatchPush();
    }
    if (labels.length) swatches.push(...buildW3dRegistrySubsetPush(labels));
    if (tombs.length) swatches.push(...w3dTombstones(tombs));
  }

  const purgeProductIds = list(opt("purge-ids")).map((s) => {
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`--purge-ids: "${s}" is not a positive integer`);
    return n;
  });

  const baseUrl = opt("base-url") ?? process.env.WOOCOMMERCE_URL?.trim() ?? DEFAULT_BASE_URL;
  const { secret, source } = await resolveSecret(remote);
  if (remote && !secret) throw new Error("no shared secret: set WOO_SHIPPING_QUOTE_SECRET (load .env.local)");

  if (remote) {
    console.log(
      execute
        ? `!! EXECUTE: live upsert to ${baseUrl}`
        : `!! REMOTE DRY RUN to ${baseUrl}: no swatch upsert, but WP still writes sync_state/lock/nonce`,
    );
  }

  const result = await pushW3dSwatchesToWordPress({
    baseUrl,
    sharedSecret: secret,
    swatches,
    purgeProductIds,
    dryRun: !remote,
    remoteDryRun,
    timeoutMs: 15_000,
  });
  printResult(result, source);
  if (result.error || (result.posted && result.response?.ok === false && result.response?.persisted !== true)) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  if (e instanceof W3dSwatchPushValidationError) {
    console.error("REJECTED (nothing sent):");
    for (const err of e.errors) console.error(`  - ${err}`);
  } else {
    console.error(e instanceof Error ? e.message : e);
  }
  process.exit(1);
});
