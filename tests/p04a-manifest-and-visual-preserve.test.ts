/**
 * Phase 0 P0.4a — public manifest approved-only + never-blank visual promotion.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertPromotionPreservesHubPricing,
  buildVisualPromotionPatch,
  type CadRevisionSnapshot,
} from "@/server/ecommerce/cad-staged-intake-pure";

const pg = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  error: null as Error | null,
  queries: [] as string[],
  ended: 0,
}));

vi.mock("postgres", () => ({
  default: vi.fn(() => {
    const sql = (strings: TemplateStringsArray) => {
      pg.queries.push(strings.join("?"));
      return pg.error ? Promise.reject(pg.error) : Promise.resolve(pg.rows);
    };
    (sql as unknown as { end: () => Promise<void> }).end = async () => {
      pg.ended += 1;
    };
    return sql;
  }),
}));

import { GET as manifestGET } from "@/app/api/public/3d-manifest/[wooProductId]/route";

function call(id: string) {
  return manifestGET(new Request(`https://hub.ccpatio.com/api/public/3d-manifest/${id}`), {
    params: Promise.resolve({ wooProductId: id }),
  });
}

function manifestRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    woo_sku: "FIN-OCN-SOF-72X38",
    product_name: "Ocean Sofa",
    viewer_3d_engine: "hub_glb_v2",
    v2_candidate_status: "candidate_ready",
    v2_candidate_glb_url: "https://sb/cad-models/v2/ocn.glb",
    v2_candidate_poster_webp_url: "https://sb/cad-models/v2/ocn.webp",
    v2_candidate_ao_ktx2_url: "https://sb/cad-models/v2/ocn-ao.ktx2",
    v2_candidate_sha8: "abcd1234",
    model_3d_glb_url: "https://sb/legacy/ocn.glb",
    model_3d_usdz_url: "https://sb/legacy/ocn.usdz",
    model_3d_poster_url: "https://sb/legacy/ocn-poster.webp",
    ...over,
  };
}

function revision(over: Partial<CadRevisionSnapshot> = {}): CadRevisionSnapshot {
  return {
    id: "rev-2",
    canonicalSku: "FIN-OCN-SOF-72X38",
    assetKind: "product",
    revision: 2,
    fileSha256: "a".repeat(64),
    sourceFilename: "FIN-OCN-SOF-72X38.dae",
    daeUrl: "https://sb/cad-models/ocn.dae",
    glbUrl: null,
    usdzUrl: null,
    renderUrls: [],
    extractedBomJson: null,
    visualStatus: "pending",
    bomStatus: "pending",
    uploadedByEmail: "mia@ccpatio.com",
    uploadedByName: "Mia",
    approvedVisualsBy: null,
    approvedBomBy: null,
    ...over,
  };
}

const LIVE = {
  model_3d_glb_url: "https://live/ocn.glb",
  model_3d_usdz_url: "https://live/ocn.usdz",
  model_3d_poster_url: "https://live/ocn.webp",
  gallery_image_urls: ["https://live/g1.webp", "https://live/g2.webp"],
};

beforeEach(() => {
  process.env.POSTGRES_URL = "postgres://localhost:5432/test";
  pg.rows = [];
  pg.error = null;
  pg.queries = [];
  pg.ended = 0;
});

describe("GET /api/public/3d-manifest/[wooProductId]", () => {
  it.each(["approved_staged", "approved"])("serves the v2 candidate once %s, never with the legacy USDZ", async (status) => {
    pg.rows = [manifestRow({ v2_candidate_status: status })];
    const res = await call("27796");
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const json = await res.json();
    expect(json).toMatchObject({
      ok: true,
      source: "v2_approved",
      glbUrl: "https://sb/cad-models/v2/ocn.glb",
      posterUrl: "https://sb/cad-models/v2/ocn.webp",
      aoKtx2Url: "https://sb/cad-models/v2/ocn-ao.ktx2",
      sha8: "abcd1234",
      usdzUrl: null,
    });
  });

  it.each(["candidate_ready", "gate_a_failed", "flagged_cad_fix", "none", null])(
    "serves the legacy trio when the candidate is %s",
    async (status) => {
      pg.rows = [manifestRow({ v2_candidate_status: status })];
      const json = await (await call("27796")).json();
      expect(json).toMatchObject({
        ok: true,
        source: "legacy",
        glbUrl: "https://sb/legacy/ocn.glb",
        usdzUrl: "https://sb/legacy/ocn.usdz",
        posterUrl: "https://sb/legacy/ocn-poster.webp",
        aoKtx2Url: null,
        sha8: null,
      });
    },
  );

  it("approved status without a candidate GLB falls back to legacy", async () => {
    pg.rows = [manifestRow({ v2_candidate_status: "approved", v2_candidate_glb_url: null })];
    expect(await (await call("27796")).json()).toMatchObject({ source: "legacy", glbUrl: "https://sb/legacy/ocn.glb" });
  });

  it("orders approved rows first and filters archived listings", async () => {
    pg.rows = [manifestRow()];
    await call("27796");
    const q = pg.queries[0]!;
    expect(q).toContain("IN ('approved_staged','approved')");
    expect(q).not.toContain("'candidate_ready'");
    expect(q).toContain("e.archived_at IS NULL");
  });

  it("DB error is a 503 with CORS and no-store, connection closed", async () => {
    pg.error = new Error("ECONNRESET");
    const res = await call("27796");
    expect(res.status).toBe(503);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: false, error: "manifest_unavailable", wooProductId: 27796 });
    expect(pg.ended).toBe(1);
  });

  it("400 for an invalid id, 404 when no listing", async () => {
    expect((await call("abc")).status).toBe(400);
    pg.rows = [];
    expect((await call("1")).status).toBe(404);
  });
});

describe("buildVisualPromotionPatch never blanks live visuals", () => {
  it("DAE-only revision keeps live glb / usdz / poster / gallery", () => {
    const promo = buildVisualPromotionPatch(revision(), LIVE);
    expect(promo.listingPatch).toEqual({
      model_3d_glb_url: LIVE.model_3d_glb_url,
      model_3d_usdz_url: LIVE.model_3d_usdz_url,
      model_3d_poster_url: LIVE.model_3d_poster_url,
      gallery_image_urls: LIVE.gallery_image_urls,
      cad_asset_lineage_id: "rev-2",
    });
  });

  it("a new GLB replaces the USDZ as a pair (null, never the stale live USDZ)", () => {
    const promo = buildVisualPromotionPatch(revision({ glbUrl: "https://new/ocn.glb" }), LIVE);
    expect(promo.listingPatch?.model_3d_glb_url).toBe("https://new/ocn.glb");
    expect(promo.listingPatch?.model_3d_usdz_url).toBeNull();
  });

  it("GLB + paired USDZ both promote", () => {
    const promo = buildVisualPromotionPatch(
      revision({ glbUrl: "https://new/ocn.glb", usdzUrl: "https://new/ocn.usdz" }),
      LIVE,
    );
    expect(promo.listingPatch).toMatchObject({
      model_3d_glb_url: "https://new/ocn.glb",
      model_3d_usdz_url: "https://new/ocn.usdz",
    });
  });

  it("USDZ-only revision keeps the live GLB", () => {
    const promo = buildVisualPromotionPatch(revision({ usdzUrl: "https://new/ocn.usdz" }), LIVE);
    expect(promo.listingPatch).toMatchObject({
      model_3d_glb_url: LIVE.model_3d_glb_url,
      model_3d_usdz_url: "https://new/ocn.usdz",
    });
  });

  it("P0-11: renders keep a curated poster + gallery unless replacement is explicit", () => {
    const renders = ["  ", " https://new/r1.webp ", "https://new/r2.webp"];
    const kept = buildVisualPromotionPatch(revision({ renderUrls: renders }), LIVE);
    expect(kept.listingPatch?.model_3d_poster_url).toBe(LIVE.model_3d_poster_url);
    expect(kept.listingPatch?.gallery_image_urls).toEqual(LIVE.gallery_image_urls);

    const replaced = buildVisualPromotionPatch(revision({ renderUrls: renders }), LIVE, {
      replaceCuratedMedia: true,
    });
    expect(replaced.listingPatch?.model_3d_poster_url).toBe("https://new/r1.webp");
    expect(replaced.listingPatch?.gallery_image_urls).toEqual(["https://new/r1.webp", "https://new/r2.webp"]);
  });

  it("renders fill an empty curated poster + gallery; blank render strings are ignored", () => {
    const promo = buildVisualPromotionPatch(
      revision({ renderUrls: ["  ", " https://new/r1.webp ", "https://new/r2.webp"] }),
      { ...LIVE, model_3d_poster_url: null, gallery_image_urls: [] },
    );
    expect(promo.listingPatch?.model_3d_poster_url).toBe("https://new/r1.webp");
    expect(promo.listingPatch?.gallery_image_urls).toEqual(["https://new/r1.webp", "https://new/r2.webp"]);
  });

  it("add-on DAE-only keeps the live add-on mesh", () => {
    const promo = buildVisualPromotionPatch(revision({ assetKind: "addon" }), {
      model_3d_glb_url: "https://live/addon.glb",
      model_3d_usdz_url: "https://live/addon.usdz",
    });
    expect(promo.addonPatch).toEqual({
      model_3d_glb_url: "https://live/addon.glb",
      model_3d_usdz_url: "https://live/addon.usdz",
      cad_asset_lineage_id: "rev-2",
    });
  });

  it("still never touches Hub pricing keys", () => {
    const promo = buildVisualPromotionPatch(revision({ glbUrl: "https://new/ocn.glb" }), LIVE);
    expect(assertPromotionPreservesHubPricing(promo.listingPatch as unknown as Record<string, unknown>).ok).toBe(true);
  });
});

describe("approveCadVisualsAction wiring (static)", () => {
  const src = readFileSync(
    path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/cad-intake-actions.ts"),
    "utf8",
  );
  const start = src.indexOf("export async function approveCadVisualsAction");
  const body = src.slice(start, src.indexOf("export async function approveCadBomAction"));

  it("reads the live listing before building the patch and passes it as current", () => {
    expect(body).toMatch(/buildVisualPromotionPatch\(\s*snapshot,/);
    expect(body.indexOf("const listingRows")).toBeLessThan(body.indexOf("buildVisualPromotionPatch("));
  });

  it("filters archived listings", () => {
    expect(body).toContain("isNull(ecommerce_listings.archived_at)");
  });
});
