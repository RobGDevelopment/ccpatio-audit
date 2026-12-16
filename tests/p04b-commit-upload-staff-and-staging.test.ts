/**
 * Phase 0 P0.4b — commit-upload: staff-only 3D slots, inspect.valid 422,
 * stage-on-replace (202, live untouched), first attach unchanged, stageOnly.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cad_asset_revisions,
  ecommerce_listings,
} from "@/server/db/schema";

const h = vi.hoisted(() => ({
  assetAuth: { ok: true, actor: "ghl_admin" } as
    | { ok: true; actor: "ghl_admin" | "primeview_partner" }
    | { ok: false; status: 401; reason: string },
  staffAuth: {
    ok: true,
    actor: { email: "mia@ccpatio.com", label: "Mia", source: "embed_token", named: true },
  } as Record<string, unknown>,
  inspect: { valid: true } as Record<string, unknown>,
  selectQueue: [] as unknown[][],
  insertQueue: [] as unknown[][],
  insertError: null as unknown,
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  updates: [] as Array<{ table: unknown; set: Record<string, unknown> }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- plan P0.4b harness shape
  audits: [] as Array<Record<string, any>>,
  uploads: [] as string[],
}));

const LISTING_ROW = {
  id: "lst-1",
  woo_sku: "FIN-X",
  global_sku: "FIN-X",
  model_3d_glb_url: "https://new.glb",
  model_3d_usdz_url: null,
  model_3d_poster_url: null,
  model_3d_file_size: 3,
  model_3d_uploaded_by: "ghl_admin",
  model_3d_updated_at: new Date(0),
};

vi.mock("@/server/assets/asset-studio-auth", () => ({
  authenticateAssetStudioRequest: vi.fn(async () => h.assetAuth),
}));
vi.mock("@/server/studio/studio-staff-auth", () => ({
  authorizeStudioStaffRequest: vi.fn(async () => h.staffAuth),
}));
vi.mock("@/server/assets/presign-policy", () => ({
  validateCommitTarget: (input: Record<string, unknown>) => ({
    ok: true,
    kind: input.kind,
    slot: input.slot,
    bucket: input.bucket,
    path: input.path,
    subject: "FIN-X",
    ext: String(input.path).split(".").pop(),
  }),
  maxBytesForSlot: () => 1_000_000_000,
}));
vi.mock("@/server/assets/finish-assets", () => ({
  ensureFinishAssetRow: vi.fn(),
  resolveFinishSubject: vi.fn(),
  updateFinishAsset: vi.fn(),
  resolveListing3dTarget: vi.fn(async () => ({ ok: true, id: "lst-1", woo_sku: "FIN-X", global_sku: "FIN-X" })),
}));
vi.mock("@/lib/supabase-storage", () => ({
  CAD_MODELS_BUCKET: "cad-models",
  getStorageObjectInfo: vi.fn(async () => ({ size: 3 })),
  getPublicObjectUrl: (bucket: string, p: string) => `https://sb.example/${bucket}/${p}`,
  getVaultStorage: () => ({ download: async () => ({ bytes: new Uint8Array([1, 2, 3]) }) }),
  getSupabaseAdmin: () => ({
    storage: {
      from: () => ({
        upload: async (p: string) => {
          h.uploads.push(p);
          return { error: null };
        },
      }),
    },
  }),
}));
vi.mock("@/lib/intake/glb-mesh-inspect", () => ({
  inspectGlbBytes: () => h.inspect,
  validateMeshScaleAgainstDisplayDims: () => ({ severity: "ok", reason: null, boundsMeters: null }),
}));
vi.mock("@/server/ecommerce/glb-usdz-convert", () => ({
  convertGlbToUsdz: vi.fn(async () => ({
    ok: true,
    usdz: new Uint8Array([9]),
    inspect: { allNames: [], boundsMeters: null, unitsLookOdd: false },
  })),
}));
vi.mock("@/server/ecommerce/woo-3d-asset-pipeline", () => ({
  harvestedModelStoragePath: (sku: string, ext: string, sha: string) => `harvested/${sku}/${sha.slice(0, 8)}.${ext}`,
  sha256HexOfBytes: () => "f".repeat(64),
  mapMeshNamesToMaterialSlots: () => [],
  mergeMaterialSlots: () => [],
  buildUsdzPairingMeta: () => ({}),
}));
vi.mock("@/server/ecommerce/sectional-bundle-pure", () => ({
  extractPreservedSectionalMetaEntries: () => [],
  stripSectionalMetaFromMaterialSlots: () => [],
}));
vi.mock("@/server/showroom/revalidate-showroom-media", () => ({ revalidateShowroomMedia: vi.fn() }));
vi.mock("@/server/ecommerce/portal-audit-log", () => ({
  writePortalAuditEntry: vi.fn(async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return { id: "audit-1" };
  }),
  resolvePortalActorLabel: (email: string | null, label: string | null) => label ?? email ?? "unknown",
}));
vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    select: () => {
      const q: Record<string, unknown> = {};
      q.from = () => q;
      q.where = () => q;
      q.orderBy = () => q;
      q.leftJoin = () => q;
      q.limit = async () => h.selectQueue.shift() ?? [];
      return q;
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        h.inserts.push({ table, values });
        return {
          returning: async () => {
            if (h.insertError) throw h.insertError;
            return h.insertQueue.shift() ?? [{ id: "rev-new", revision: 1 }];
          },
          onConflictDoUpdate: async () => [],
        };
      },
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: () => {
          h.updates.push({ table, set });
          const p = Promise.resolve([]) as Promise<unknown[]> & { returning?: () => Promise<unknown[]> };
          p.returning = async () => [{ ...LISTING_ROW }];
          return p;
        },
      }),
    }),
  }),
}));

import { POST } from "@/app/api/assets/commit-upload/route";

const GLB_PATH = "products/FIN-X/glb-abcdef12.glb";

function commit(body: Record<string, unknown>) {
  return POST(
    new Request("https://hub.ccpatio.com/api/assets/commit-upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "product_3d", sku: "FIN-X", bucket: "cad-models", ...body }),
    }),
  );
}

function liveListing(over: Record<string, unknown> = {}) {
  return [
    {
      id: "lst-1",
      woo_sku: "FIN-X",
      global_sku: "FIN-X",
      model_3d_glb_url: "https://live/old.glb",
      model_3d_usdz_url: "https://live/old.usdz",
      model_3d_poster_url: "https://live/poster.webp",
      ...over,
    },
  ];
}

const listingUpdates = () => h.updates.filter((u) => u.table === ecommerce_listings);
const revisionInserts = () => h.inserts.filter((i) => i.table === cad_asset_revisions);

beforeEach(() => {
  h.assetAuth = { ok: true, actor: "ghl_admin" };
  h.staffAuth = {
    ok: true,
    actor: { email: "mia@ccpatio.com", label: "Mia", source: "embed_token", named: true },
  };
  h.inspect = { valid: true, materialNames: [], meshNames: [], nodeNames: [], allNames: [], boundsMeters: [1, 1, 1], unitsLookOdd: false };
  h.selectQueue = [];
  h.insertQueue = [];
  h.insertError = null;
  h.inserts = [];
  h.updates = [];
  h.audits = [];
  h.uploads = [];
});

describe("auth on 3D geometry slots", () => {
  it("401 when Asset Studio auth fails", async () => {
    h.assetAuth = { ok: false, status: 401, reason: "Unauthorized" };
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(401);
    expect(h.updates).toHaveLength(0);
  });

  it.each(["glb", "usdz", "dae", "source"])("403 for a PrimeView partner on %s", async (slot) => {
    h.assetAuth = { ok: true, actor: "primeview_partner" };
    const res = await commit({ slot, path: `products/FIN-X/${slot}-abcdef12.x` });
    expect(res.status).toBe(403);
    expect(h.updates).toHaveLength(0);
    expect(h.inserts).toHaveLength(0);
  });

  it("403 when the staff helper sees a partner embed session", async () => {
    h.staffAuth = { ok: false, status: 403, error: "partner_forbidden" };
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "partner_forbidden" });
  });

  it("401 when the staff helper finds no session", async () => {
    h.staffAuth = { ok: false, status: 401, error: "unauthenticated" };
    expect((await commit({ slot: "glb", path: GLB_PATH })).status).toBe(401);
  });

  it("partners keep poster uploads (live write as before)", async () => {
    h.assetAuth = { ok: true, actor: "primeview_partner" };
    h.selectQueue = [liveListing()];
    const res = await commit({ slot: "poster", path: "products/FIN-X/poster-abcdef12.webp" });
    expect(res.status).toBe(200);
    expect(listingUpdates()[0]?.set.model_3d_poster_url).toBe(
      "https://sb.example/cad-models/products/FIN-X/poster-abcdef12.webp",
    );
  });
});

describe("GLB validation", () => {
  it("422 for an invalid GLB and nothing is written", async () => {
    h.inspect = { valid: false, reason: "bad_magic" };
    h.selectQueue = [liveListing()];
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(422);
    expect(String((await res.json()).error)).toContain("Nothing was written");
    expect(h.updates).toHaveLength(0);
    expect(h.inserts).toHaveLength(0);
  });
});

describe("stage on replace", () => {
  it("replacing a live GLB stages a pending revision (GLB + auto-USDZ) and leaves live untouched", async () => {
    h.selectQueue = [liveListing(), [], [{ revision: 2 }]];
    h.insertQueue = [[{ id: "rev-3", revision: 3 }]];
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, staged: true, liveUntouched: true, revisionId: "rev-3", revision: 3 });
    expect(listingUpdates()).toHaveLength(0);
    expect(revisionInserts()).toHaveLength(1);
    expect(revisionInserts()[0]!.values).toMatchObject({
      canonical_sku: "FIN-X",
      asset_kind: "product",
      revision: 3,
      glb_url: `https://sb.example/cad-models/${GLB_PATH}`,
      usdz_url: `https://sb.example/cad-models/harvested/FIN-X/ffffffff.usdz`,
      visual_status: "pending",
      uploaded_by_email: "mia@ccpatio.com",
      source_filename: "glb-abcdef12.glb",
    });
    expect(h.audits[0]).toMatchObject({ actionType: "cad_revision_staged", entityId: "lst-1" });
    expect(h.audits[0]!.afterState.live_listing_untouched).toBe(true);
  });

  it("replacing a live USDZ stages a USDZ-only revision", async () => {
    h.selectQueue = [liveListing(), [], []];
    h.insertQueue = [[{ id: "rev-1", revision: 1 }]];
    const res = await commit({ slot: "usdz", path: "products/FIN-X/usdz-abcdef12.usdz" });
    expect(res.status).toBe(202);
    expect(revisionInserts()[0]!.values).toMatchObject({
      glb_url: null,
      usdz_url: "https://sb.example/cad-models/products/FIN-X/usdz-abcdef12.usdz",
    });
    expect(listingUpdates()).toHaveLength(0);
  });

  it("409 for a duplicate (sku, sha256) revision, nothing inserted", async () => {
    h.selectQueue = [liveListing(), [{ id: "rev-2", revision: 2 }]];
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "duplicate_revision", revisionId: "rev-2" });
    expect(revisionInserts()).toHaveLength(0);
  });

  it("409 revision_conflict on a racing unique violation", async () => {
    h.selectQueue = [liveListing(), [], [{ revision: 2 }]];
    h.insertError = Object.assign(new Error("duplicate key"), { code: "23505" });
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "revision_conflict" });
    expect(listingUpdates()).toHaveLength(0);
  });

  it("an empty GLB slot is a first attach: live write as before, no revision", async () => {
    h.selectQueue = [liveListing({ model_3d_glb_url: null, model_3d_usdz_url: null })];
    const res = await commit({ slot: "glb", path: GLB_PATH });
    expect(res.status).toBe(200);
    expect(listingUpdates()[0]?.set.model_3d_glb_url).toBe(`https://sb.example/cad-models/${GLB_PATH}`);
    expect(revisionInserts()).toHaveLength(0);
    expect(h.audits[0]).toMatchObject({ actionType: "media_uploaded" });
  });

  it("stageOnly verifies bytes only: no live write, no revision insert", async () => {
    h.selectQueue = [liveListing()];
    const res = await commit({ slot: "glb", path: GLB_PATH, stageOnly: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stageOnly: true, staged: false, listing: null });
    expect(h.updates).toHaveLength(0);
    expect(h.inserts).toHaveLength(0);
  });
});

describe("client wiring (static)", () => {
  const drawer = readFileSync(
    path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx"),
    "utf8",
  );
  const intake = readFileSync(
    path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx"),
    "utf8",
  );

  it("uploadEmbedAsset forwards stageOnly to commit-upload", () => {
    expect(drawer).toContain("stageOnly?: boolean;");
    expect(drawer).toContain("...(opts.stageOnly ? { stageOnly: true } : {})");
  });

  it("CadIntakeStudio GLB intake uses stageOnly (its own action stages the revision)", () => {
    const glbBlock = intake.slice(intake.indexOf('slot: "glb"'), intake.indexOf('slot: "dae"'));
    expect(glbBlock).toContain("stageOnly: true");
  });
});
