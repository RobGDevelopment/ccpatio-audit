/**
 * Day-1 Stand-In 3D `.obj` roster (master plan §2.1) — hard-blocks Accept.
 */

export type StandIn3dEntry = {
  wooProductId: number;
  familySku: string;
  familyTitle: string;
  liveModelBasename: string;
  reason: string;
  catalogLxWxHIn: { l: number; w: number; h: number | null };
  meshIntentLxWxHIn: { l: number; w: number; h: number | null };
  deltaLIn: number;
};

/** Exact 7 stand-in products from live cert 2026-12-12. */
export const STAND_IN_3D_ENTRIES: readonly StandIn3dEntry[] = [
  {
    wooProductId: 30390,
    familySku: "FIN-BRV-DOU-CHS-58X79",
    familyTitle: "Bravada Double Chaise",
    liveModelBasename: "8-BRAVADA-single-chaise-lounge-1.obj",
    reason: "Shared w/ Single (#27703)",
    catalogLxWxHIn: { l: 58, w: 79, h: null },
    meshIntentLxWxHIn: { l: 30, w: 79, h: null },
    deltaLIn: 28,
  },
  {
    wooProductId: 8598,
    familySku: "FIN-BRK-DOU-CHS-58X79",
    familyTitle: "Brooklyn Double Chaise",
    liveModelBasename: "11-BROOKLYN-single-chaise-lounge-1.obj",
    reason: "Shared w/ Single (#30439)",
    catalogLxWxHIn: { l: 58, w: 79, h: null },
    meshIntentLxWxHIn: { l: 38, w: 79, h: null },
    deltaLIn: 20,
  },
  {
    wooProductId: 27816,
    familySku: "FIN-OCN-DOU-CHS-58X79",
    familyTitle: "Ocean Double Chaise",
    liveModelBasename: "21-OCEAN-single-chaise-lounge-1.obj",
    reason: "Shared w/ Single (#30453)",
    catalogLxWxHIn: { l: 58, w: 79, h: null },
    meshIntentLxWxHIn: { l: 36, w: 79, h: null },
    deltaLIn: 22,
  },
  {
    wooProductId: 30438,
    familySku: "FIN-BRK-TRA-SGL-CHS-36X72",
    familyTitle: "Brooklyn Transitional Single",
    liveModelBasename: "12-BROOKLYN-transitional-double-chaise-1.obj",
    reason: "Shared w/ Double (#27748)",
    catalogLxWxHIn: { l: 36, w: 72, h: null },
    meshIntentLxWxHIn: { l: 48, w: 72, h: null },
    deltaLIn: -12,
  },
  {
    wooProductId: 27813,
    familySku: "FIN-OCN-LOV-SOF-60X38",
    familyTitle: "Ocean Loveseat",
    liveModelBasename: "20-OCEAN-mini-loveseat-48-1.obj",
    reason: "Shared w/ Mini (#30401)",
    catalogLxWxHIn: { l: 60, w: 38, h: null },
    meshIntentLxWxHIn: { l: 48, w: 38, h: null },
    deltaLIn: 12,
  },
  {
    wooProductId: 30467,
    familySku: "FIN-MLN-SOF-62X42",
    familyTitle: "Milan T-Shaped Sofa",
    liveModelBasename: "25-MILAN-double-sided-sofa-60-1.obj",
    reason: "Shared w/ Double-Sided (#27849)",
    catalogLxWxHIn: { l: 62, w: 42, h: 22 },
    meshIntentLxWxHIn: { l: 60, w: 62, h: 16 },
    deltaLIn: 2,
  },
  {
    wooProductId: 27687,
    familySku: "FIN-BRV-COR-CHS-72X34-LS-PARENT",
    familyTitle: "Bravada Corner Chaise",
    liveModelBasename: "7-BROOKLYN-corner-chaise-72.obj",
    reason: "Cross-collection Brooklyn mesh on Bravada",
    catalogLxWxHIn: { l: 72, w: 34, h: null },
    meshIntentLxWxHIn: { l: 72, w: 34, h: null },
    deltaLIn: 0,
  },
] as const;

export const STAND_IN_WOO_PRODUCT_IDS: ReadonlySet<number> = new Set(
  STAND_IN_3D_ENTRIES.map((e) => e.wooProductId),
);

/** Bounding-box mismatch threshold vs Hub catalog L×W×H (inches). */
export const STAND_IN_DIM_DELTA_IN = 1.5;

export const TAYLOR_CHAIR_STUDIO_SUSPECT = {
  wooProductId: 28191,
  familySku: "FIN-TYL-CHR",
  imageBasename: "taylor-chair-img-3.jpg",
} as const;

export function standInByWooId(wooProductId: number): StandIn3dEntry | null {
  return STAND_IN_3D_ENTRIES.find((e) => e.wooProductId === wooProductId) ?? null;
}

export function formatStandInDeltaDetail(entry: StandIn3dEntry): string {
  const catalog = `${entry.catalogLxWxHIn.l}×${entry.catalogLxWxHIn.w}${
    entry.catalogLxWxHIn.h != null ? `×${entry.catalogLxWxHIn.h}` : ""
  } in`;
  const mesh = `${entry.meshIntentLxWxHIn.l}×${entry.meshIntentLxWxHIn.w}${
    entry.meshIntentLxWxHIn.h != null ? `×${entry.meshIntentLxWxHIn.h}` : ""
  } in (intent)`;
  return `Stand-In 3D mesh · catalog ${catalog} vs mesh ${mesh} · ΔL ${entry.deltaLIn >= 0 ? "+" : ""}${entry.deltaLIn} in (> ±${STAND_IN_DIM_DELTA_IN} in) · ${entry.liveModelBasename} · ${entry.reason}`;
}
