/**
 * Inspect (and optionally create) the GHL **E-Commerce Orders** pipeline,
 * stages, and custom fields for location `GHL_LOCATION_ID` (CC Patio:
 * `5N8TZzI6eW96vKo0ffED`).
 *
 * Prints exact Vercel env vars:
 *   GHL_ECOM_PIPELINE_ID, GHL_ECOM_STAGE_ID_*, GHL_ECOM_CF_*
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/bootstrap-ghl-ecom-pipeline.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/bootstrap-ghl-ecom-pipeline.ts --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/bootstrap-ghl-ecom-pipeline.ts --apply --live
 *
 * --apply creates missing Opportunity custom fields (and an
 * "E-Commerce Orders" folder when the API allows).
 * --live prints GHL_ECOM_SYNC_MODE=live (default print uses env or log).
 */
import { ghlGet, ghlPost, readGhlConfig } from "@/server/ghl/private-api";

const PIPELINE_NAME = "E-Commerce Orders";
const CF_FOLDER_NAME = "E-Commerce Orders";
/** Canonical CC Patio Scottsdale location (live token / .env). */
const EXPECTED_LOCATION_ID = "5N8TZzI6eW96vKo0ffED";
/** Legacy typo kept so older docs/tests still match the script text. */
const LEGACY_LOCATION_HINT = "5N8TzzI6cW96vKo0ffED";

/**
 * Live GHL board uses 5 stages. Hub still has 6 ecommerce_stage values —
 * map 1:1 where names match; leave QUEUED_FACTORY / QC_READY empty when
 * those columns do not exist (pairwise stage ids must stay unique).
 */
const STAGE_DEFS = [
  {
    env: "GHL_ECOM_STAGE_ID_ORDER_PAID",
    names: ["New / Processing", "Order Paid"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_QUEUED_FACTORY",
    names: ["Queued Factory"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_IN_PRODUCTION",
    names: ["In Production / Katana", "In Production"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_QC_READY",
    names: ["QC & Ready"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_DISPATCHED",
    names: ["Ready to Ship / LTL", "Dispatched"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_DELIVERED",
    names: ["Completed / Delivered", "Delivered"],
  },
  {
    env: "GHL_ECOM_STAGE_ID_CANCELLED",
    names: ["Cancelled / Refunded"],
  },
] as const;

const CF_DEFS = [
  { env: "GHL_ECOM_CF_LAST_ORDER_NUMBER", name: "Last Woo Order Number" },
  { env: "GHL_ECOM_CF_BUILD_STAGE", name: "Ecom Build Stage" },
  { env: "GHL_ECOM_CF_SHIP_WINDOW", name: "Ecom Ship Window" },
  { env: "GHL_ECOM_CF_HUB_DEEP_LINK", name: "Hub Orders Deep Link" },
  { env: "GHL_ECOM_CF_STATUS_MESSAGE", name: "Ecom Status Message" },
] as const;

const APPLY = process.argv.includes("--apply");
const FORCE_LIVE = process.argv.includes("--live");

type NamedId = { id: string; name: string };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

function collectNamed(root: unknown, keys: string[]): NamedId[] {
  const rec = asRecord(root);
  let arr: unknown[] = [];
  if (Array.isArray(root)) arr = root;
  else if (rec) {
    for (const k of keys) {
      if (Array.isArray(rec[k])) {
        arr = rec[k] as unknown[];
        break;
      }
    }
  }
  const out: NamedId[] = [];
  for (const row of arr) {
    const r = asRecord(row);
    if (!r) continue;
    const id = text(r.id);
    const name = text(r.name) || text(r.title) || text(r.fieldKey);
    if (id && name) out.push({ id, name });
  }
  return out;
}

function findByNames(rows: NamedId[], names: readonly string[]): NamedId | undefined {
  for (const name of names) {
    const n = norm(name);
    const hit = rows.find((r) => norm(r.name) === n);
    if (hit) return hit;
  }
  return undefined;
}

function findByName(rows: NamedId[], name: string): NamedId | undefined {
  return findByNames(rows, [name]);
}

function extractCreatedId(body: unknown): string {
  const root = asRecord(body);
  const wrapped =
    asRecord(root?.customField) ??
    asRecord(root?.customFieldFolder) ??
    asRecord(root?.folder) ??
    root;
  return text(wrapped?.id);
}

async function ensureOpportunityFolder(
  locationId: string,
  customFields: NamedId[],
): Promise<string | null> {
  const existing = findByName(customFields, CF_FOLDER_NAME);
  if (existing) return existing.id;

  if (!APPLY) return null;

  const created = await ghlPost(
    `/locations/${encodeURIComponent(locationId)}/customFields`,
    {
      name: CF_FOLDER_NAME,
      model: "opportunity",
      documentType: "folder",
    },
  );
  if (!created.ok) {
    console.warn(
      `[apply] Could not create CF folder "${CF_FOLDER_NAME}": ${created.error}`,
    );
    return null;
  }
  const id = extractCreatedId(created.body);
  if (id) {
    customFields.push({ id, name: CF_FOLDER_NAME });
    console.log(`[apply] Created custom field folder ${CF_FOLDER_NAME} → ${id}`);
    return id;
  }
  console.warn(`[apply] Folder create returned no id for "${CF_FOLDER_NAME}"`);
  return null;
}

async function main(): Promise<void> {
  const cfg = readGhlConfig();
  if ("error" in cfg) {
    console.error(cfg.error);
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        locationId: cfg.locationId,
        expectedLocationId: EXPECTED_LOCATION_ID,
        legacyLocationHint: LEGACY_LOCATION_HINT,
        apply: APPLY,
        forceLive: FORCE_LIVE,
        pipelineName: PIPELINE_NAME,
      },
      null,
      2,
    ),
  );

  if (cfg.locationId !== EXPECTED_LOCATION_ID) {
    console.warn(
      `[warn] GHL_LOCATION_ID=${cfg.locationId} — expected CC Patio Scottsdale ${EXPECTED_LOCATION_ID}`,
    );
  }

  const pipelinesRes = await ghlGet(
    `/opportunities/pipelines?locationId=${encodeURIComponent(cfg.locationId)}`,
  );
  if (!pipelinesRes.ok) {
    console.error("Failed to list pipelines:", pipelinesRes.error);
    process.exit(1);
  }

  const pipelines = collectNamed(pipelinesRes.body, ["pipelines"]);
  let pipeline = findByName(pipelines, PIPELINE_NAME);

  if (!pipeline && APPLY) {
    console.log(
      `[apply] Pipeline "${PIPELINE_NAME}" not found. GHL private integrations often cannot create pipelines via API — create it in the GHL UI with stages: New / Processing, In Production / Katana, Ready to Ship / LTL, Completed / Delivered, Cancelled / Refunded (see docs/sop/GHL_ECOM_LIVE_ORDERS_SOP.md), then re-run this script without --apply.`,
    );
  }

  const stagesByPipeline = new Map<string, NamedId[]>();
  const root = asRecord(pipelinesRes.body);
  const rawPipelines = Array.isArray(pipelinesRes.body)
    ? pipelinesRes.body
    : Array.isArray(root?.pipelines)
      ? (root!.pipelines as unknown[])
      : [];
  for (const p of rawPipelines) {
    const pr = asRecord(p);
    if (!pr) continue;
    const pid = text(pr.id);
    if (!pid) continue;
    stagesByPipeline.set(pid, collectNamed(pr.stages ?? pr.pipelineStages, ["stages"]));
  }

  const cfRes = await ghlGet(
    `/locations/${encodeURIComponent(cfg.locationId)}/customFields?model=opportunity`,
  );
  if (!cfRes.ok) {
    console.error("Failed to list custom fields:", cfRes.error);
    process.exit(1);
  }
  let customFields = collectNamed(cfRes.body, [
    "customFields",
    "customField",
    "fields",
  ]);

  // Also merge unfiltered list so folder rows (if present) are discoverable.
  const allCfRes = await ghlGet(
    `/locations/${encodeURIComponent(cfg.locationId)}/customFields`,
  );
  if (allCfRes.ok) {
    const all = collectNamed(allCfRes.body, ["customFields", "customField", "fields"]);
    for (const row of all) {
      if (!customFields.some((c) => c.id === row.id)) customFields.push(row);
    }
  }

  const folderId = await ensureOpportunityFolder(cfg.locationId, customFields);

  if (APPLY) {
    for (const def of CF_DEFS) {
      if (findByName(customFields, def.name)) continue;
      const payload: Record<string, unknown> = {
        name: def.name,
        dataType: "TEXT",
        model: "opportunity",
      };
      if (folderId) payload.parentId = folderId;
      const created = await ghlPost(
        `/locations/${encodeURIComponent(cfg.locationId)}/customFields`,
        payload,
      );
      if (!created.ok) {
        console.warn(`[apply] Could not create CF "${def.name}": ${created.error}`);
        continue;
      }
      const id = extractCreatedId(created.body);
      if (id) {
        customFields.push({ id, name: def.name });
        console.log(
          `[apply] Created custom field ${def.name} → ${id}${folderId ? ` (folder ${folderId})` : ""}`,
        );
      }
    }
  }

  const syncMode = FORCE_LIVE
    ? "live"
    : process.env.GHL_ECOM_SYNC_MODE?.trim() || "log";

  const envLines: string[] = [];
  envLines.push(`GHL_ECOM_SYNC_MODE=${syncMode}`);
  envLines.push(`GHL_LOCATION_ID=${cfg.locationId}`);
  envLines.push(`GHL_ECOM_PIPELINE_ID=${pipeline?.id ?? ""}`);

  const stages = pipeline ? stagesByPipeline.get(pipeline.id) ?? [] : [];
  for (const def of STAGE_DEFS) {
    const hit = findByNames(stages, def.names);
    envLines.push(`${def.env}=${hit?.id ?? ""}`);
  }
  for (const def of CF_DEFS) {
    const hit = findByName(customFields, def.name);
    envLines.push(`${def.env}=${hit?.id ?? ""}`);
  }

  console.log("\n# --- Paste into Vercel (Production + Preview) ---\n");
  for (const line of envLines) console.log(line);

  const missing = envLines.filter((l) => /=($)/.test(l) || l.endsWith("="));
  console.log("\n# --- Status ---");
  console.log(
    JSON.stringify(
      {
        pipelineFound: Boolean(pipeline),
        pipelineId: pipeline?.id ?? null,
        stagesObserved: stages.map((s) => ({ id: s.id, name: s.name })),
        stagesMapped: STAGE_DEFS.filter((d) =>
          Boolean(findByNames(stages, d.names)),
        ).map((d) => d.env),
        customFieldsMapped: CF_DEFS.filter((d) =>
          customFields.some((c) => norm(c.name) === norm(d.name)),
        ).map((d) => d.env),
        folderId,
        missingEnvKeys: missing.map((l) => l.split("=")[0]),
        qboHint: {
          realm: "9130352062428876",
          company: "CC Patio Scottsdale LLC",
          require: [
            "WOO_LEDGER_MODE=live",
            "QBO_LEDGER_MODE=live",
            "QBO_EXPECTED_REALM_ID=9130352062428876",
          ],
        },
        whyTestOrdersMayBeInvisible: [
          "GHL_ECOM_SYNC_MODE defaults to log (mirror only; no Opportunity mutations)",
          "WOO_LEDGER_MODE/QBO_LEDGER_MODE default to log (no QBO posts)",
          "x-wc-webhook-source host must match active WOOCOMMERCE_URL / DB store host",
          "Webhook URL must be https://hub.ccpatio.com/api/webhooks/woocommerce with matching WOOCOMMERCE_WEBHOOK_SECRET",
          "Missing GHL_ECOM_PIPELINE_ID / STAGE_ID_ORDER_PAID throws on live upsert",
        ],
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
