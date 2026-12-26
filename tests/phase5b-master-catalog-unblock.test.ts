/**
 * Phase 5.1 (`phase2/05b-master-catalog-unblock`): Desktop Master Catalog unblock.
 *
 *  1. Storefront preview photo controls (hero / delete / upload / reorder) + gallery re-order action.
 *  2. Add-on price guard semantics, family-apply override carry-forward, `position` ordering.
 *  3. Partner catalog harvest `apply`, `?embedToken=` + kept-Hub counts, Hub → Woo push RBAC.
 *  4. 50 MiB caps, server EXIF/GPS strip, green Hi-Res pill, multi-image Woo hero sync.
 *
 * No network, no live DB: route auth, DB client, audit log and photo pipeline I/O are mocked.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  actor: null as null | Record<string, unknown>,
  session: null as null | Record<string, unknown>,
  listing: null as null | Record<string, unknown>,
  updates: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  harvestCatalogCalls: [] as Array<Record<string, unknown>>,
  harvest3dCalls: 0,
  revalidated: [] as string[],
  stagingPushCalls: [] as Array<Record<string, unknown>>,
  syncApprovedCalls: [] as unknown[][],
  bustCalls: 0,
  derivativeDims: [] as Array<{ width: number; height: number }>,
  /** Stage 4 R1: verified Staff Sign-In identity seen by upgradeToVerifiedCatalogApprover. */
  staff: null as null | { email: string; name: string; ghl_role: null },
}));

// Stage 4 R1: mirror the real upgrade contract (base unless a verified approver replaces it).
vi.mock("@/server/staff/staff-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/staff/staff-auth")>()),
  upgradeToVerifiedCatalogApprover: vi.fn(
    async (
      base: { email: string; name: string; ghl_role?: string | null } | null,
      canApprove: (s: { email: string; name: string; ghl_role?: string | null }) => boolean,
    ) => {
      if (base && canApprove(base)) return base;
      if (!h.staff) return base;
      return canApprove(h.staff) ? h.staff : base;
    },
  ),
}));

vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  revalidatePath: (p: string) => {
    h.revalidated.push(p);
  },
}));

vi.mock("@/server/ecommerce/portal-route-auth", () => ({
  authorizeEcommerceOperatorRequest: vi.fn(async () => h.actor ?? { ok: false }),
}));

vi.mock("@/lib/pim-audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pim-audit")>()),
  getPimSession: vi.fn(async () => h.session),
}));

vi.mock("@/server/db/client", () => {
  const selectChain: Record<string, unknown> = {};
  for (const k of ["from", "leftJoin", "innerJoin", "where", "orderBy"]) {
    selectChain[k] = () => selectChain;
  }
  selectChain.limit = async () => (h.listing ? [h.listing] : []);
  const db = {
    select: () => selectChain,
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: async () => {
          h.updates.push(v);
        },
      }),
    }),
    insert: () => ({
      values: () => ({ onConflictDoUpdate: async () => undefined, returning: async () => [] }),
    }),
  };
  return { getDb: () => db };
});

vi.mock("@/server/ecommerce/portal-audit-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/ecommerce/portal-audit-log")>()),
  writePortalAuditEntry: vi.fn(async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return { id: "audit-1" };
  }),
  resolvePortalActorLabel: (email: string | null | undefined) => String(email ?? "unknown"),
}));

vi.mock("@/server/ecommerce/pull-feed-cache-bust", () => ({
  bustWooPullFeedCache: vi.fn(async () => {
    h.bustCalls += 1;
  }),
}));

vi.mock("@/server/showroom/revalidate-showroom-media", () => ({
  revalidateShowroomMedia: vi.fn(),
}));

vi.mock("@/server/ecommerce/woo-harvest-catalog", () => ({
  runWooHarvestCatalog: vi.fn(async (input: Record<string, unknown>) => {
    h.harvestCatalogCalls.push(input);
    return {
      ok: true,
      mode: input.mode,
      scanned: 3,
      updated: input.mode === "apply" ? 2 : 0,
      wouldUpdate: input.mode === "apply" ? 0 : 2,
      batchId: "batch-qa",
      diffs: [
        { sku: "FIN-QA-1", field: "seo_title", action: "updated" },
        { sku: "FIN-QA-1", field: "gallery_image_urls", action: "skipped_hub_has_value" },
        { sku: "FIN-QA-2", field: "slug", action: "skipped_locked" },
      ],
    };
  }),
}));

vi.mock("@/server/ecommerce/woo-harvest-3d", () => ({
  runWooHarvest3d: vi.fn(async () => {
    h.harvest3dCalls += 1;
    return { ok: true, updated: 0, imagesUpdated: 0 };
  }),
}));

vi.mock("@/app/embed/admin/master-catalog/actions", () => ({
  runPortalStagingPush: vi.fn(async (input: Record<string, unknown>) => {
    h.stagingPushCalls.push(input);
    return { ok: true, simulated: false, failures: [] };
  }),
  syncApprovedToWoo: vi.fn(async (...args: unknown[]) => {
    h.syncApprovedCalls.push(args);
    return { ok: true, results: [] };
  }),
  undoPortalHarvestBatchAction: vi.fn(),
}));

vi.mock("@/server/assets/photo-pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/assets/photo-pipeline")>();
  return {
    ...actual,
    catalogDerivativePipeline: () => "derivative",
    identifyWooWebSource: async (src: string) => ({
      sha256: `sha-${src.length}`,
      bucket: "cad-models",
      path: "qa/hero.jpg",
      src,
    }),
    lookupWooMediaAttachments: async () => new Map<string, number>(),
    materializeWooWebDerivative: async (
      _identity: unknown,
      naming: { slug: string; galleryIndex: number } | null,
    ) => {
      const master = await sharp({
        create: { width: 4000, height: 3000, channels: 3, background: { r: 90, g: 120, b: 150 } },
      })
        .jpeg()
        .toBuffer();
      const web = await actual.buildWooWebDerivative(master);
      h.derivativeDims.push({ width: web.width, height: web.height });
      const name = `${naming?.slug ?? "qa"}-${naming?.galleryIndex ?? 0}-abcd1234.webp`;
      return {
        webPath: `woo-web/${name}`,
        webUrl: `https://qa-hub.invalid/storage/v1/object/public/product-images/woo-web/${name}`,
      };
    },
  };
});

import {
  hasAddonPriceOverrideMutation,
} from "@/server/ecommerce/admin-price-guard";
import {
  compareStorefrontAddonSkus,
  mergeFamilyAddonsForSibling,
  moveAssignedAddonEntry,
  normalizeAssignedAddonEntries,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  sortAssignedAddonEntries,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { sanitizeInboundAssignedAddons } from "@/server/ecommerce/portal-merchandising";
import {
  GALLERY_CURATED_LOCK_KEY,
  isGalleryCuratedByOperator,
  moveGalleryUrl,
  validateGalleryPermutation,
  withGalleryCuratedLock,
} from "@/server/ecommerce/gallery-curation-pure";
import { reorderProductGalleryImagesAction } from "@/app/embed/admin/master-catalog/ecommerce/actions";
import { POST as harvestPost } from "@/app/api/ecommerce/woo-harvest-3d/route";
import { POST as wooSyncPost } from "@/app/api/ecommerce/woo-sync/route";
import {
  applyWooMediaReuse,
  planWooParentImages,
} from "@/server/woocommerce/woo-catalog-sync";
import { stripImageMasterMetadata, sniffImageMasterFormat } from "@/server/assets/image-master-strip";
import { IMAGE_MAX_BYTES } from "@/server/assets/presign-policy";
import { KIND_POLICY } from "@/server/pim/asset-vault";
import { M_COPY } from "@/lib/m/m-copy";
import { mediaBadge, mediaReadinessPill } from "@/server/ecommerce/portal-readiness";
import {
  checkStagedImageSize,
  shouldSkipBrowserReencode,
} from "@/lib/staged-media-upload-policy";
import {
  countHarvestKeptHubValue,
  harvestRouteQuery,
} from "@/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal";
import {
  ECOMMERCE_CATALOG_APPROVER_EMAILS,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { GHL_EMBED_PRINCIPAL_EMAIL } from "@/lib/pim-audit";
import {
  defaultLiveCatalogPushAllowlist,
  isLiveCatalogPushAllowed,
  LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE,
  LIVE_PUSH_STAFF_SIGN_IN_MESSAGE,
  resolveLiveCatalogPushAccess,
} from "@/server/ecommerce/live-push-trust";
import { POST as stagingPushPost } from "@/app/api/ecommerce/portal-staging-push/route";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Tracked roster constants only — never hard-coded staff / partner emails. */
const INTERNAL_APPROVER = ECOMMERCE_CATALOG_APPROVER_EMAILS.find((e) => !e.endsWith("@primeview.com"))!;
/** The PrimeView approver who is also on the live-push allowlist (Yardi). */
const PARTNER_APPROVER = ECOMMERCE_CATALOG_APPROVER_EMAILS.find(
  (e) => e.endsWith("@primeview.com") && isLiveCatalogPushAllowed({ email: e }),
)!;
const PARTNER_SESSION = {
  email: "qa-partner@primeview.invalid",
  name: "QA Partner",
  ghl_role: "partner_ecommerce",
};

const ENV_KEYS = [
  "CATALOG_PUBLISH_MODE",
  "WOO_CATALOG_PUBLISH_MODE",
  "WOOCOMMERCE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  h.actor = null;
  h.session = null;
  h.listing = null;
  h.updates = [];
  h.audits = [];
  h.harvestCatalogCalls = [];
  h.harvest3dCalls = 0;
  h.revalidated = [];
  h.stagingPushCalls = [];
  h.syncApprovedCalls = [];
  h.bustCalls = 0;
  h.derivativeDims = [];
  h.staff = null;
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.CATALOG_PUBLISH_MODE = "log";
  process.env.WOO_CATALOG_PUBLISH_MODE = "log";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function jsonPost(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── 2. Add-on price guard + family apply + position ──────────────────────────

describe("Phase 5.1 · hasAddonPriceOverrideMutation", () => {
  const before: AssignedAddonEntry[] = [
    { addonSku: "ADD-ARM", enabled: true, priceOverride: 150 },
    { addonSku: "ADD-CST", enabled: true, priceOverride: null },
  ];

  it("removing an add-on that carries an override is NOT a price mutation", () => {
    expect(hasAddonPriceOverrideMutation(before, [before[1]!])).toBe(false);
  });

  it("disabling an add-on and preserving its override is NOT a price mutation", () => {
    expect(
      hasAddonPriceOverrideMutation(before, [
        { addonSku: "ADD-ARM", enabled: false, priceOverride: 150 },
        before[1]!,
      ]),
    ).toBe(false);
  });

  it("echoing an unchanged override in another money spelling is NOT a mutation", () => {
    expect(
      hasAddonPriceOverrideMutation(before, [
        { addonSku: "add-arm", priceOverride: 150.0 },
      ]),
    ).toBe(false);
  });

  it("adding a new SKU without an override is NOT a mutation; with one it IS", () => {
    expect(
      hasAddonPriceOverrideMutation(before, [...before, { addonSku: "ADD-NEW", enabled: true }]),
    ).toBe(false);
    expect(
      hasAddonPriceOverrideMutation(before, [
        ...before,
        { addonSku: "ADD-NEW", enabled: true, priceOverride: 49 },
      ]),
    ).toBe(true);
  });

  it("changing or clearing an existing SKU's override IS a mutation", () => {
    expect(
      hasAddonPriceOverrideMutation(before, [
        { addonSku: "ADD-ARM", enabled: true, priceOverride: 175 },
        before[1]!,
      ]),
    ).toBe(true);
    expect(
      hasAddonPriceOverrideMutation(before, [
        { addonSku: "ADD-ARM", enabled: true, priceOverride: null },
        before[1]!,
      ]),
    ).toBe(true);
  });

  it("canEditCatalogPrices stays strictly admin-only (partners still blocked)", async () => {
    const { canEditCatalogPrices } = await import("@/server/ecommerce/admin-price-guard");
    expect(canEditCatalogPrices({ email: PARTNER_SESSION.email, partnerSession: true })).toBe(false);
    expect(canEditCatalogPrices({ email: GHL_EMBED_PRINCIPAL_EMAIL, embedSession: true })).toBe(false);
  });
});

describe("Phase 5.1 · family apply preserves each sibling's own priceOverride", () => {
  it("partner family-apply re-orders / disables without rewriting sibling dollar prices", () => {
    const primaryBefore: AssignedAddonEntry[] = [
      { addonSku: "ADD-ARM", enabled: true, priceOverride: 100 },
      { addonSku: "ADD-CST", enabled: true, priceOverride: null },
    ];
    // Partner disabled casters and moved arms below casters — no price edits.
    const primaryAfter: AssignedAddonEntry[] = [
      { addonSku: "ADD-CST", enabled: false, priceOverride: null, position: 1 },
      { addonSku: "ADD-ARM", enabled: true, priceOverride: 100, position: 0 },
    ];
    const siblingBefore: AssignedAddonEntry[] = [
      { addonSku: "ADD-ARM", enabled: true, priceOverride: 220 },
      { addonSku: "ADD-CST", enabled: true, priceOverride: 60 },
    ];
    const merged = mergeFamilyAddonsForSibling({ primaryBefore, primaryAfter, siblingBefore });
    const bySku = new Map(merged.map((e) => [e.addonSku, e]));
    expect(bySku.get("ADD-ARM")).toMatchObject({ enabled: true, priceOverride: 220, position: 0 });
    expect(bySku.get("ADD-CST")).toMatchObject({ enabled: false, priceOverride: 60, position: 1 });
    // The guard is evaluated against the sibling's before vs merged-after → allowed for partners.
    expect(hasAddonPriceOverrideMutation(primaryBefore, primaryAfter)).toBe(false);
    expect(hasAddonPriceOverrideMutation(siblingBefore, merged)).toBe(false);
    // The OLD behaviour (copy the primary list verbatim) would have tripped the admin guard.
    expect(hasAddonPriceOverrideMutation(siblingBefore, primaryAfter)).toBe(true);
  });

  it("an admin's real primary price edit still propagates (and is still guarded)", () => {
    const primaryBefore: AssignedAddonEntry[] = [{ addonSku: "ADD-ARM", enabled: true, priceOverride: 100 }];
    const primaryAfter: AssignedAddonEntry[] = [{ addonSku: "ADD-ARM", enabled: true, priceOverride: 130 }];
    const siblingBefore: AssignedAddonEntry[] = [{ addonSku: "ADD-ARM", enabled: true, priceOverride: 220 }];
    const merged = mergeFamilyAddonsForSibling({ primaryBefore, primaryAfter, siblingBefore });
    expect(merged[0]).toMatchObject({ priceOverride: 130 });
    expect(hasAddonPriceOverrideMutation(siblingBefore, merged)).toBe(true);
  });

  it("a SKU the sibling never had arrives with no override (never a silent price)", () => {
    const merged = mergeFamilyAddonsForSibling({
      primaryBefore: [{ addonSku: "ADD-ARM", enabled: true, priceOverride: 100 }],
      primaryAfter: [{ addonSku: "ADD-ARM", enabled: true, priceOverride: 100 }],
      siblingBefore: [],
    });
    expect(merged[0]).toMatchObject({ addonSku: "ADD-ARM", priceOverride: null });
    expect(hasAddonPriceOverrideMutation([], merged)).toBe(false);
  });

  it("both family-apply save paths use the merged sibling list before writing", () => {
    const mc = read("src/app/embed/admin/master-catalog/actions.ts");
    const ec = read("src/app/embed/admin/master-catalog/ecommerce/actions.ts");
    expect(mc).toContain("mergeFamilyAddonsForSibling({");
    expect(mc).toContain("hasAddonPriceOverrideMutation(sibBeforeAddons, sibMergedAfter)");
    expect(ec).toContain("hasAddonPriceOverrideMutation(sib.assigned_addons, siblingNext.get(sib.id) ?? [])");
    expect(ec).toContain("assigned_addons: siblingNext.get(sib.id) ?? normalized");
  });
});

describe("Phase 5.1 · AssignedAddonEntry.position ordering", () => {
  const catalog: StorefrontAddonView[] = ["ADD-AAA", "ADD-BBB", "ADD-CCC"].map((sku, i) => ({
    addonSku: sku,
    displayName: `QA ${sku}`,
    description: "",
    priceDelta: 10 * (i + 1),
    pricingMode: "flat",
    applicableArchetypes: ["seating"],
    katanaVariantId: null,
    katanaMatchedSku: sku,
    katanaMatchedName: sku,
    imageUrl: null,
    isActive: true,
    sortOrder: i,
    updatedAt: "1970-01-01T00:00:00.000Z",
  }));

  it("normalizers and the inbound sanitizer preserve position", () => {
    const n = normalizeAssignedAddonEntries([{ addonSku: "ADD-AAA", enabled: true, position: 2 }]);
    expect(n[0]).toMatchObject({ position: 2 });
    const s = sanitizeInboundAssignedAddons([{ addonSku: "ADD-AAA", enabled: true, position: 3 }]);
    expect(s[0]).toMatchObject({ position: 3 });
    // No position → no key (existing rows stay byte-identical).
    expect("position" in normalizeAssignedAddonEntries([{ addonSku: "ADD-AAA", enabled: true }])[0]!).toBe(false);
  });

  it("resolver + Woo feed serializer sort by position when any entry defines it", () => {
    const assigned: AssignedAddonEntry[] = [
      { addonSku: "ADD-AAA", enabled: true, position: 2 },
      { addonSku: "ADD-BBB", enabled: true, position: 0 },
      { addonSku: "ADD-CCC", enabled: true, position: 1 },
    ];
    const resolved = resolveListingStorefrontAddons(assigned, catalog);
    expect(resolved.map((a) => a.addonSku)).toEqual(["ADD-BBB", "ADD-CCC", "ADD-AAA"]);
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed.map((a) => a.addonSku)).toEqual(["ADD-BBB", "ADD-CCC", "ADD-AAA"]);
    // Array order is the WP contract; `position` itself is not serialized.
    expect(feed.every((a) => !("position" in a))).toBe(true);
  });

  it("falls back to compareStorefrontAddonSkus when no entry defines position", () => {
    const assigned: AssignedAddonEntry[] = [
      { addonSku: "ADD-CCC", enabled: true },
      { addonSku: "ADD-AAA", enabled: true },
      { addonSku: "ADD-BBB", enabled: true },
    ];
    const expected = ["ADD-AAA", "ADD-BBB", "ADD-CCC"].sort(compareStorefrontAddonSkus);
    expect(resolveListingStorefrontAddons(assigned, catalog).map((a) => a.addonSku)).toEqual(expected);
    expect(
      serializeAddonsForWooFeed(resolveListingStorefrontAddons(assigned, catalog)).map((a) => a.addonSku),
    ).toEqual(expected);
  });

  it("moveAssignedAddonEntry swaps enabled entries and re-numbers position without re-pricing", () => {
    const start: AssignedAddonEntry[] = [
      { addonSku: "ADD-AAA", enabled: true, priceOverride: 5 },
      { addonSku: "ADD-BBB", enabled: true },
      { addonSku: "ADD-CCC", enabled: false, priceOverride: 9 },
    ];
    const moved = moveAssignedAddonEntry(start, "ADD-BBB", "up");
    expect(sortAssignedAddonEntries(moved).map((e) => e.addonSku)).toEqual(["ADD-BBB", "ADD-AAA", "ADD-CCC"]);
    expect(moved.find((e) => e.addonSku === "ADD-AAA")).toMatchObject({ priceOverride: 5, position: 1 });
    expect(moved.find((e) => e.addonSku === "ADD-CCC")).toMatchObject({ enabled: false, priceOverride: 9 });
    expect(hasAddonPriceOverrideMutation(start, moved)).toBe(false);
  });

  it("Master Catalog saves drop the pull-feed substrate cache", () => {
    const ec = read("src/app/embed/admin/master-catalog/ecommerce/actions.ts");
    const mc = read("src/app/embed/admin/master-catalog/actions.ts");
    const bust = read("src/server/ecommerce/pull-feed-cache-bust.ts");
    expect(bust).toContain("clearWooPullFeedSubstrateCache()");
    expect((ec.match(/await bustWooPullFeedCache\(\)/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(mc).toContain("bustWooPullFeedCache");
  });
});

describe("Phase 5.1 · PortalProductDrawer Save Details + add-on controls (source contract)", () => {
  const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");

  it("handleSave wraps the save in try / catch / finally { setSaving(false) } with a visible toast", () => {
    const m = drawer.match(/async function handleSave\(\) \{([\s\S]*?)\n  \}\n/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("try {");
    expect(m![1]).toContain("await runSaveDetails();");
    expect(m![1]).toContain("onToast(msg)");
    expect(m![1]).toMatch(/finally \{\s*setSaving\(false\);/);
  });

  it("uncheck / Clear All keep `{ ...entry, enabled: false }`; partners default family apply OFF", () => {
    expect(drawer).toContain("prev.map((e) => ({ ...e, enabled: false }))");
    expect(drawer).toContain("? [...filtered, { ...entry, enabled: false }]");
    expect(drawer).toContain("useState(() => !partnerSession)");
    expect(read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx")).toContain(
      "partnerSession={partnerUi}",
    );
  });

  it("renders ↑ / ↓ reorder buttons that write position", () => {
    expect(drawer).toContain("portal-drawer-addon-move-up-");
    expect(drawer).toContain("portal-drawer-addon-move-down-");
    expect(drawer).toContain("moveAssignedAddonEntry(prev, s, direction)");
  });
});

// ─── 1. Storefront preview photo controls + gallery re-order ──────────────────

describe("Phase 5.1 · CustomerStorefrontPreview wiring", () => {
  const preview = read("src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx");
  const panel = read("src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx");
  const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");

  it("thumbnail controls are visible on touch / focus, not hover-only", () => {
    expect(preview).toContain("mt-1 flex w-16 flex-col items-stretch justify-end gap-0.5 rounded bg-slate-900/80 p-0.5 pointer-fine:mt-0 pointer-fine:w-auto pointer-fine:rounded-none pointer-fine:bg-black/55 pointer-fine:absolute pointer-fine:inset-0 pointer-fine:hidden pointer-fine:group-hover:flex pointer-fine:group-focus-within:flex");
    // Touch: controls flow below the 64×64 thumbnail instead of overlaying upward onto the hero image.
    expect(preview).toContain('className="h-16 w-16 rounded border border-slate-200 object-cover"');
    expect(preview).not.toMatch(/className="absolute inset-0 flex flex-col/);
    expect(preview).not.toMatch(/className="absolute inset-0 hidden [^"]*group-hover:flex"/);
    expect(preview).toContain('onMoveGallery(url!, "left")');
    expect(preview).toContain('onMoveGallery(url!, "right")');
  });

  it("panel forwards hero / delete / upload / move callbacks to the preview", () => {
    for (const prop of ["onSetHero={onSetHero}", "onDeleteGallery={onDeleteGallery}", "onUploadClick={onUploadClick}", "onMoveGallery={onMoveGallery}"]) {
      expect(panel).toContain(prop);
    }
    expect(panel).toContain("setLocalAddons(previewAddons ?? [])");
  });

  it("drawer wires the panel to promoteHero, delete, photo picker and gallery reorder, with LIVE add-ons", () => {
    expect(drawer).toContain("onSetHero={(url) => void promoteHeroImage(url)}");
    expect(drawer).toContain("onDeleteGallery={(url) => void deletePhotoFromPreview(url)}");
    expect(drawer).toContain("onUploadClick={() => setPhotoPickerOpen(true)}");
    expect(drawer).toContain("onMoveGallery={(url, direction) => void moveGalleryPhoto(url, direction)}");
    expect(drawer).toContain("previewAddons={sortAssignedAddonEntries(assignedAddons)");
    expect(drawer).not.toContain("previewAddons={[...(initialListing?.assignedAddons ?? [])]");
  });
});

describe("Phase 5.1 · gallery curation helpers", () => {
  const stored = ["https://qa.invalid/a.jpg", "https://qa.invalid/b.jpg", "https://qa.invalid/c.jpg"];

  it("validateGalleryPermutation rejects added / missing / duplicate URLs and accepts a permutation", () => {
    expect(validateGalleryPermutation(stored, [...stored, "https://qa.invalid/x.jpg"]).ok).toBe(false);
    expect(validateGalleryPermutation(stored, stored.slice(0, 2)).ok).toBe(false);
    expect(validateGalleryPermutation(stored, [stored[0], stored[0], stored[1]]).ok).toBe(false);
    expect(validateGalleryPermutation(stored, [stored[0], stored[1], stored[2], stored[2]]).ok).toBe(false);
    const ok = validateGalleryPermutation(stored, [stored[2], stored[0], stored[1].toUpperCase()]);
    expect(ok).toEqual({ ok: true, urls: [stored[2], stored[0], stored[1]] });
  });

  it("moveGalleryUrl and the curated lock marker are pure and idempotent", () => {
    expect(moveGalleryUrl(stored, stored[1]!, "left")).toEqual([stored[1], stored[0], stored[2]]);
    expect(moveGalleryUrl(stored, stored[0]!, "left")).toEqual(stored);
    expect(withGalleryCuratedLock(["title"])).toEqual(["title", GALLERY_CURATED_LOCK_KEY]);
    expect(withGalleryCuratedLock([GALLERY_CURATED_LOCK_KEY])).toEqual([GALLERY_CURATED_LOCK_KEY]);
    expect(isGalleryCuratedByOperator(["gallery_image_urls"])).toBe(true);
    expect(isGalleryCuratedByOperator(null)).toBe(false);
  });
});

describe("Phase 5.1 · reorderProductGalleryImagesAction", () => {
  const stored = ["https://qa.invalid/a.jpg", "https://qa.invalid/b.jpg", "https://qa.invalid/c.jpg"];

  beforeEach(() => {
    h.session = { ...PARTNER_SESSION };
    h.listing = { id: "lst-qa", galleryImageUrls: stored, operatorLockedFields: ["title"] };
  });

  it("rejects an unauthenticated caller", async () => {
    h.session = null;
    const res = await reorderProductGalleryImagesAction({ sku: "FIN-QA", urls: stored });
    expect(res.ok).toBe(false);
    expect(h.updates).toEqual([]);
  });

  it.each([
    ["added", [...stored, "https://qa.invalid/x.jpg"]],
    ["missing", stored.slice(1)],
    ["duplicate", [stored[0]!, stored[0]!, stored[1]!]],
  ])("rejects a %s URL and writes nothing", async (_label, urls) => {
    const res = await reorderProductGalleryImagesAction({ sku: "fin-qa", urls });
    expect(res.ok).toBe(false);
    expect(h.updates).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("writes the permutation, marks the gallery curated, audits and revalidates", async () => {
    const next = [stored[2]!, stored[0]!, stored[1]!];
    const res = await reorderProductGalleryImagesAction({ sku: "fin-qa", urls: next, embedToken: "qa" });
    expect(res).toEqual({ ok: true, galleryUrls: next });
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({
      gallery_image_urls: next,
      operator_locked_fields: ["title", GALLERY_CURATED_LOCK_KEY],
    });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      entitySku: "FIN-QA",
      beforeState: { gallery_image_urls: stored },
      afterState: { gallery_image_urls: next },
    });
    expect(h.revalidated).toContain("/embed/admin/master-catalog");
    expect(h.bustCalls).toBe(1);
  });

  it("removeProductGalleryImageAction also marks the gallery operator-curated", () => {
    const ec = read("src/app/embed/admin/master-catalog/ecommerce/actions.ts");
    const remove = ec.slice(ec.indexOf("export async function removeProductGalleryImageAction"));
    expect(remove.slice(0, 5000)).toContain("operator_locked_fields: withGalleryCuratedLock(");
  });
});

// ─── 3. Harvest apply + Hub → Woo push RBAC ───────────────────────────────────

describe("Phase 5.1 · woo-harvest-3d partner catalog apply", () => {
  const URL_BASE = "https://hub.ccpatio.invalid/api/ecommerce/woo-harvest-3d";

  it("partner catalog editor `mode: apply, catalog: true` → 200 and refreshes Master Catalog", async () => {
    h.actor = { ok: true, email: PARTNER_SESSION.email, name: "QA Partner", isPartner: true };
    const res = await harvestPost(
      jsonPost(`${URL_BASE}?embedToken=qa-token`, { mode: "apply", catalog: true, fieldGroups: ["gallery"] }),
    );
    expect(res.status).toBe(200);
    expect(h.harvestCatalogCalls).toHaveLength(1);
    expect(h.harvestCatalogCalls[0]).toMatchObject({ mode: "apply" });
    expect(h.revalidated).toContain("/embed/admin/master-catalog");
    const json = (await res.json()) as { diffs: Array<{ action: string }> };
    expect(countHarvestKeptHubValue(json.diffs)).toBe(2);
  });

  it("partner legacy non-catalog 3D `apply` → 403 internal_only (runs nothing)", async () => {
    h.actor = { ok: true, email: PARTNER_SESSION.email, name: "QA Partner", isPartner: true };
    const res = await harvestPost(jsonPost(URL_BASE, { mode: "apply" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "internal_only" });
    expect(h.harvest3dCalls).toBe(0);
    expect(h.harvestCatalogCalls).toHaveLength(0);
  });

  it("unauthenticated callers are 401", async () => {
    const res = await harvestPost(jsonPost(URL_BASE, { mode: "apply", catalog: true }));
    expect(res.status).toBe(401);
  });

  it("modal sends ?embedToken=, surfaces json.message and counts every skipped* action", () => {
    expect(harvestRouteQuery("tok en")).toBe("?embedToken=tok%20en");
    expect(harvestRouteQuery(null)).toBe("");
    expect(
      countHarvestKeptHubValue([
        { action: "skipped_hub_has_value" },
        { action: "skipped_locked" },
        { action: "skipped_quarantine" },
        { action: "updated" },
        { action: "would_update" },
      ]),
    ).toBe(3);
    const modal = read("src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx");
    expect(modal).toContain("json.message ?? json.error");
    expect(modal).toContain("fields kept Hub value");
    expect(modal).not.toContain("?token=${");
    const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    expect(portal).toMatch(/onApplied=\{\(updated\) => \{[\s\S]{0,160}onRetryListings\?\.\(\)/);
  });
});

describe("Phase 5.1 · /api/ecommerce/woo-sync push RBAC", () => {
  const SYNC_URL = "https://hub.ccpatio.invalid/api/ecommerce/woo-sync";
  const body = { confirmLiveCatalogPush: true, sku: "FIN-QA-SKU" };

  it("unauthenticated → 401, no push", async () => {
    const res = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(res.status).toBe(401);
    expect(h.stagingPushCalls).toHaveLength(0);
  });

  it("verified non-editor → 403, no push", async () => {
    h.actor = { ok: true, email: "qa-floor@ccpatio.invalid", name: "QA Floor", isPartner: false, role: "Showroom" };
    const res = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(res.status).toBe(403);
    expect(h.stagingPushCalls).toHaveLength(0);
  });

  // The store host is pinned in every case (the afterEach restores it), so the result never
  // depends on a host supplied by a local env file.
  it.each([
    // Partner sessions are covered (live store vs Staging) in the allowlist suite below.
    [
      "verified internal catalog approver on the live-push list, PRODUCTION store",
      { email: INTERNAL_APPROVER, isPartner: false },
      { email: INTERNAL_APPROVER, name: "QA", ghl_role: null },
      "production",
    ],
    [
      "GHL iframe principal, verified STAGING store",
      { email: GHL_EMBED_PRINCIPAL_EMAIL, isPartner: false, embedSession: true },
      { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed", ghl_role: null },
      "staging",
    ],
  ] as Array<
    [
      string,
      { email: string; isPartner: boolean; embedSession?: boolean },
      { email: string; name: string; ghl_role: null },
      "production" | "staging",
    ]
  >)("%s passes auth: 423 in Practice Mode, then pushes when both flags are live", async (_label, who, session, host) => {
    useWooHost(host === "production" ? PROD_WOO : STAGING_WOO);
    h.actor = { ok: true, name: "QA", embedToken: "qa-embed-token", ...who };
    h.session = { ...session };
    const practice = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(practice.status).toBe(423);
    expect(h.stagingPushCalls).toHaveLength(0);

    process.env.CATALOG_PUBLISH_MODE = "live";
    process.env.WOO_CATALOG_PUBLISH_MODE = "live";
    const live = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(live.status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
    expect(h.stagingPushCalls[0]).toMatchObject({
      mode: "sku",
      sku: "FIN-QA-SKU",
      authorizedByApiRoute: true,
      partnerSession: who.isPartner === true,
      embedToken: "qa-embed-token",
    });

    const legacy = await wooSyncPost(jsonPost(SYNC_URL, { skus: ["FIN-QA-SKU"] }));
    expect(legacy.status).toBe(200);
    expect(h.syncApprovedCalls.at(-1)).toEqual([["FIN-QA-SKU"], "qa-embed-token"]);
  });

  it("GHL iframe principal without Staff Sign-In on the PRODUCTION store: 423 in Practice, then 403 with the Staff Sign-In message and no push", async () => {
    useWooHost(PROD_WOO);
    h.actor = { ok: true, name: "QA", embedToken: "qa-embed-token", email: GHL_EMBED_PRINCIPAL_EMAIL, isPartner: false, embedSession: true };
    h.session = { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed", ghl_role: null };
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(423);
    process.env.CATALOG_PUBLISH_MODE = "live";
    process.env.WOO_CATALOG_PUBLISH_MODE = "live";
    for (const payload of [body, { skus: ["FIN-QA-SKU"] }]) {
      const denied = await wooSyncPost(jsonPost(SYNC_URL, payload));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({
        ok: false,
        error: "live_push_not_allowed",
        message: LIVE_PUSH_STAFF_SIGN_IN_MESSAGE,
      });
    }
    expect(h.stagingPushCalls).toHaveLength(0);
    expect(h.syncApprovedCalls).toHaveLength(0);
  });

  it("/m stays internal-only (no partner role in the /m staff gate)", () => {
    const mAuth = read("src/server/staff/m-route-auth.ts");
    expect(mAuth).not.toContain("canEditCatalogMerchandising");
  });
});

// ─── Stage 4 R1–R5 regression tests ───────────────────────────────────────────

const PROD_WOO = "https://www.ccpatio.com";
const STAGING_WOO = "https://ccpatiodev2.primeview.com";
function useWooHost(url: string) {
  process.env.WOOCOMMERCE_URL = url;
  process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_qa_placeholder";
  process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_qa_placeholder";
}
function goLive() {
  process.env.CATALOG_PUBLISH_MODE = "live";
  process.env.WOO_CATALOG_PUBLISH_MODE = "live";
}
const PRIMEVIEW_APPROVERS = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => e.endsWith("@primeview.com"));
const INTERNAL_APPROVERS = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => !e.endsWith("@primeview.com"));

describe("Live-push allowlist · only Rob, Mia and Yardi push approved updates to the LIVE store", () => {
  const SYNC_URL = "https://hub.ccpatio.invalid/api/ecommerce/woo-sync";
  const body = { confirmLiveCatalogPush: true, sku: "FIN-QA-SKU" };
  const onLiveList = (email: string) => defaultLiveCatalogPushAllowlist().includes(email);

  it("roster sanity: 5 approvers = 3 internal + 2 PrimeView; 3 of them (Rob, Mia, Yardi) are on the live-push list", () => {
    expect(ECOMMERCE_CATALOG_APPROVER_EMAILS).toHaveLength(5);
    expect(INTERNAL_APPROVERS).toHaveLength(3);
    expect(PRIMEVIEW_APPROVERS).toHaveLength(2);
    expect(INTERNAL_APPROVERS.filter(onLiveList)).toHaveLength(2);
    expect(PRIMEVIEW_APPROVERS.filter(onLiveList)).toHaveLength(1);
  });

  // Labels only — never print roster emails into test logs.
  it.each(
    ECOMMERCE_CATALOG_APPROVER_EMAILS.filter(onLiveList).map((e, i) => [
      `${e.endsWith("@primeview.com") ? "PrimeView" : "internal"} live-push approver #${i + 1}`,
      e,
    ]),
  )(
    "%s with a verified session: 423 in Practice Mode, live push to the PRODUCTION store when both flags are live",
    async (_kind, email) => {
      useWooHost(PROD_WOO);
      const partner = email.endsWith("@primeview.com");
      h.actor = { ok: true, email, name: "QA Approver", isPartner: partner, role: null, embedToken: "qa-embed-token" };
      h.session = { email, name: "QA Approver", ghl_role: null };
      const practice = await wooSyncPost(jsonPost(SYNC_URL, body));
      expect(practice.status).toBe(423);
      expect(h.stagingPushCalls).toHaveLength(0);
      goLive();
      const live = await wooSyncPost(jsonPost(SYNC_URL, body));
      expect(live.status).toBe(200);
      expect(h.stagingPushCalls).toHaveLength(1);
      expect(h.stagingPushCalls[0]).toMatchObject({ authorizedByApiRoute: true, embedToken: "qa-embed-token" });
    },
  );

  it.each(
    ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => !onLiveList(e)).map((e, i) => [
      `${e.endsWith("@primeview.com") ? "PrimeView" : "internal"} approver off the live-push list #${i + 1}`,
      e,
    ]),
  )(
    "%s with a verified session: 423 in Practice Mode, 403 on the PRODUCTION store, Staging still pushes",
    async (_kind, email) => {
      useWooHost(PROD_WOO);
      const partner = email.endsWith("@primeview.com");
      h.actor = { ok: true, email, name: "QA Approver", isPartner: partner, role: null, embedToken: "qa-embed-token" };
      h.session = { email, name: "QA Approver", ghl_role: null };
      expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(423);
      goLive();
      const denied = await wooSyncPost(jsonPost(SYNC_URL, body));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        ok: false,
        error: partner ? "partner_live_push_denied" : "live_push_not_allowed",
        message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE,
      });
      const legacy = await wooSyncPost(jsonPost(SYNC_URL, { skus: ["FIN-QA-SKU"] }));
      expect(legacy.status).toBe(403);
      expect(h.stagingPushCalls).toHaveLength(0);
      expect(h.syncApprovedCalls).toHaveLength(0);
      useWooHost(STAGING_WOO);
      expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(200);
      expect(h.stagingPushCalls).toHaveLength(1);
    },
  );

  it.each(PRIMEVIEW_APPROVERS.map((e, i) => [`PrimeView approver #${i + 1}`, e]))(
    "a self-asserted partner_ecommerce handoff claim for %s stays Staging-only (403 on the live store); a verified Staff Sign-In lifts it only for the live-push list",
    async (_label, email) => {
      useWooHost(PROD_WOO);
      goLive();
      h.actor = { ok: true, email, name: "QA", isPartner: true, role: "partner_ecommerce", embedToken: "qa-embed-token" };
      h.session = { email, name: "QA", ghl_role: "partner_ecommerce" };
      const denied = await wooSyncPost(jsonPost(SYNC_URL, body));
      expect(denied.status).toBe(403);
      expect(((await denied.json()) as { error?: string }).error).toBe("partner_live_push_denied");
      expect(h.stagingPushCalls).toHaveLength(0);

      h.staff = { email, name: "QA Staff Sign-In", ghl_role: null };
      const signedIn = await wooSyncPost(jsonPost(SYNC_URL, body));
      if (onLiveList(email)) {
        expect(signedIn.status).toBe(200);
        expect(h.stagingPushCalls).toHaveLength(1);
      } else {
        expect(signedIn.status).toBe(403);
        expect(h.stagingPushCalls).toHaveLength(0);
      }
    },
  );

  it("the anonymous GHL iframe principal: 403 on the live store with the Staff Sign-In message; a verified Staff Sign-In for the live-push list pushes", async () => {
    useWooHost(PROD_WOO);
    goLive();
    // The actor email is an unsigned `?email=` style hint; only the signed session counts.
    h.actor = { ok: true, email: INTERNAL_APPROVER, name: "QA", isPartner: false, embedSession: true, embedToken: "qa-embed-token" };
    h.session = { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed", ghl_role: null };
    const denied = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "live_push_not_allowed", message: LIVE_PUSH_STAFF_SIGN_IN_MESSAGE });
    expect(h.stagingPushCalls).toHaveLength(0);
    h.staff = { email: INTERNAL_APPROVER, name: "QA Staff Sign-In", ghl_role: null };
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
  });

  it("a non-approver partner: 423 in Practice, 403 on the live store, Staging host still allowed", async () => {
    useWooHost(PROD_WOO);
    h.actor = { ok: true, email: PARTNER_SESSION.email, name: "QA", isPartner: true, role: "partner_ecommerce", embedToken: "qa-embed-token" };
    h.session = { ...PARTNER_SESSION };
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(423);
    goLive();
    const prod = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(prod.status).toBe(403);
    const legacy = await wooSyncPost(jsonPost(SYNC_URL, { skus: ["FIN-QA-SKU"] }));
    expect(legacy.status).toBe(403);
    expect(h.stagingPushCalls).toHaveLength(0);
    expect(h.syncApprovedCalls).toHaveLength(0);
    // A Staff Sign-In token for a NON-approver never lifts the Staging-only rule.
    h.staff = { email: "qa-floor@ccpatio.invalid", name: "QA Floor", ghl_role: null };
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(403);
    useWooHost(STAGING_WOO);
    const staging = await wooSyncPost(jsonPost(SYNC_URL, body));
    expect(staging.status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
  });

  it("unsigned callers get 401 in both modes", async () => {
    useWooHost(PROD_WOO);
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(401);
    goLive();
    expect((await wooSyncPost(jsonPost(SYNC_URL, body))).status).toBe(401);
    expect(h.stagingPushCalls).toHaveLength(0);
  });

  it("a partner approver's push payload cannot carry price fields (body price keys never reach the push engine)", async () => {
    useWooHost(PROD_WOO);
    goLive();
    h.actor = { ok: true, email: PARTNER_APPROVER, name: "QA", isPartner: true, role: null, embedToken: "qa-embed-token" };
    h.session = { email: PARTNER_APPROVER, name: "QA", ghl_role: null };
    const smuggle = {
      ...body,
      regular_price: "1.00",
      sale_price: "0.50",
      msrp: "1.00",
      aluminumMsrp: "1.00",
      priceOverride: 1,
      assignedAddons: [{ addonSku: "ADD-QA", enabled: true, priceOverride: 1 }],
      prices: { "FIN-QA-SKU": 1 },
    };
    expect((await wooSyncPost(jsonPost(SYNC_URL, smuggle))).status).toBe(200);
    const pushed = JSON.stringify(h.stagingPushCalls[0]);
    for (const key of ["regular_price", "sale_price", "msrp", "aluminumMsrp", "priceOverride", "assignedAddons", "prices"]) {
      expect(pushed).not.toContain(key);
    }
    await wooSyncPost(jsonPost(SYNC_URL, { ...smuggle, confirmLiveCatalogPush: false, skus: ["FIN-QA-SKU"] }));
    expect(h.syncApprovedCalls.at(-1)).toEqual([["FIN-QA-SKU"], "qa-embed-token"]);
  });

  it("pure + async live-push rule: Rob, Mia and Yardi yes; Kian, John, handoff claims, the embed principal and non-approvers no; fail-closed upgrade", async () => {
    for (const email of ECOMMERCE_CATALOG_APPROVER_EMAILS) {
      expect(isLiveCatalogPushAllowed({ email, ghl_role: null }), email).toBe(onLiveList(email));
    }
    expect(ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((email) => isLiveCatalogPushAllowed({ email }))).toHaveLength(3);
    for (const email of PRIMEVIEW_APPROVERS) {
      expect(isLiveCatalogPushAllowed({ email, ghl_role: "partner_ecommerce" }), email).toBe(false);
      expect((await resolveLiveCatalogPushAccess({ email, ghl_role: "partner_ecommerce" })).allowed).toBe(false);
    }
    expect(isLiveCatalogPushAllowed({ email: GHL_EMBED_PRINCIPAL_EMAIL, ghl_role: "ghl_embed" })).toBe(false);
    expect(isLiveCatalogPushAllowed(PARTNER_SESSION)).toBe(false);
    expect(isLiveCatalogPushAllowed(null)).toBe(false);
    const offListPartnerApprover = PRIMEVIEW_APPROVERS.find((e) => !onLiveList(e))!;
    h.staff = { email: offListPartnerApprover, name: "QA", ghl_role: null };
    // Denied; the flag only words the refusal (a named person off the list is signed in).
    expect(await resolveLiveCatalogPushAccess({ ...PARTNER_SESSION })).toEqual({
      allowed: false,
      via: null,
      namedStaffSignIn: true,
    });
    h.staff = { email: PARTNER_APPROVER, name: "QA", ghl_role: null };
    expect(await resolveLiveCatalogPushAccess({ ...PARTNER_SESSION })).toEqual({ allowed: true, via: "staff_sign_in" });
    h.staff = { email: "qa-floor@ccpatio.invalid", name: "QA", ghl_role: null };
    expect((await resolveLiveCatalogPushAccess({ ...PARTNER_SESSION })).allowed).toBe(false);
  });

  it("pushSkuToWoo and runPortalStagingPush use the shared live-push allowlist (no bare isTrustedLivePushSession gate)", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain('} from "@/server/ecommerce/live-push-trust";');
    expect(actions).toContain("const liveAccess = await resolveLiveCatalogPushAccess(session);\n  if (!liveAccess.allowed) {");
    expect(actions).toContain("const isPartnerCaller = partnerFlag && !liveAccess.allowed;");
    expect(actions).not.toMatch(/!isTrustedLivePushSession\(session\)/);
    const route = read("src/app/api/ecommerce/woo-sync/route.ts");
    const lock = route.indexOf("assertCatalogWriteAllowed()");
    const liveCheck = route.indexOf("resolveLiveCatalogPushActor(");
    expect(lock).toBeGreaterThan(-1);
    expect(liveCheck).toBeGreaterThan(lock);
    expect(liveCheck).toBeLessThan(route.indexOf("runPortalStagingPush({"));
    // Prices stay admin-only: the trust module never touches canEditCatalogPrices.
    expect(read("src/server/ecommerce/live-push-trust.ts")).not.toMatch(/import[^;]*(canEditCatalogPrices|admin-price-guard)/);
  });
});

describe("Stage 4 R2 · /api/ecommerce/portal-staging-push has the same merchandising gate", () => {
  const URL_ = "https://hub.ccpatio.invalid/api/ecommerce/portal-staging-push";
  it("401 unsigned, 403 verified non-editor, editors reach the push engine", async () => {
    expect((await stagingPushPost(jsonPost(URL_, { kind: "certified_catalog" }))).status).toBe(401);
    h.actor = { ok: true, email: "qa-floor@ccpatio.invalid", name: "QA Floor", isPartner: false, role: "Showroom" };
    expect((await stagingPushPost(jsonPost(URL_, { kind: "certified_catalog" }))).status).toBe(403);
    expect(h.stagingPushCalls).toHaveLength(0);
    h.actor = { ok: true, email: INTERNAL_APPROVER, name: "QA", isPartner: false, role: null };
    expect((await stagingPushPost(jsonPost(URL_, { kind: "certified_catalog" }))).status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
  });
});

describe("Stage 4 R3 · commit-upload fails closed when an image master cannot be inspected", () => {
  it("an undownloadable cad-models JPEG / PNG / WebP is removed and refused (502), never registered with GPS", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain('target.kind === "product_3d"');
    expect(route).toContain('target.bucket === "cad-models"');
    expect(route).toContain("/\\.(jpe?g|png|webp)$/i.test(target.path)");
    expect(route).toContain("stripPublicImageOnCommit");

    const helper = read("src/server/assets/public-image-commit.ts");
    const failClosed = helper.indexOf("if (!bytes)");
    expect(failClosed).toBeGreaterThan(-1);
    const block = helper.slice(failClosed, failClosed + 450);
    expect(block).toContain("/\\.(jpe?g|png|webp)$/i.test(input.path)");
    expect(block).toContain("remove(input.bucket, input.path)");
    expect(block).toContain("status: 502");
    expect(failClosed).toBeLessThan(helper.indexOf("stripImageMasterMetadata("));
  });
});

describe("Stage 4 R4 · storefront preview photo controls are visible on every touch device", () => {
  it("visibility keys on pointer type (not viewport width) and the thumbnail is keyboard-focusable", () => {
    const preview = read("src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx");
    expect(preview).toContain("pointer-fine:hidden pointer-fine:group-hover:flex pointer-fine:group-focus-within:flex");
    expect(preview).not.toContain("sm:hidden sm:group-hover:flex");
    expect(preview).toMatch(/className="group relative"\s+tabIndex=\{0\}/);
  });
});

// ─── 4. Uploads, GPS strip, pill, Woo hero sync ───────────────────────────────

async function gpsJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 150, g: 130, b: 110 } } })
    .jpeg({ quality: 80 })
    .withExif({
      IFD0: { Make: "QA", Model: "Cam", Orientation: "1" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "33/1 29/1 40/1", GPSLongitudeRef: "W", GPSLongitude: "117/1 16/1 9/1" },
    })
    .toBuffer();
}

describe("Phase 5.1 · server-side EXIF / GPS strip for cad-models image masters", () => {
  it("strips EXIF / GPS, keeps full pixel dimensions, and verifies no metadata remains", async () => {
    const input = await gpsJpeg(3200, 2400);
    expect((await sharp(input).metadata()).exif).toBeTruthy();
    const out = await stripImageMasterMetadata(input);
    expect(out.kind).toBe("stripped");
    if (out.kind !== "stripped") return;
    expect(out.contentType).toBe("image/jpeg");
    expect([out.width, out.height]).toEqual([3200, 2400]);
    const meta = await sharp(out.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([3200, 2400]);
  });

  it("returns clean masters untouched and ignores non-images (.glb bytes)", async () => {
    const clean = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#808080" } }).png().toBuffer();
    expect((await stripImageMasterMetadata(clean)).kind).toBe("clean");
    const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
    expect(sniffImageMasterFormat(glb)).toBeNull();
    expect((await stripImageMasterMetadata(glb)).kind).toBe("not_image");
  });

  it("commit-upload runs the strip for product_3d images on cad-models before registering", () => {
    const route = read("src/app/api/assets/commit-upload/route.ts");
    expect(route).toContain('target.kind === "product_3d"');
    expect(route).toContain('target.bucket === "cad-models"');
    expect(route).toContain("stripPublicImageOnCommit");

    const helper = read("src/server/assets/public-image-commit.ts");
    expect(helper).toContain("stripImageMasterMetadata(bytes)");
    expect(helper).toContain("upsert: true");
  });
});

describe("Phase 5.1 · 50 MiB image caps shared by /m and Desktop Master Catalog", () => {
  it("KIND_POLICY primary_image / gallery equal IMAGE_MAX_BYTES (52_428_800)", () => {
    expect(IMAGE_MAX_BYTES).toBe(52_428_800);
    expect(KIND_POLICY.gallery.maxBytes).toBe(52_428_800);
    expect(KIND_POLICY.primary_image.maxBytes).toBe(52_428_800);
    expect(M_COPY.captureGalleryTooLarge).toContain("50 MB");
  });

  it("client refuses > 50 MiB before presign and skips the lossy re-encode for photo masters", () => {
    expect(checkStagedImageSize({ size: IMAGE_MAX_BYTES })).toBeNull();
    expect(checkStagedImageSize({ size: IMAGE_MAX_BYTES + 1 })).toContain("50 MB or smaller");
    expect(shouldSkipBrowserReencode({ kind: "product_3d", needsSquareCrop: false, hasTuneAdjustments: false })).toBe(true);
    expect(shouldSkipBrowserReencode({ kind: "product_3d", needsSquareCrop: false, hasTuneAdjustments: true })).toBe(false);
    expect(shouldSkipBrowserReencode({ kind: "finish_swatch", needsSquareCrop: true, hasTuneAdjustments: false })).toBe(false);
    const panel = read("src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx");
    expect(panel).toContain("checkStagedImageSize(file)");
    expect(panel).toContain("? stagedFile");
  });

  it("the High-Res pill turns green for Hub photos and .glb (mediaBadge outputs)", () => {
    expect(mediaReadinessPill(mediaBadge({ hasHubMedia: true }))).toEqual({ ready: true, label: "Hi-Res ✓" });
    expect(mediaReadinessPill(mediaBadge({ hasGlb: true })).ready).toBe(true);
    expect(mediaReadinessPill(mediaBadge({ preserveWpGallery: true }))).toEqual({
      ready: false,
      label: "Legacy/No High-Res · + Upload",
    });
    const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    expect(portal).toContain("mediaReadinessPill(media).ready");
    expect(portal).not.toContain('media.includes("Ready") || media.includes("GLB")');
  });
});

describe("Phase 5.1 · Woo parent images[] (multi-image hero sync)", () => {
  const HERO = "https://qa-hub.invalid/storage/v1/object/public/cad-models/qa/new-hero.jpg";
  const WP = [
    { id: 11, src: "https://wp.invalid/1.jpg" },
    { id: 12, src: "https://wp.invalid/2.jpg" },
    { id: 13, src: "https://wp.invalid/3.jpg" },
  ];

  it("single new hero + un-curated multi-image WP gallery → [{ src: hero }, ...{ id }]", () => {
    expect(planWooParentImages({ candidateImages: [HERO], existingImages: WP })).toEqual([
      { src: HERO },
      { id: 12 },
      { id: 13 },
    ]);
  });

  it("gallery explicitly deleted down to the hero → [{ src: hero }] (WP extras removed), even in preserve mode", () => {
    expect(
      planWooParentImages({ candidateImages: [HERO], existingImages: WP, galleryCurated: true }),
    ).toEqual([{ src: HERO }]);
    expect(
      planWooParentImages({
        candidateImages: [HERO],
        existingImages: WP,
        galleryCurated: true,
        preserveExistingImages: true,
      }),
    ).toEqual([{ src: HERO }]);
  });

  it("never sends [] and still honours preserve mode for un-curated galleries", () => {
    expect(planWooParentImages({ candidateImages: [], existingImages: WP, galleryCurated: true })).toBeNull();
    expect(
      planWooParentImages({ candidateImages: [HERO], existingImages: WP, preserveExistingImages: true }),
    ).toBeNull();
  });

  it("filename matches reuse existing attachment ids (no duplicate media)", () => {
    expect(
      planWooParentImages({ candidateImages: ["https://qa-hub.invalid/x/2.jpg", HERO], existingImages: WP }),
    ).toEqual([{ id: 12 }, { src: HERO }]);
  });

  it("applyWooMediaReuse turns the { src } hero into a <= 2048 px woo-web/*.webp derivative", async () => {
    const product: Record<string, unknown> = {
      slug: "qa-sofa",
      images: planWooParentImages({ candidateImages: [HERO], existingImages: WP }),
    };
    await applyWooMediaReuse(product, "wp.invalid");
    const images = product.images as Array<{ id?: number; src?: string }>;
    expect(images[0]!.src).toMatch(/\/woo-web\/qa-sofa-0-[a-z0-9]+\.webp$/);
    expect(images.slice(1)).toEqual([{ id: 12 }, { id: 13 }]);
    expect(h.derivativeDims).toHaveLength(1);
    expect(Math.max(h.derivativeDims[0]!.width, h.derivativeDims[0]!.height)).toBeLessThanOrEqual(2048);
  });

  it("the family push builder passes galleryCurated from operator_locked_fields", () => {
    const mc = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(mc).toContain("galleryCurated: isGalleryCuratedByOperator(r.operatorLockedFields)");
    expect(mc).toContain("galleryCurated: [seed, ...variationRows].some((r) => r.galleryCurated === true)");
  });
});

// ─── Guardrails ───────────────────────────────────────────────────────────────

describe("Phase 5.1 · zero-touch guardrails", () => {
  // Phase 7 lifted the plugin-zip deferral (v1.8.23), so the zip is checked only across Phase 5.1's
  // own commit range (5a0b3fe..a1d6c96) below — it stayed untouched there.
  const PLUGIN_ZIP = /^src\/server\/shipping\/woo-shipping-plugin-zip\.ts$/;
  const PROTECTED = [
    /^src\/proxy\.ts$/,
    /^src\/lib\/brand\/anvil-config\.ts$/,
    /^src\/server\/orders\//,
    // Later phases append NEW migrations (0100+) and journal rows; every migration that existed
    // when Phase 5.1 sealed (0000-0099) and every drizzle snapshot stay frozen.
    /^src\/server\/db\/migrations\/00\d\d_[^/]+\.sql$/,
    /^src\/server\/db\/migrations\/meta\/\d{4}_snapshot\.json$/,
    /^package(-lock)?\.json$/,
  ];

  function changedPaths(): string[] {
    const out = new Set<string>();
    const run = (cmd: string) => {
      try {
        return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        return "";
      }
    };
    for (const line of run("git status --porcelain").split(/\r?\n/)) {
      const p = line.slice(3).trim();
      if (p) out.add(p.replace(/^"|"$/g, ""));
    }
    for (const line of run("git diff --name-only 5a0b3fe").split(/\r?\n/)) {
      if (line.trim()) out.add(line.trim());
    }
    return [...out];
  }

  function gitNames(cmd: string): string[] {
    try {
      return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  it("proxy, anvil-config, orders/*, existing migrations 0000-0099, snapshots and package files are untouched", () => {
    const touched = changedPaths().filter((p) => PROTECTED.some((re) => re.test(p)));
    expect(touched).toEqual([]);
  });

  it("woo-shipping-plugin-zip was untouched across Phase 5.1's own commit range (5a0b3fe..a1d6c96)", () => {
    const names = gitNames("git diff --name-only 5a0b3fe a1d6c96");
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((p) => PLUGIN_ZIP.test(p))).toEqual([]);
  });

  it("migration 0100 is frozen once Phase 6 sealed it (3b031c0)", () => {
    const re0100 = /^src\/server\/db\/migrations\/0100_[^/]+\.sql$/;
    const porcelain = gitNames("git status --porcelain").map((l) => l.slice(3).trim());
    const since = gitNames("git diff --name-only 3b031c0");
    expect([...porcelain, ...since].filter((p) => re0100.test(p))).toEqual([]);
  });

  it("new Phase 5.1 code carries no real staff / partner emails", () => {
    for (const rel of [
      "src/server/ecommerce/gallery-curation-pure.ts",
      "src/server/ecommerce/pull-feed-cache-bust.ts",
      "src/server/assets/image-master-strip.ts",
      "src/lib/staged-media-upload-policy.ts",
    ]) {
      expect(read(rel)).not.toMatch(/[a-z0-9._%+-]+@(ccpatio|primeview|gmail)\.com/i);
    }
  });
});
