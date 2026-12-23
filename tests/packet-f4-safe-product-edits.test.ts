/**
 * Packet F4 — safe product edits & approvals.
 *
 *  P0-10  savePortalProductDetail: one transaction, advisory lock, version
 *         compare-and-set, attributes merged onto the row read under the lock
 *         (price override + size family + concurrent keys survive together).
 *  P0-7   Activity Log Undo patches only audited attribute keys, keeps
 *         ecommerce_listings.mia_approval_status in sync, restores the Hero
 *         photo's finished_goods_catalog.image_url (`catalog` snapshot alias).
 *  P0-9   Approve paths need a named approver: anonymous `?key=` embed and
 *         partner sessions get a 403 with Staff Sign-In guidance.
 *  P0-11  CAD Approve Visuals never blanks GLB / USDZ on a DAE-only revision and
 *         keeps curated poster / gallery unless replacement is explicit.
 *
 * Runs entirely against a recording fake DB: no network, no live database.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeOp = {
  kind: "select" | "update" | "insert" | "delete" | "execute";
  table: string | null;
  set?: Record<string, unknown>;
  values?: Record<string, unknown>;
  returning?: boolean;
  inTx: boolean;
};

const fake = vi.hoisted(() => {
  const state = {
    ops: [] as FakeOp[],
    /** Per-table FIFO of select results. */
    selects: new Map<string, unknown[][]>(),
    /** Per-table FIFO of `.returning()` results for updates. */
    updateReturning: new Map<string, unknown[][]>(),
    inTx: false,
    txRolledBack: 0,
  };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const sym = Symbol.for("drizzle:Name");
    const name = (t as Record<symbol, unknown>)[sym];
    return typeof name === "string" ? name : null;
  };
  const resolve = (op: FakeOp): unknown => {
    state.ops.push(op);
    if (op.kind === "select") {
      const q = state.selects.get(op.table ?? "") ?? [];
      return q.length > 0 ? q.shift() : [];
    }
    if (op.kind === "update" && op.returning) {
      const q = state.updateReturning.get(op.table ?? "") ?? [];
      return q.length > 0 ? q.shift() : [{ id: "row-1", globalSku: "FIN-TEST" }];
    }
    if (op.kind === "insert" && op.returning) return [{ id: "audit-row-1" }];
    return [];
  };
  const chain = (op: FakeOp) => {
    const c: Record<string, unknown> = {};
    for (const m of [
      "leftJoin",
      "innerJoin",
      "where",
      "limit",
      "orderBy",
      "groupBy",
      "for",
      "onConflictDoUpdate",
      "onConflictDoNothing",
    ]) {
      c[m] = () => c;
    }
    c.from = (t: unknown) => {
      op.table = tableName(t);
      return c;
    };
    c.set = (v: Record<string, unknown>) => {
      op.set = v;
      return c;
    };
    c.values = (v: Record<string, unknown>) => {
      op.values = v;
      return c;
    };
    c.returning = () => {
      op.returning = true;
      return c;
    };
    c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve().then(() => resolve(op)).then(ok, bad);
    return c;
  };
  const db: Record<string, unknown> = {
    select: () => chain({ kind: "select", table: null, inTx: state.inTx }),
    update: (t: unknown) => chain({ kind: "update", table: tableName(t), inTx: state.inTx }),
    insert: (t: unknown) => chain({ kind: "insert", table: tableName(t), inTx: state.inTx }),
    delete: (t: unknown) => chain({ kind: "delete", table: tableName(t), inTx: state.inTx }),
    execute: async () => {
      state.ops.push({ kind: "execute", table: null, inTx: state.inTx });
      return [];
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.inTx = true;
      try {
        return await fn(db);
      } catch (error) {
        state.txRolledBack += 1;
        throw error;
      } finally {
        state.inTx = false;
      }
    },
  };
  return { state, db };
});

const sessionState = vi.hoisted(() => ({
  current: null as { email: string; name?: string | null; ghl_role?: string | null } | null,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

vi.mock("@/server/db/client", () => ({
  getDb: () => fake.db,
  closeDb: async () => undefined,
}));

vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return {
    ...actual,
    getPimSession: vi.fn(async () => sessionState.current),
    logPimAudit: vi.fn(async () => undefined),
  };
});

vi.mock("@/server/ecommerce/admin-price-guard", async () => {
  const actual = await vi.importActual<typeof import("@/server/ecommerce/admin-price-guard")>(
    "@/server/ecommerce/admin-price-guard",
  );
  return {
    ...actual,
    requireAdminPriceEditAccess: vi.fn(async () => sessionState.current),
  };
});

vi.mock("@/server/ecommerce/woo-row-discrepancy", async () => {
  const actual = await vi.importActual<typeof import("@/server/ecommerce/woo-row-discrepancy")>(
    "@/server/ecommerce/woo-row-discrepancy",
  );
  return {
    ...actual,
    propagateSharedFamilyFieldsToSiblings: vi.fn(async () => ({ mutatedSiblings: [] })),
  };
});

import {
  approveAllVisibleSkus,
  savePortalProductDetail,
  toggleMiaApproval,
} from "@/app/embed/admin/master-catalog/actions";
import { setMiaParentApprovalAction } from "@/app/embed/admin/master-catalog/ecommerce/actions";
import {
  buildVisualPromotionPatch,
  type CadRevisionSnapshot,
} from "@/server/ecommerce/cad-staged-intake-pure";
import {
  canApproveCatalogProducts,
  canEditCatalogMerchandising,
  NAMED_APPROVER_REQUIRED_ERROR,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  planMiaListingStatusRestore,
  planUndoAttributesPatch,
  undoPortalAuditEntry,
} from "@/server/ecommerce/portal-audit-log";

const MIA = { email: "mia@ccpatio.com", name: "Mia", ghl_role: "user" };
const ANON_EMBED = { email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "ghl_embed" };
const PARTNER = { email: "qa-partner@primeview.com", name: "QA Partner", ghl_role: "partner_ecommerce" };
const STAFF_NOT_APPROVER = { email: "paula@ccpatio.com", name: "Paula", ghl_role: "user" };

function queueSelect(table: string, rows: unknown[]) {
  const q = fake.state.selects.get(table) ?? [];
  q.push(rows);
  fake.state.selects.set(table, q);
}
function queueUpdateReturning(table: string, rows: unknown[]) {
  const q = fake.state.updateReturning.get(table) ?? [];
  q.push(rows);
  fake.state.updateReturning.set(table, q);
}
const opsOn = (kind: FakeOp["kind"], table: string) =>
  fake.state.ops.filter((o) => o.kind === kind && o.table === table);

beforeEach(() => {
  fake.state.ops = [];
  fake.state.selects = new Map();
  fake.state.updateReturning = new Map();
  fake.state.inTx = false;
  fake.state.txRolledBack = 0;
  sessionState.current = null;
});

const LISTING_ID = "11111111-1111-4111-8111-111111111111";

function listingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LISTING_ID,
    globalSku: "FIN-IRW-SOF-84X36",
    wooSku: "FIN-IRW-SOF-84X36",
    productName: "Ironwood Sofa 84x36",
    storefrontDisplayTitle: "Ironwood Sofa",
    collectionLabel: "Ironwood",
    aluminumMsrp: "3875",
    marketingDescription: "Old copy",
    constructionDetails: null,
    subheaderText: null,
    seoTitle: null,
    seoDescription: null,
    slug: "ironwood-sofa",
    galleryImageUrls: [],
    model3dGlbUrl: null,
    model3dUsdzUrl: null,
    model3dPosterUrl: null,
    productVideoUrl: null,
    assignedAddons: [],
    version: 3,
    operatorLockedFields: [],
    attributes: {},
    skuVersion: 7,
    ...overrides,
  };
}

function saveInput(overrides: Record<string, unknown> = {}) {
  return {
    listingId: LISTING_ID,
    parentSku: "FIN-IRW-SOF-84X36",
    expectedVersion: 3,
    storefrontTitle: "Ironwood Sofa",
    description: "New copy",
    aluminumMsrp: "3875",
    surfaceProfile: "cushion" as never,
    preserveWpGallery: true,
    freight: { weightLb: "", lengthIn: "", widthIn: "", heightIn: "" },
    buildDims: null,
    ...overrides,
  };
}

describe("P0-10 savePortalProductDetail transactional CAS", () => {
  it("refuses a save whose drawer loaded an older version (plain-English conflict, no writes)", async () => {
    sessionState.current = MIA;
    queueSelect("ecommerce_listings", [listingRow()]);
    // Someone else saved meanwhile: the row read under the lock is at version 4.
    queueSelect("ecommerce_listings", [{ version: 4, attributes: {}, skuVersion: 7 }]);

    const res = await savePortalProductDetail(saveInput({ expectedVersion: 3 }));

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.conflict).toBe(true);
    expect(res.error).toMatch(/Someone else saved changes to this product/);
    expect(res.error).toMatch(/open the product again/);
    expect(opsOn("update", "ecommerce_listings")).toHaveLength(0);
    expect(opsOn("update", "sku_mappings")).toHaveLength(0);
    // The advisory lock was taken inside the transaction before the re-read.
    const lock = fake.state.ops.find((o) => o.kind === "execute");
    expect(lock?.inTx).toBe(true);
  });

  it("refuses when the compare-and-set UPDATE matches no row (lost race)", async () => {
    sessionState.current = MIA;
    queueSelect("ecommerce_listings", [listingRow()]);
    queueSelect("ecommerce_listings", [{ version: 3, attributes: {}, skuVersion: 7 }]);
    queueUpdateReturning("ecommerce_listings", []);

    const res = await savePortalProductDetail(saveInput());
    expect(res).toMatchObject({ ok: false, conflict: true });
    expect(opsOn("update", "sku_mappings")).toHaveLength(0);
  });

  it("rolls the listing write back when sku_mappings moved under a lock-free writer", async () => {
    sessionState.current = MIA;
    queueSelect("ecommerce_listings", [listingRow()]);
    queueSelect("ecommerce_listings", [{ version: 3, attributes: {}, skuVersion: 7 }]);
    queueUpdateReturning("ecommerce_listings", [{ id: LISTING_ID }]);
    queueUpdateReturning("sku_mappings", []);

    const res = await savePortalProductDetail(saveInput());
    expect(res).toMatchObject({ ok: false, conflict: true });
    expect(fake.state.txRolledBack).toBe(1);
  });

  it("saves price override + size family + surface in ONE sku write merged onto the locked row", async () => {
    sessionState.current = MIA;
    // Drawer-era copy of attributes is empty (stale) ...
    queueSelect("ecommerce_listings", [listingRow({ attributes: {} })]);
    // ... while the live row already carries a concurrent approval + spot-check note.
    queueSelect("ecommerce_listings", [
      {
        version: 3,
        skuVersion: 7,
        attributes: {
          mia_phase1_approved: true,
          mia_approved_at: "2026-12-20T18:00:00.000Z",
          spot_check_note: "keep me",
        },
      },
    ]);
    queueUpdateReturning("ecommerce_listings", [{ id: LISTING_ID }]);
    queueUpdateReturning("sku_mappings", [{ globalSku: "FIN-IRW-SOF-84X36" }]);

    const res = await savePortalProductDetail(
      saveInput({
        aluminumMsrp: "3995",
        wooSizeVariationOf: true,
        wooSizeParentKey: "ironwood-sofa",
        wooSizeAnchorSku: "FIN-IRW-SOF-72X36",
      }),
    );
    expect(res).toEqual({ ok: true, version: 4 });

    const listingWrites = opsOn("update", "ecommerce_listings");
    expect(listingWrites).toHaveLength(1);
    expect(listingWrites[0]!.inTx).toBe(true);
    expect(listingWrites[0]!.set).toMatchObject({ version: 4, aluminum_msrp: "3995.00" });

    const skuWrites = opsOn("update", "sku_mappings");
    expect(skuWrites).toHaveLength(1);
    expect(skuWrites[0]!.inTx).toBe(true);
    const attrs = skuWrites[0]!.set!.attributes as Record<string, unknown>;
    expect(attrs).toMatchObject({
      storefront_aluminum_override: 3995,
      surface_profile: "cushion",
      preserve_wp_gallery: true,
      woo_size_variation_of: true,
      mia_phase1_approved: true,
      spot_check_note: "keep me",
    });
    expect(typeof attrs.woo_size_parent_key).toBe("string");
    expect(attrs.woo_size_anchor_sku).toBe("FIN-IRW-SOF-72X36");
    expect(skuWrites[0]!.set).toMatchObject({ sync_to_woo: true, version: 8 });

    // Size-family audit holds only membership keys, so its Undo cannot revert the price.
    const sizeAudit = opsOn("insert", "portal_audit_log").find(
      (o) => o.values?.action_type === "woo_size_family_membership_set",
    );
    expect(sizeAudit).toBeTruthy();
    const before = sizeAudit!.values!.before_state as { attributes: Record<string, unknown> };
    const after = sizeAudit!.values!.after_state as { attributes: Record<string, unknown> };
    expect(before.attributes).toEqual({});
    expect(Object.keys(after.attributes).sort()).toEqual(
      ["woo_size_anchor_sku", "woo_size_parent_key", "woo_size_variation_of"].sort(),
    );
  });

  it("source: the drawer sends expectedVersion and adopts the returned version", () => {
    const drawer = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx"),
      "utf8",
    );
    expect(drawer).toContain("expectedVersion: detail.listingVersion");
    expect(drawer).toContain("listingVersion: savedVersion");
    const actions = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toContain("pg_advisory_xact_lock(hashtextextended(");
    expect(actions).toContain("eq(ecommerce_listings.version, fresh.version)");
  });
});

describe("P0-7 non-destructive Activity Log Undo", () => {
  it("planUndoAttributesPatch touches only the keys the action changed", () => {
    const live = {
      surface_profile: "cushion",
      storefront_aluminum_override: 3995,
      woo_size_variation_of: true,
      mia_phase1_approved: true,
      mia_approved_at: "2026-12-20T18:00:00.000Z",
    };
    const next = planUndoAttributesPatch(
      live,
      { mia_phase1_approved: false, mia_approved_at: null },
      { mia_phase1_approved: true, mia_approved_at: "2026-12-20T18:00:00.000Z" },
    );
    expect(next).toEqual({
      surface_profile: "cushion",
      storefront_aluminum_override: 3995,
      woo_size_variation_of: true,
      mia_phase1_approved: false,
      mia_approved_at: null,
    });
    // Keys added by the action are removed; untouched keys stay.
    expect(
      planUndoAttributesPatch(
        { a: 1, woo_size_variation_of: true },
        {},
        { woo_size_variation_of: true },
      ),
    ).toEqual({ a: 1 });
    // Legacy rows without an after snapshot only patch in the before keys.
    expect(planUndoAttributesPatch({ a: 1, b: 2 }, { b: 3 }, null)).toEqual({ a: 1, b: 3 });
  });

  it("Mia approval Undo keeps every non-approval attribute and resets mia_approval_status", async () => {
    queueSelect("portal_audit_log", [
      {
        id: "audit-mia-1",
        actor_email: "mia@ccpatio.com",
        action_type: "product_approval_changed",
        entity_type: "product",
        entity_id: LISTING_ID,
        entity_sku: "FIN-IRW-SOF-84X36",
        summary: "Marked FIN-IRW-SOF-84X36 Mia Approved",
        undoable: true,
        reverted_at: null,
        before_state: {
          attributes: { mia_phase1_approved: false, mia_approved_at: null },
          mia_review: { status: "needs_changes", reviewed_by: "mia@ccpatio.com", reviewed_at: null },
        },
        after_state: {
          attributes: { mia_phase1_approved: true, mia_approved_at: "2026-12-20T18:00:00.000Z" },
        },
      },
    ]);
    queueSelect("sku_mappings", [
      {
        attributes: {
          surface_profile: "cushion",
          storefront_aluminum_override: 3995,
          woo_size_parent_key: "ironwood-sofa",
          mia_phase1_approved: true,
          mia_approved_at: "2026-12-20T18:00:00.000Z",
        },
      },
    ]);

    const res = await undoPortalAuditEntry("audit-mia-1", { email: "mia@ccpatio.com", label: "Mia" });
    expect(res).toEqual({ ok: true });

    const skuWrites = opsOn("update", "sku_mappings");
    expect(skuWrites).toHaveLength(1);
    expect(skuWrites[0]!.inTx).toBe(true);
    expect(skuWrites[0]!.set!.attributes).toEqual({
      surface_profile: "cushion",
      storefront_aluminum_override: 3995,
      woo_size_parent_key: "ironwood-sofa",
      mia_phase1_approved: false,
      mia_approved_at: null,
    });
    const listingStatus = opsOn("update", "ecommerce_listings").find(
      (o) => o.set?.mia_approval_status !== undefined,
    );
    expect(listingStatus?.set).toMatchObject({
      mia_approval_status: "needs_changes",
      mia_reviewed_by: "mia@ccpatio.com",
    });
  });

  it("planMiaListingStatusRestore derives status from the flag on legacy rows", () => {
    expect(
      planMiaListingStatusRestore({ attributes: { mia_phase1_approved: true } }),
    ).toEqual({ mia_approval_status: "approved" });
    expect(planMiaListingStatusRestore({ attributes: { surface_profile: "x" } })).toBeNull();
  });

  it("Hero photo Undo restores finished_goods_catalog.image_url from the `catalog` snapshot", async () => {
    queueSelect("portal_audit_log", [
      {
        id: "audit-hero-1",
        actor_email: "mia@ccpatio.com",
        action_type: "media_uploaded",
        entity_type: "product",
        entity_id: LISTING_ID,
        entity_sku: "FIN-IRW-SOF-84X36",
        summary: "Set Woo Featured hero photo",
        undoable: true,
        reverted_at: null,
        before_state: {
          listings: [
            {
              id: LISTING_ID,
              global_sku: "FIN-IRW-SOF-84X36",
              model_3d_poster_url: "https://cdn/old-hero.webp",
              gallery_image_urls: ["https://cdn/g1.webp"],
            },
          ],
          catalog: [{ global_sku: "FIN-IRW-SOF-84X36", image_url: "https://cdn/old-hero.webp" }],
        },
        after_state: {},
      },
    ]);

    const res = await undoPortalAuditEntry("audit-hero-1", { email: "mia@ccpatio.com", label: "Mia" });
    expect(res).toEqual({ ok: true });
    const fgc = opsOn("update", "finished_goods_catalog");
    expect(fgc).toHaveLength(1);
    expect(fgc[0]!.set).toMatchObject({ image_url: "https://cdn/old-hero.webp" });
    const listing = opsOn("update", "ecommerce_listings")[0];
    expect(listing?.set).toMatchObject({
      model_3d_poster_url: "https://cdn/old-hero.webp",
      gallery_image_urls: ["https://cdn/g1.webp"],
    });
  });
});

describe("P0-9 named-approver enforcement", () => {
  it("roster: embed principal, partners and non-approver staff cannot approve", () => {
    expect(canApproveCatalogProducts({ email: "mia@ccpatio.com" })).toBe(true);
    expect(canApproveCatalogProducts({ email: "rjg.cal@gmail.com" })).toBe(true);
    expect(canApproveCatalogProducts({ email: "rob@ccpatio.com", role: "SuperAdmin" })).toBe(true);
    expect(canApproveCatalogProducts({ email: "ghl-embed@ccpatio.com" })).toBe(false);
    expect(canApproveCatalogProducts({ email: "mia@ccpatio.com", embedSession: true })).toBe(false);
    // A self-asserted / partner-scoped `partner_ecommerce` claim never approves,
    // even on a named approver's email.
    expect(
      canApproveCatalogProducts({ email: "yardi@primeview.com", role: "partner_ecommerce" }),
    ).toBe(false);
    expect(
      canApproveCatalogProducts({
        email: "johns@primeview.com",
        role: "partner_ecommerce",
        partnerSession: true,
      }),
    ).toBe(false);
    // Unlisted partner logins stay refused.
    expect(
      canApproveCatalogProducts({ email: "qa-partner@primeview.com", partnerSession: true }),
    ).toBe(false);
    expect(canApproveCatalogProducts({ email: "paula@ccpatio.com" })).toBe(false);
    expect(canApproveCatalogProducts({ email: "alejandra@ccpatio.com" })).toBe(false);
    // Editing stays open to the same sessions (approval is the only new gate).
    expect(canEditCatalogMerchandising({ partnerSession: true })).toBe(true);
    expect(canEditCatalogMerchandising({ email: "ghl-embed@ccpatio.com", embedSession: true })).toBe(true);
  });

  // Verified identities of the five named catalog approvers, as getPimSession
  // resolves them from a Hub (Supabase) login: John and Yardi are PrimeView logins
  // with their real DB role (no partner_ecommerce claim), so they are
  // partner-domain sessions that still pass the approval gate.
  const FIVE_APPROVERS = [
    ["Rob", { email: "rjg.cal@gmail.com", name: "Rob", ghl_role: "SuperAdmin" }],
    ["Mia", { email: "mia@ccpatio.com", name: "Mia", ghl_role: "SuperAdmin" }],
    ["Kian", { email: "kian@ccpatio.com", name: "Kian", ghl_role: "Ops_Manager" }],
    ["John", { email: "johns@primeview.com", name: "John", ghl_role: "Designer" }],
    ["Yardi", { email: "yardi@primeview.com", name: "Yardi", ghl_role: "Designer" }],
  ] as const;

  it("all five named approvers pass the gate; the anonymous ?key= principal does not", () => {
    for (const [, s] of FIVE_APPROVERS) {
      expect(canApproveCatalogProducts({ email: s.email, role: s.ghl_role })).toBe(true);
    }
    expect(
      canApproveCatalogProducts({ email: "johns@primeview.com", role: "Designer", partnerSession: true }),
    ).toBe(true);
    // Unused placeholder removed: no Hub login and no roster row.
    expect(canApproveCatalogProducts({ email: "john@ccpatio.com" })).toBe(false);
    expect(canApproveCatalogProducts({ email: "yardifox@gmail.com" })).toBe(true);
    expect(
      canApproveCatalogProducts({ email: "ghl-embed@ccpatio.com", embedSession: true }),
    ).toBe(false);
  });

  for (const [who, session] of FIVE_APPROVERS) {
    it(`${who} can approve: toggleMiaApproval writes approval + review status`, async () => {
      sessionState.current = session;
      queueSelect("sku_mappings", [{ attributes: { mia_phase1_approved: false }, version: 1 }]);
      queueSelect("ecommerce_listings", [{ status: "pending", reviewedBy: null, reviewedAt: null }]);
      const res = await toggleMiaApproval("FIN-IRW-SOF-84X36", true);
      expect(res.ok).toBe(true);
      expect(opsOn("update", "ecommerce_listings")[0]?.set).toMatchObject({
        mia_approval_status: "approved",
        mia_reviewed_by: session.email,
      });
    });
  }

  it("anonymous ?key= gets the 403 on all three approval actions", async () => {
    sessionState.current = ANON_EMBED;
    expect(await toggleMiaApproval("FIN-IRW-SOF-84X36", true)).toEqual({
      ok: false,
      error: NAMED_APPROVER_REQUIRED_ERROR,
    });
    expect(await approveAllVisibleSkus(["FIN-A"])).toEqual({
      ok: false,
      error: NAMED_APPROVER_REQUIRED_ERROR,
    });
    expect(
      await setMiaParentApprovalAction({ parentSku: "FIN-A", status: "approved" }),
    ).toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
    expect(fake.state.ops.filter((o) => o.kind !== "select")).toHaveLength(0);
  });

  it("the 403 tells the user to use Staff Sign-In", () => {
    expect(NAMED_APPROVER_REQUIRED_ERROR).toMatch(/403/);
    expect(NAMED_APPROVER_REQUIRED_ERROR).toMatch(/Staff Sign-In/);
  });

  for (const [label, session] of [
    ["anonymous ?key= embed", ANON_EMBED],
    ["partner", PARTNER],
    ["non-approver staff", STAFF_NOT_APPROVER],
  ] as const) {
    it(`${label}: toggleMiaApproval is refused with no DB writes`, async () => {
      sessionState.current = session;
      const res = await toggleMiaApproval("FIN-IRW-SOF-84X36", true);
      expect(res).toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
      expect(fake.state.ops.filter((o) => o.kind !== "select")).toHaveLength(0);
    });

    it(`${label}: approveAllVisibleSkus is refused before any toggle`, async () => {
      sessionState.current = session;
      const res = await approveAllVisibleSkus(["FIN-A", "FIN-B"]);
      expect(res).toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
      expect(fake.state.ops).toHaveLength(0);
    });

    it(`${label}: setMiaParentApprovalAction is refused`, async () => {
      sessionState.current = session;
      const res = await setMiaParentApprovalAction({ parentSku: "FIN-A", status: "approved" });
      expect(res).toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
      expect(fake.state.ops).toHaveLength(0);
    });
  }

  it("a named approver's toggle patches the approval keys and syncs mia_approval_status in one transaction", async () => {
    sessionState.current = MIA;
    queueSelect("sku_mappings", [
      { attributes: { surface_profile: "cushion", mia_phase1_approved: false }, version: 2 },
    ]);
    queueSelect("ecommerce_listings", [{ status: "pending", reviewedBy: null, reviewedAt: null }]);

    const res = await toggleMiaApproval("FIN-IRW-SOF-84X36", true);
    expect(res.ok).toBe(true);

    const skuWrite = opsOn("update", "sku_mappings")[0];
    expect(skuWrite?.inTx).toBe(true);
    expect(skuWrite?.set).toMatchObject({ version: 3, updated_by: "mia@ccpatio.com" });
    expect(skuWrite?.set?.attributes).toMatchObject({
      surface_profile: "cushion",
      mia_phase1_approved: true,
    });
    const listingWrite = opsOn("update", "ecommerce_listings")[0];
    expect(listingWrite?.inTx).toBe(true);
    expect(listingWrite?.set).toMatchObject({
      mia_approval_status: "approved",
      mia_reviewed_by: "mia@ccpatio.com",
    });
    const audit = opsOn("insert", "portal_audit_log")[0];
    expect((audit?.values?.before_state as Record<string, unknown>).mia_review).toMatchObject({
      status: "pending",
    });
  });
});

describe("P0-11 non-destructive CAD visual approval", () => {
  const CURATED = {
    model_3d_glb_url: "https://live/ironwood.glb",
    model_3d_usdz_url: "https://live/ironwood.usdz",
    model_3d_poster_url: "https://live/curated-hero.webp",
    gallery_image_urls: ["https://live/curated-1.webp", "https://live/curated-2.webp"],
  };
  const rev = (over: Partial<CadRevisionSnapshot> = {}): CadRevisionSnapshot => ({
    id: "rev-9",
    canonicalSku: "FIN-IRW-SOF-84X36",
    assetKind: "product",
    revision: 9,
    fileSha256: "a".repeat(64),
    sourceFilename: "FIN-IRW-SOF-84X36.dae",
    daeUrl: "https://stage/ironwood.dae",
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
  });

  it("DAE-only revision keeps the live GLB / USDZ and the curated gallery", () => {
    const promo = buildVisualPromotionPatch(rev(), CURATED);
    expect(promo.listingPatch).toEqual({ ...CURATED, cad_asset_lineage_id: "rev-9" });
  });

  it("blank-string live URLs are not treated as media to keep", () => {
    const promo = buildVisualPromotionPatch(rev({ glbUrl: "https://stage/new.glb" }), {
      ...CURATED,
      model_3d_glb_url: "  ",
    });
    expect(promo.listingPatch?.model_3d_glb_url).toBe("https://stage/new.glb");
  });

  it("CAD renders never displace a curated poster / gallery by default", () => {
    const promo = buildVisualPromotionPatch(
      rev({ renderUrls: ["https://stage/r1.webp", "https://stage/r2.webp"] }),
      CURATED,
    );
    expect(promo.listingPatch?.model_3d_poster_url).toBe(CURATED.model_3d_poster_url);
    expect(promo.listingPatch?.gallery_image_urls).toEqual(CURATED.gallery_image_urls);
  });

  it("explicit replacement swaps in the CAD renders", () => {
    const promo = buildVisualPromotionPatch(
      rev({ renderUrls: ["https://stage/r1.webp", "https://stage/r2.webp"] }),
      CURATED,
      { replaceCuratedMedia: true },
    );
    expect(promo.listingPatch?.model_3d_poster_url).toBe("https://stage/r1.webp");
    expect(promo.listingPatch?.gallery_image_urls).toEqual([
      "https://stage/r1.webp",
      "https://stage/r2.webp",
    ]);
  });

  it("an explicit replacement with no renders still keeps curated media", () => {
    const promo = buildVisualPromotionPatch(rev(), CURATED, { replaceCuratedMedia: true });
    expect(promo.listingPatch?.gallery_image_urls).toEqual(CURATED.gallery_image_urls);
  });

  it("source: approveCadVisualsAction only replaces on an explicit flag", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/cad-intake-actions.ts"),
      "utf8",
    );
    expect(src).toContain("replaceCuratedMedia: input.replaceCuratedMedia === true");
  });
});
