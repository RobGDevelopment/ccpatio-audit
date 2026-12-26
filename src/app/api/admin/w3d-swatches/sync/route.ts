/**
 * POST /api/admin/w3d-swatches/sync
 *
 * Push Hub finishes to WordPress W3D swatches (ccpatio-hub-shipping v1.8.22+; current v1.8.23).
 * Requires a PIM session plus the launchpad `woohub` grant.
 *
 * Body (all optional):
 *   { "seed": true }                     full 32-row registry
 *   { "skus": ["FAB-CAN-NAV", "aura"] }  Hub finishes by SKU/alias/label (read from DB)
 *   "tombstoneLabels": ["Crush Ash"]     extra { label, removed: true } rows
 *   "purgeProductIds": [27660, 30749]
 *   "source": "registry" | "hub"         default "hub"
 *   "mode": "dry-run" | "remote-dry-run" | "execute"   default "dry-run"
 *
 * `dry-run` signs locally and makes no network call. `remote-dry-run` and
 * `execute` reach WordPress and are refused unless W3D_SWATCH_SYNC_MODE=live; `execute`
 * also needs the live-push allowlist unless the target is a verified Staging host.
 */
import { NextResponse } from "next/server";
import { getPimSession } from "@/lib/pim-audit";
import { canAccessLaunchpadModule, resolveLaunchpadAccess } from "@/lib/launchpad-rbac";
import { liveCatalogPushBlockReason } from "@/server/ecommerce/live-push-trust";
import { launchpadForbiddenResponse } from "@/server/launchpad/require-module";
import {
  buildW3dSeedSwatchPush,
  pushW3dSwatchesToWordPress,
  W3dSwatchPushValidationError,
  w3dTombstones,
  type W3dSwatchPushRow,
} from "@/server/shipping/w3d-swatch-hub-push";
import {
  mapHubFinishesToW3dPush,
  resolveW3dRegistryRow,
  type W3dCalibrationFallback,
  type W3dFinishMapSkip,
} from "@/server/shipping/w3d-swatch-finish-mapper";
import {
  resolveW3dSwatchSyncBaseUrl,
  resolveW3dSwatchSyncMode,
  resolveW3dSwatchSyncSecret,
  W3D_SWATCH_SYNC_TIMEOUT_MS,
} from "@/server/shipping/w3d-swatch-sync";
import { createClient } from "@/utils/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type SyncMode = "dry-run" | "remote-dry-run" | "execute";

type SyncRequestBody = {
  seed?: boolean;
  skus?: string[];
  tombstoneLabels?: string[];
  purgeProductIds?: number[];
  source?: "registry" | "hub";
  mode?: SyncMode;
};

async function resolveRole(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data: roleData } = await supabase.from("user_roles").select("role").eq("id", user.id).single();
    return roleData?.role ?? null;
  } catch {
    return null;
  }
}

function badRequest(error: string, details?: string[]) {
  return NextResponse.json({ error, ...(details ? { details } : {}) }, { status: 400 });
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

export async function POST(req: Request) {
  const session = await getPimSession();
  if (!session?.email) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const role = await resolveRole();
  const access = resolveLaunchpadAccess({ email: session.email, role });
  if (!access.approved || !canAccessLaunchpadModule(access, "woohub")) {
    return launchpadForbiddenResponse("woohub");
  }

  let body: SyncRequestBody;
  try {
    const parsed = (await req.json().catch(() => ({}))) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return badRequest("body must be an object");
    body = parsed as SyncRequestBody;
  } catch {
    return badRequest("invalid JSON");
  }

  const mode: SyncMode = body.mode ?? "dry-run";
  if (!["dry-run", "remote-dry-run", "execute"].includes(mode)) return badRequest("invalid mode");
  if (body.source !== undefined && body.source !== "registry" && body.source !== "hub") {
    return badRequest("invalid source");
  }
  if (body.skus !== undefined && !isStringArray(body.skus)) return badRequest("skus must be string[]");
  if (body.tombstoneLabels !== undefined && !isStringArray(body.tombstoneLabels)) {
    return badRequest("tombstoneLabels must be string[]");
  }

  const remote = mode !== "dry-run";
  if (remote && resolveW3dSwatchSyncMode() !== "live") {
    return NextResponse.json(
      { error: "remote W3D swatch push is disabled until cutover (W3D_SWATCH_SYNC_MODE != live)" },
      { status: 409 },
    );
  }

  // `execute` writes the swatch registry to the live WordPress store: limited to the live-push
  // allowlist (Rob, Mia, Yardi) unless the target is a verified Staging host.
  if (mode === "execute") {
    const liveBlock = await liveCatalogPushBlockReason(session, {
      targetHost: resolveW3dSwatchSyncBaseUrl(),
    });
    if (liveBlock) {
      return NextResponse.json({ error: "live_push_not_allowed", message: liveBlock }, { status: 403 });
    }
  }

  const swatches: W3dSwatchPushRow[] = [];
  let skipped: W3dFinishMapSkip[] = [];
  let calibrationFallbacks: W3dCalibrationFallback[] = [];
  if (body.seed) swatches.push(...buildW3dSeedSwatchPush());
  if (body.skus?.length) {
    const { listFinishAssets } = await import("@/server/assets/finish-assets");
    const rows = await listFinishAssets();
    const wanted = body.skus.map((k) => ({
      key: k,
      sku: (resolveW3dRegistryRow(k)?.sku ?? k).trim().toUpperCase(),
    }));
    const bySku = new Map(rows.map((r) => [r.sku.toUpperCase(), r]));
    const found = wanted.filter((w) => bySku.has(w.sku)).map((w) => bySku.get(w.sku)!);
    skipped = wanted.filter((w) => !bySku.has(w.sku)).map((w) => ({ sku: w.key, reason: "unknown Hub finish" }));
    const mapped = mapHubFinishesToW3dPush(found, { source: body.source ?? "hub" });
    swatches.push(...mapped.swatches);
    skipped.push(...mapped.skipped);
    calibrationFallbacks = mapped.calibrationFallbacks;
  }
  if (body.tombstoneLabels?.length) swatches.push(...w3dTombstones(body.tombstoneLabels));

  const secret = remote ? await resolveW3dSwatchSyncSecret() : "local-dry-run-preview-secret";
  if (!secret) return NextResponse.json({ error: "Hub sync shared secret is not configured" }, { status: 503 });

  try {
    const r = await pushW3dSwatchesToWordPress({
      baseUrl: resolveW3dSwatchSyncBaseUrl(),
      sharedSecret: secret,
      swatches: swatches.length ? swatches : undefined,
      purgeProductIds: body.purgeProductIds,
      dryRun: !remote,
      remoteDryRun: mode === "remote-dry-run",
      timeoutMs: W3D_SWATCH_SYNC_TIMEOUT_MS,
    });
    const res = r.response ?? {};
    return NextResponse.json(
      {
        mode: r.mode,
        endpoint: r.endpoint,
        posted: r.posted,
        rowCount: r.rowCount,
        tombstoneCount: r.tombstoneCount,
        purgeProductIds: r.purgeProductIds,
        skipped,
        calibrationFallbacks,
        labels: (JSON.parse(r.request.rawBody) as { swatches?: Array<{ label: string }> }).swatches?.map(
          (s) => s.label,
        ),
        http: r.httpStatus,
        result: r.posted
          ? {
              shape: res.shape ?? null,
              persisted: res.persisted ?? null,
              synced: res.synced ?? null,
              ok: res.ok ?? null,
              failed: res.failed ?? [],
              last_good_hash: res.last_good_hash ?? null,
            }
          : null,
        error: r.error,
      },
      { status: r.error ? 502 : 200 },
    );
  } catch (e) {
    if (e instanceof W3dSwatchPushValidationError) return badRequest("validation failed", e.errors);
    throw e;
  }
}
