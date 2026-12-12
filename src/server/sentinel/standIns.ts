/**
 * Stand-In 3D `.obj` roster + owner-vs-borrower precision (PR #42 / PR #43).
 * Shared `_w3d_model_url` donors that match catalog dims (±1.5 in) and
 * collection/slug tokens PASS; only mismatched borrowers stay Accept-locked.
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

export function basenameFromModelUrl(modelUrl: string | null | undefined): string {
  if (!modelUrl) return "";
  try {
    const path = new URL(modelUrl).pathname;
    return (path.split("/").pop() ?? "").toLowerCase();
  } catch {
    return (modelUrl.split("?")[0]?.split("/").pop() ?? "").toLowerCase();
  }
}

const COLLECTION_TOKENS = [
  "bravada",
  "brooklyn",
  "ocean",
  "milan",
  "tenjam",
  "taylor",
  "freelo",
  "ripple",
  "layd",
  "shayz",
] as const;

export function extractCollectionToken(text: string): string | null {
  const lower = text.toLowerCase();
  for (const token of COLLECTION_TOKENS) {
    if (lower.includes(token)) return token;
  }
  return null;
}

/** Parse primary length intent from `.obj` basename tokens (e.g. `48`, `58x79`, `single`). */
export function parseMeshIntentFromBasename(basename: string): {
  lengthIn: number | null;
  archetype: "single" | "double" | "mini" | "corner" | "tshaped" | "other";
  collection: string | null;
} {
  const lower = basename.toLowerCase();
  // Strip leading catalog serial (`21-OCEAN-…`) so it is never treated as inches.
  const stripped = lower.replace(/^\d{1,3}-/, "");
  const collection = extractCollectionToken(stripped);
  let archetype: "single" | "double" | "mini" | "corner" | "tshaped" | "other" = "other";
  if (/t[-_]?shaped|t[-_]?shape/.test(stripped)) archetype = "tshaped";
  else if (/corner/.test(stripped)) archetype = "corner";
  else if (/mini/.test(stripped)) archetype = "mini";
  else if (/double/.test(stripped)) archetype = "double";
  else if (/single/.test(stripped)) archetype = "single";

  // Prefer explicit NxM tokens; else size token after collection/piece words (not serial).
  const dimPair = stripped.match(/(\d{2,3})\s*[x×]\s*(\d{2,3})/);
  if (dimPair) {
    return { lengthIn: Number(dimPair[1]), archetype, collection };
  }
  // e.g. mini-loveseat-48-1.obj / sofa-60-1.obj — take the last 2–3 digit run before .obj
  const sizeHits = [...stripped.matchAll(/(?:^|[-_])(\d{2,3})(?=[-_]|\.obj|$)/g)].map(
    (m) => Number(m[1]),
  );
  // Ignore tiny noise (revision `-1`) — furniture lengths are typically ≥ 18 in.
  const plausible = sizeHits.filter((n) => n >= 18);
  if (plausible.length > 0) {
    return { lengthIn: plausible[plausible.length - 1]!, archetype, collection };
  }
  return { lengthIn: null, archetype, collection };
}

export type SharedModelPeer = {
  wooProductId: number;
  familySku: string | null;
  familyTitle: string;
  catalogLIn: number | null;
  catalogWIn: number | null;
  catalogHIn: number | null;
};

export type SharedModelOwnershipVerdict = {
  wooProductId: number;
  role: "owner_pass" | "borrower_stand_in" | "cross_collection_stand_in";
  reason: string;
  deltaLIn: number | null;
};

/**
 * When multiple Phase-1 families share one `_w3d_model_url`, decide owner vs borrower.
 * Owners whose catalog L matches mesh/filename intent within ±1.5 in AND whose
 * collection token aligns with the basename PASS. Cross-collection mismatches
 * (e.g. Bravada → brooklyn-….obj) always stand-in.
 */
export function classifySharedModelOwnership(input: {
  modelUrl: string;
  peers: SharedModelPeer[];
}): SharedModelOwnershipVerdict[] {
  const basename = basenameFromModelUrl(input.modelUrl);
  const intent = parseMeshIntentFromBasename(basename);
  const out: SharedModelOwnershipVerdict[] = [];

  for (const peer of input.peers) {
    // Hard-coded Day-1 roster always wins.
    if (STAND_IN_WOO_PRODUCT_IDS.has(peer.wooProductId)) {
      const entry = standInByWooId(peer.wooProductId)!;
      out.push({
        wooProductId: peer.wooProductId,
        role:
          entry.liveModelBasename.toLowerCase().includes("brooklyn") &&
          /bravada/i.test(entry.familyTitle)
            ? "cross_collection_stand_in"
            : "borrower_stand_in",
        reason: entry.reason,
        deltaLIn: entry.deltaLIn,
      });
      continue;
    }

    const familyCollection = extractCollectionToken(
      `${peer.familyTitle} ${peer.familySku ?? ""}`,
    );
    if (
      intent.collection &&
      familyCollection &&
      intent.collection !== familyCollection
    ) {
      out.push({
        wooProductId: peer.wooProductId,
        role: "cross_collection_stand_in",
        reason: `Cross-collection mesh · family ${familyCollection} → model ${intent.collection} (${basename})`,
        deltaLIn: null,
      });
      continue;
    }

    const catalogL = peer.catalogLIn;
    if (catalogL != null && intent.lengthIn != null) {
      const delta = catalogL - intent.lengthIn;
      if (Math.abs(delta) > STAND_IN_DIM_DELTA_IN) {
        out.push({
          wooProductId: peer.wooProductId,
          role: "borrower_stand_in",
          reason: `Catalog L ${catalogL}" vs mesh intent ${intent.lengthIn}" (Δ ${delta >= 0 ? "+" : ""}${delta}") > ±${STAND_IN_DIM_DELTA_IN}"`,
          deltaLIn: delta,
        });
        continue;
      }
    }

    // Archetype mismatch: double family on single mesh (even if L token missing)
    const title = peer.familyTitle.toLowerCase();
    if (intent.archetype === "single" && /\bdouble\b/.test(title)) {
      out.push({
        wooProductId: peer.wooProductId,
        role: "borrower_stand_in",
        reason: `Double family borrowing single-chaise mesh (${basename})`,
        deltaLIn: catalogL != null && intent.lengthIn != null ? catalogL - intent.lengthIn : null,
      });
      continue;
    }
    if (intent.archetype === "double" && /\bsingle\b/.test(title)) {
      out.push({
        wooProductId: peer.wooProductId,
        role: "borrower_stand_in",
        reason: `Single family borrowing double mesh (${basename})`,
        deltaLIn: catalogL != null && intent.lengthIn != null ? catalogL - intent.lengthIn : null,
      });
      continue;
    }
    if (intent.archetype === "mini" && /\bloveseat\b/.test(title) && !/mini/.test(title)) {
      out.push({
        wooProductId: peer.wooProductId,
        role: "borrower_stand_in",
        reason: `Full loveseat borrowing mini-loveseat mesh (${basename})`,
        deltaLIn: catalogL != null && intent.lengthIn != null ? catalogL - intent.lengthIn : null,
      });
      continue;
    }

    out.push({
      wooProductId: peer.wooProductId,
      role: "owner_pass",
      reason: `1:1 mesh owner · catalog aligns with ${basename} within ±${STAND_IN_DIM_DELTA_IN}"`,
      deltaLIn:
        catalogL != null && intent.lengthIn != null ? catalogL - intent.lengthIn : 0,
    });
  }

  return out;
}

/** True when this product should raise stand_in_3d_geometry. */
export function isStandInBorrower(wooProductId: number): boolean {
  return STAND_IN_WOO_PRODUCT_IDS.has(wooProductId);
}
