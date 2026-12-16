import { describe, expect, it, vi } from "vitest";
import { approveDraftRecipe, publishApprovedRecipeToKatana } from "@/app/admin/factory-bom/actions";
import { syncBOMToKatana } from "@/lib/katana";
import { getPimSession } from "@/lib/pim-audit";

vi.mock("@/lib/katana", () => ({
  syncBOMToKatana: vi.fn(),
}));

vi.mock("@/server/factory-bom/load-airlock-snapshot", () => ({
  loadAirlockSnapshot: vi.fn().mockResolvedValue({
    lines: [{ parent_sku: "FIN-TEST", child_sku: "RM-TEST", quantity: "1", scrap_factor: "1", unit_of_measure: "ea", status: "draft_pending_review", source: "manager", notes: null, cut_list: [] }],
    operations: [],
    cadUpload: null,
    releaseGate: null,
  })
}));

vi.mock("@/server/factory-bom/list-factory-products", () => ({
  listFactoryProducts: vi.fn().mockResolvedValue([
    { sku: "FIN-TEST", itemType: "finished_good", name: "Test Product", katanaVariantId: 123 },
    { sku: "RM-TEST", itemType: "raw_material", name: "Test RM", katanaVariantId: 456 },
  ])
}));

vi.mock("@/server/factory-bom/evaluate-airlock", () => ({
  evaluateAirlock: vi.fn().mockReturnValue([])
}));

vi.mock("@/server/factory-bom/shop-drawing", () => ({
  renderShopDrawingPdf: vi.fn().mockReturnValue(new Uint8Array([1, 2, 3]))
}));

vi.mock("@/lib/supabase-storage", () => ({
  getSupabaseAdmin: vi.fn().mockReturnValue({
    storage: {
      from: vi.fn().mockReturnValue({
        upload: vi.fn().mockResolvedValue({ error: null })
      })
    }
  }),
  PRODUCT_DOCUMENTS_BUCKET: "test-bucket"
}));

vi.mock("@/server/factory-bom/dossier-hash", () => ({
  computeDossierHash: vi.fn().mockReturnValue("HASH_MATCH")
}));

vi.mock("@/lib/pim-audit", () => ({
  getPimSession: vi.fn().mockResolvedValue({ email: "test@example.com", name: "Test", ghl_role: "Ops_Manager" }),
  logPimAudit: vi.fn().mockResolvedValue(true),
  GHL_EMBED_PRINCIPAL_EMAIL: "ghl-embed@ccpatio.com",
}));

vi.mock("@/server/pipeline/catalog-mode", () => ({
  getCatalogPublishMode: vi.fn().mockReturnValue("live"),
  canMutateKatanaCatalog: vi.fn().mockReturnValue(true)
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing Drizzle mock chain
const mockDb: any = {
  select: vi.fn().mockReturnThis(),
  from: vi.fn().mockReturnThis(),
  leftJoin: vi.fn().mockReturnThis(),
  where: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  orderBy: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  set: vi.fn().mockReturnThis(),
  insert: vi.fn().mockReturnThis(),
  values: vi.fn().mockReturnThis(),
  onConflictDoUpdate: vi.fn().mockReturnThis(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing Drizzle mock chain
  transaction: vi.fn().mockImplementation(async (cb: any) => cb(mockDb)),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing Drizzle mock chain
  then: function(resolve: any) {
    resolve([
      {
        status: "success",
        payload_hash: "HASH_MATCH",
        storage_path: "path",
        child: "RM-TEST",
        type: "raw_material",
        sku: "FIN-TEST",
        itemType: "finished_good",
        originalName: "Test Product",
        katanaVariantId: 123
      },
      {
        status: "success",
        payload_hash: "HASH_MATCH",
        storage_path: "path",
        child: "RM-TEST",
        type: "raw_material",
        sku: "RM-TEST",
        itemType: "raw_material",
        originalName: "Test RM",
        katanaVariantId: 456
      }
    ]);
  }
};

vi.mock("@/server/db/client", () => ({
  getDb: () => mockDb,
}));

describe("Idempotent Network Skip", () => {
  it("skips Katana API call when dossierHash matches channel_sync.payload_hash", async () => {
    // payload_hash: "HASH_MATCH" is mocked to be returned from db.select()
    const result = await publishApprovedRecipeToKatana("FIN-TEST");
    
    expect(result).toEqual({
      ok: true,
      idempotent: true,
      dossierHash: "HASH_MATCH",
      message: "Catalog recipes posted to Katana (Synced: idempotent skip)"
    });
    expect(syncBOMToKatana).not.toHaveBeenCalled();
  });
});

describe("Katana recipe publisher RBAC (Phase 0 P0.3)", () => {
  it("refuses a Designer before any Katana write", async () => {
    vi.mocked(getPimSession).mockResolvedValueOnce({ email: "designer@ccpatio.com", name: "D", ghl_role: "Designer" });
    const result = await publishApprovedRecipeToKatana("FIN-TEST");
    expect(result).toEqual({ ok: false, error: "forbidden_katana_publisher" });
    expect(syncBOMToKatana).not.toHaveBeenCalled();
  });

  it("refuses the synthetic GHL embed principal even with a forged admin role", async () => {
    vi.mocked(getPimSession).mockResolvedValueOnce({ email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "SuperAdmin" });
    const result = await publishApprovedRecipeToKatana("FIN-TEST");
    expect(result).toEqual({ ok: false, error: "forbidden_katana_publisher" });
  });

  it("returns Sign in required without a session", async () => {
    vi.mocked(getPimSession).mockResolvedValueOnce(null);
    expect(await publishApprovedRecipeToKatana("FIN-TEST")).toEqual({ ok: false, error: "Sign in required" });
  });

  it("approveDraftRecipe refuses a Designer and an anonymous caller", async () => {
    vi.mocked(getPimSession).mockResolvedValueOnce({ email: "designer@ccpatio.com", name: "D", ghl_role: "Designer" });
    expect(await approveDraftRecipe("FIN-TEST")).toEqual({ ok: false, error: "forbidden_katana_publisher" });
    vi.mocked(getPimSession).mockResolvedValueOnce(null);
    expect(await approveDraftRecipe("FIN-TEST")).toEqual({ ok: false, error: "Sign in required" });
  });
});
