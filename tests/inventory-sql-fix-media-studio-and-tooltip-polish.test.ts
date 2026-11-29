import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SNAPSHOT_UPSERT_CHUNK_SIZE,
  sanitizeSyncMetaError,
} from "@/server/stock/showroom-snapshot";
import { sanitizeShowroomSyncWarning } from "@/server/stock/hub-sync-freshness";
import {
  cleanDescriptionHtmlForEditor,
  seedFreightFromListing,
} from "@/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer";
import {
  ACTION_GUIDE_TOOLTIP_OPEN_EVENT,
  computeClampedTooltipPosition,
} from "@/components/ui/ActionGuideTooltip";
import { freightDimsBadge } from "@/server/ecommerce/portal-readiness";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

describe("Strike I — WS1: Typed Drizzle upsertSnapshotRows & SQL Error Sanitization", () => {
  it("uses typed Drizzle insert().values().onConflictDoUpdate() in 250-row chunks without raw ${now} SQL", () => {
    expect(SNAPSHOT_UPSERT_CHUNK_SIZE).toBe(250);
    const snapSrc = read("src/server/stock/showroom-snapshot.ts");
    const upsertIdx = snapSrc.indexOf("export async function upsertSnapshotRows(");
    expect(upsertIdx).toBeGreaterThan(-1);
    const upsertBody = snapSrc.slice(upsertIdx, upsertIdx + 2200);

    expect(upsertBody).toContain(".insert(katana_showroom_snapshot)");
    expect(upsertBody).toContain(".onConflictDoUpdate(");
    expect(upsertBody).toContain("location_id: row.locationId ?? 0");
    expect(upsertBody).toContain("updated_at: now");
    expect(upsertBody).not.toContain("INSERT INTO \"katana_showroom_snapshot\"");
    expect(upsertBody).not.toContain("${now}");
    expect(snapSrc).toContain("katana_showroom_snapshot_variant_loc_plain_uidx");
    expect(snapSrc).toContain("sanitizeShowroomSyncWarning(meta?.last_error ?? null)");
  });

  it("sanitizeSyncMetaError & sanitizeShowroomSyncWarning block Failed query / SQL dumps / oversize traces", () => {
    const rawSqlDump =
      'Failed query: INSERT INTO "katana_showroom_snapshot" ("variant_id", "location_id") VALUES ($1, $2, $3) params: 123, Sun Nov 29 2026 16:54:51 GMT+0000';
    expect(sanitizeSyncMetaError(rawSqlDump)).toBe("Snapshot write error");
    expect(sanitizeSyncMetaError("x".repeat(250))).toBe("Snapshot write error");
    expect(sanitizeSyncMetaError("  ")).toBeNull();
    expect(sanitizeSyncMetaError("Short error")).toBe("Short error");

    expect(sanitizeShowroomSyncWarning(rawSqlDump)).toBeNull();
    expect(sanitizeShowroomSyncWarning("DrizzleQueryError: invalid input syntax")).toBeNull();
    expect(sanitizeShowroomSyncWarning("PostgresError: deadlock detected")).toBeNull();
    expect(sanitizeShowroomSyncWarning("SELECT * FROM katana_showroom_snapshot")).toBeNull();
    expect(sanitizeShowroomSyncWarning("values ($1, $2, $3)")).toBeNull();
    expect(sanitizeShowroomSyncWarning("a".repeat(221))).toBeNull();
    expect(sanitizeShowroomSyncWarning("Warehouse B is offline")).toBe("Warehouse B is offline");

    const liveStock = read("src/app/showroom/stock/LiveStockView.tsx");
    expect(liveStock).toContain("sanitizeShowroomSyncWarning(listed.error)");
    expect(liveStock).toContain("sanitizeShowroomSyncWarning(stock.error)");
  });
});

describe("Strike I — WS2: + Stage Media / 3D Wiring, 0ms Freight Seeding & Prominent Upload Dropzones", () => {
  it("Model3dCell stops propagation, uses crisp interactive styling, and EcommerceCertificationPortal routes it to media", () => {
    const phase1 = read("src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx");
    expect(phase1).toContain("e.stopPropagation();");
    expect(phase1).toContain("onOpen?.();");
    expect(phase1).toContain("+ Stage Media / 3D");
    expect(phase1).toContain("cursor-pointer");

    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toMatch(
      /<Model3dCell[\s\S]*?onOpen=\{\(\) => onOpenProductEdit\(row, "media"\)\}/,
    );
  });

  it("PortalProductDrawer seeds Freight Packaging at 0ms from initialListing without blanking on SKU change", () => {
    expect(
      seedFreightFromListing({
        globalSku: "FIN-OCN-SOF-84X38",
        productName: 'Ocean Sofa 84"',
        hubWeight: "121.31 lbs",
        hubLength: '84"',
        hubDepth: "38",
        hubHeight: "33",
      }),
    ).toEqual({
      weightLb: "121.31",
      lengthIn: "84",
      widthIn: "38",
      heightIn: "33",
    });

    const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
    expect(drawer).toContain("useState(() => seedFreightFromListing(initialListing).weightLb)");
    expect(drawer).toContain("useState(() => seedFreightFromListing(initialListing).lengthIn)");
    expect(drawer).toContain("useState(() => seedFreightFromListing(initialListing).widthIn)");
    expect(drawer).toContain("useState(() => seedFreightFromListing(initialListing).heightIn)");
    expect(drawer).toContain("const seededFreight = seedFreightFromListing(l);");
    expect(drawer).toContain("setWeightLb(seededFreight.weightLb)");
    expect(drawer).not.toMatch(/setWeightLb\(""\)/);
  });

  it("scrolls mediaRef with block: 'start' and promotes prominent photo/GLB/USDZ dropzones near top of 3D & Gallery Studio", () => {
    const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
    expect(drawer).toContain('mediaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })');
    expect(drawer).toContain('data-testid="portal-drawer-upload-dropzones"');
    expect(drawer).toContain("Upload Product Photo (JPG/PNG/WebP)");
    expect(drawer).toContain("Upload 3D Model (.GLB)");
    expect(drawer).toContain("Upload iOS AR (.USDZ)");

    const dropzonesIdx = drawer.indexOf('data-testid="portal-drawer-upload-dropzones"');
    const materialSlotsIdx = drawer.indexOf("Material Slots");
    expect(dropzonesIdx).toBeGreaterThan(-1);
    expect(materialSlotsIdx).toBeGreaterThan(dropzonesIdx);
  });
});

describe("Strike I — WS3: Viewport-Clamped ?-Only ActionGuideTooltip", () => {
  it("binds hover/focus strictly to action-guide-trigger, uses fixed positioning, and broadcasts single-open event", () => {
    expect(ACTION_GUIDE_TOOLTIP_OPEN_EVENT).toBe("ccpatio:tooltip-open");
    const tooltipSrc = read("src/components/ui/ActionGuideTooltip.tsx");

    const wrapperIdx = tooltipSrc.indexOf('data-testid="action-guide-tooltip-wrapper"');
    const wrapperEnd = tooltipSrc.indexOf(">", wrapperIdx);
    const wrapperTag = tooltipSrc.slice(wrapperIdx - 120, wrapperEnd + 1);
    expect(wrapperTag).not.toContain("onMouseEnter");
    expect(wrapperTag).not.toContain("onFocus");

    const triggerIdx = tooltipSrc.indexOf("ref={triggerRef}");
    const triggerEnd = tooltipSrc.indexOf('data-testid="action-guide-trigger"', triggerIdx);
    const triggerTag = tooltipSrc.slice(triggerIdx, triggerEnd + 40);
    expect(triggerTag).toContain("onMouseEnter={openGuide}");
    expect(triggerTag).toContain("onMouseLeave={scheduleClose}");
    expect(triggerTag).toContain("onFocus={openGuide}");

    expect(tooltipSrc).toContain("fixed z-[100]");
    expect(tooltipSrc).toContain("ACTION_GUIDE_TOOLTIP_OPEN_EVENT");
    expect(tooltipSrc).toContain('window.addEventListener("scroll", onViewportChange, true)');
    expect(tooltipSrc).toContain('window.addEventListener("resize", onViewportChange)');
  });

  it("computeClampedTooltipPosition clamps right-edge buttons inside viewport and flips above near bottom", () => {
    // Near right edge of 1024px iframe
    const rightPos = computeClampedTooltipPosition({
      triggerRect: { top: 200, bottom: 220, left: 990, right: 1010 },
      viewportWidth: 1024,
      viewportHeight: 768,
      popoverHeight: 170,
    });
    expect(rightPos.left).toBe(1024 - 288 - 12);
    expect(rightPos.left + rightPos.width).toBeLessThanOrEqual(1024 - 12);
    expect(rightPos.placedAbove).toBe(false);
    expect(rightPos.top).toBe(228);

    // Near left edge
    const leftPos = computeClampedTooltipPosition({
      triggerRect: { top: 100, bottom: 120, left: 20, right: 40 },
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(leftPos.left).toBe(12);

    // Near bottom edge (< 190px space below)
    const bottomPos = computeClampedTooltipPosition({
      triggerRect: { top: 650, bottom: 670, left: 400, right: 420 },
      viewportWidth: 1024,
      viewportHeight: 768,
      popoverHeight: 180,
    });
    expect(bottomPos.placedAbove).toBe(true);
    expect(bottomPos.top).toBe(650 - 180 - 8);
  });
});

describe("Strike I — WS4: Copy <p> Tag Stripping, Plain-English Add-On Labels & Unit-Resilient Freight Badge", () => {
  it("cleanDescriptionHtmlForEditor strips <p> wrappers and decodes &nbsp;/&amp;", () => {
    expect(
      cleanDescriptionHtmlForEditor("<p>The Ocean Sofa&nbsp;blends lines.</p><p>Second paragraph.</p>"),
    ).toBe("The Ocean Sofa blends lines.\n\nSecond paragraph.");
    expect(cleanDescriptionHtmlForEditor("Plain text already.")).toBe("Plain text already.");
    expect(cleanDescriptionHtmlForEditor(null)).toBe("");
  });

  it("replaces Directive / Upgrade with Order Note (No Katana SKU) and adds Custom +$ hint", () => {
    const drawer = read("src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx");
    expect(drawer).toContain("Order Note (No Katana SKU)");
    expect(drawer).not.toContain("Directive / Upgrade");
    expect(drawer).toContain("Leave blank to charge the default +$ price");
  });

  it("freightDimsBadge accepts numeric strings with trailing unit suffixes and rejects missing/zero", () => {
    expect(
      freightDimsBadge({ weightLb: "84.82 lbs", lengthIn: '48"', widthIn: "34 in", heightIn: "31" }),
    ).toBe("Ready");
    expect(
      freightDimsBadge({ weightLb: "", lengthIn: "48", widthIn: "34", heightIn: "31" }),
    ).toBe("Missing Dims");
    expect(
      freightDimsBadge({ weightLb: "0", lengthIn: "48", widthIn: "34", heightIn: "31" }),
    ).toBe("Missing Dims");
  });

  it("ops repair script closes DB and exits cleanly with zero DROP/TRUNCATE", () => {
    const script = read("scripts/ops/repair-showroom-snapshot-and-mini-loveseats.ts");
    expect(script).toContain("await closeDb()");
    expect(script).toContain("process.exit(0)");
    expect(script).not.toMatch(/\b(DROP|TRUNCATE)\b/i);
  });
});
