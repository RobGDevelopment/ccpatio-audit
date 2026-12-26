/**
 * Phase 8 — selection-driven Cascading Catalog Explorer (pure, client-safe).
 *
 * Step 1: collection / partner-brand cards → Step 2: furniture types present in that collection →
 * Step 3: readiness lens (All · Live on Website · Ready to Certify · Needs Attention).
 *
 * The portal maps each listing to an {@link ExplorerRow} once (photo, net sizes, copy & price,
 * Mia certified, website launch group) and every count / filter below is derived from those rows,
 * so the numbers on the cards always match the list underneath.
 */

export type FurnitureTypeKey = "all" | "sofas" | "chairs" | "tables" | "ottomans" | "swings" | "misc";

export const FURNITURE_TYPE_LABELS: Readonly<Record<FurnitureTypeKey, string>> = {
  all: "All Types",
  sofas: "Sofas & Sectionals",
  chairs: "Chairs & Loungers",
  tables: "Tables",
  ottomans: "Ottomans & Benches",
  swings: "Swings & Daybeds",
  misc: "Umbrellas, Heaters & More",
};

export const FURNITURE_TYPE_ORDER: readonly FurnitureTypeKey[] = [
  "sofas",
  "chairs",
  "tables",
  "ottomans",
  "swings",
  "misc",
];

/**
 * Name-based furniture type match (same words the catalog filter has always used). A name can
 * match more than one type ("sofa table" is a sofa and a table), exactly like the filter.
 */
export function matchesFurnitureType(productName: string, type: FurnitureTypeKey): boolean {
  const n = String(productName ?? "").toLowerCase();
  switch (type) {
    case "sofas":
      return n.includes("sofa") || n.includes("sectional");
    case "chairs":
      return n.includes("chair") || n.includes("lounger") || n.includes("chaise");
    case "tables":
      return n.includes("table") || n.includes("dining");
    case "ottomans":
      return n.includes("ottoman") || n.includes("bench");
    case "swings":
      return n.includes("swing") || n.includes("daybed");
    case "misc":
      return (
        n.includes("umbrella") ||
        n.includes("heater") ||
        n.includes("lamp") ||
        n.includes("pool") ||
        n.includes("pillow") ||
        n.includes("cover")
      );
    default:
      return true;
  }
}

export type ReadinessLensKey = "all" | "live" | "ready_to_certify" | "needs_attention";

export const READINESS_LENS_LABELS: Readonly<Record<ReadinessLensKey, string>> = {
  all: "All",
  live: "Live on Website",
  ready_to_certify: "Ready to Certify",
  needs_attention: "Needs Attention",
};

export const READINESS_LENS_ORDER: readonly ReadinessLensKey[] = ["all", "live", "ready_to_certify", "needs_attention"];

/** Lenses that are warnings: hidden when nothing is in them. */
const WARNING_LENSES: ReadonlySet<ReadinessLensKey> = new Set(["ready_to_certify", "needs_attention"]);

export type ExplorerRow = {
  id: string;
  globalSku: string;
  productName: string;
  collectionLabel: string;
  /** Public partner brand (e.g. Tenjam) when the product is made by a partner, else null. */
  partnerBrand: string | null;
  isLive: boolean;
  miaCertified: boolean;
  hasPhoto: boolean;
  hasNetSizes: boolean;
  hasCopyAndPrice: boolean;
};

export type ReadinessDots = {
  photo: boolean;
  netSizes: boolean;
  copyAndPrice: boolean;
  miaCertified: boolean;
};

export function readinessDotsFor(row: Pick<ExplorerRow, "hasPhoto" | "hasNetSizes" | "hasCopyAndPrice" | "miaCertified">): ReadinessDots {
  return {
    photo: row.hasPhoto,
    netSizes: row.hasNetSizes,
    copyAndPrice: row.hasCopyAndPrice,
    miaCertified: row.miaCertified,
  };
}

/** 0–4: how many of Photo · Net Sizes · Copy & Price · Mia Certified are done. */
export function readinessScore(dots: ReadinessDots): number {
  return [dots.photo, dots.netSizes, dots.copyAndPrice, dots.miaCertified].filter(Boolean).length;
}

/** Photo + net sizes + copy & price all present (what Mia needs before she certifies). */
export function isContentComplete(row: Pick<ExplorerRow, "hasPhoto" | "hasNetSizes" | "hasCopyAndPrice">): boolean {
  return row.hasPhoto && row.hasNetSizes && row.hasCopyAndPrice;
}

export function matchesReadinessLens(row: ExplorerRow, lens: ReadinessLensKey): boolean {
  switch (lens) {
    case "live":
      return row.isLive;
    case "ready_to_certify":
      return !row.miaCertified && isContentComplete(row);
    case "needs_attention":
      return !isContentComplete(row);
    default:
      return true;
  }
}

/** Live on the website, Mia certified and complete: what the Shopping / AI search feeds can use. */
export function isReadyForSearchAndAi(row: ExplorerRow): boolean {
  return row.isLive && row.miaCertified && isContentComplete(row);
}

export type CatalogReadinessMeter = {
  total: number;
  live: number;
  miaCertified: number;
  readyForSearchAndAi: number;
};

export function catalogReadinessMeter(rows: readonly ExplorerRow[]): CatalogReadinessMeter {
  let live = 0;
  let mia = 0;
  let ready = 0;
  for (const r of rows) {
    if (r.isLive) live += 1;
    if (r.miaCertified) mia += 1;
    if (isReadyForSearchAndAi(r)) ready += 1;
  }
  return { total: rows.length, live, miaCertified: mia, readyForSearchAndAi: ready };
}

/** "96 Live · 120 Mia Certified · 80 Ready for Search & AI". */
export function formatReadinessMeter(m: CatalogReadinessMeter): string {
  return `${m.live} Live · ${m.miaCertified} Mia Certified · ${m.readyForSearchAndAi} Ready for Search & AI`;
}

/* ───────────────────────── Step 1 · collections & partner brands ───────────────────────── */

export const ALL_COLLECTIONS_KEY = "__all__";

export type CollectionCard = {
  key: string;
  label: string;
  kind: "all" | "collection" | "partner_brand";
  count: number;
  /** Share of items with all four readiness dots done, 0–100. */
  completionPct: number;
};

function collectionKeyOf(row: ExplorerRow): string {
  return (row.collectionLabel || "").trim() || "Uncategorized";
}

function completionPct(rows: readonly ExplorerRow[]): number {
  if (rows.length === 0) return 0;
  const done = rows.filter((r) => readinessScore(readinessDotsFor(r)) === 4).length;
  return Math.round((done / rows.length) * 100);
}

/**
 * Cards for every collection present in the rows, biggest first ("Uncategorized" last), with a
 * partner-brand marker when most items in the collection come from a partner brand.
 */
export function deriveCollectionCards(rows: readonly ExplorerRow[]): CollectionCard[] {
  const groups = new Map<string, ExplorerRow[]>();
  for (const r of rows) {
    const k = collectionKeyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const cards: CollectionCard[] = [...groups.entries()].map(([key, list]) => {
    const partner = list.filter((r) => r.partnerBrand).length;
    return {
      key,
      label: key,
      kind: partner * 2 > list.length ? "partner_brand" : "collection",
      count: list.length,
      completionPct: completionPct(list),
    };
  });
  cards.sort((a, b) => {
    if (a.key === "Uncategorized" && b.key !== "Uncategorized") return 1;
    if (b.key === "Uncategorized" && a.key !== "Uncategorized") return -1;
    return b.count - a.count || a.label.localeCompare(b.label);
  });
  return [
    { key: ALL_COLLECTIONS_KEY, label: "All Collections", kind: "all", count: rows.length, completionPct: completionPct(rows) },
    ...cards,
  ];
}

export function inCollection(row: ExplorerRow, collectionKey: string): boolean {
  return !collectionKey || collectionKey === ALL_COLLECTIONS_KEY || collectionKeyOf(row) === collectionKey;
}

/* ───────────────────────── Step 2 · furniture types in the collection ───────────────────────── */

export type CategoryCard = { key: FurnitureTypeKey; label: string; count: number };

/** "All Types" plus only the types that exist in the selected collection, with live counts. */
export function deriveCategoryCards(rows: readonly ExplorerRow[], collectionKey: string): CategoryCard[] {
  const scoped = rows.filter((r) => inCollection(r, collectionKey));
  const cards: CategoryCard[] = [{ key: "all", label: FURNITURE_TYPE_LABELS.all, count: scoped.length }];
  for (const key of FURNITURE_TYPE_ORDER) {
    const count = scoped.filter((r) => matchesFurnitureType(r.productName, key)).length;
    if (count > 0) cards.push({ key, label: FURNITURE_TYPE_LABELS[key], count });
  }
  return cards;
}

/* ───────────────────────── Step 3 · readiness lens ───────────────────────── */

export type LensSegment = { key: ReadinessLensKey; label: string; count: number };

/** Segments for the scoped rows; warning lenses with 0 items are left out. */
export function deriveLensSegments(rows: readonly ExplorerRow[]): LensSegment[] {
  return READINESS_LENS_ORDER.map((key) => ({
    key,
    label: READINESS_LENS_LABELS[key],
    count: rows.filter((r) => matchesReadinessLens(r, key)).length,
  })).filter((s) => !(WARNING_LENSES.has(s.key) && s.count === 0));
}

export type ExplorerSelection = {
  collectionKey: string;
  furnitureType: FurnitureTypeKey;
  lens: ReadinessLensKey;
};

export const DEFAULT_EXPLORER_SELECTION: ExplorerSelection = {
  collectionKey: ALL_COLLECTIONS_KEY,
  furnitureType: "all",
  lens: "all",
};

export function matchesExplorerSelection(row: ExplorerRow, sel: ExplorerSelection): boolean {
  return (
    inCollection(row, sel.collectionKey) &&
    matchesFurnitureType(row.productName, sel.furnitureType) &&
    matchesReadinessLens(row, sel.lens)
  );
}

/** Rows scoped by collection + type (the base the lens segments count over). */
export function scopeForLens(rows: readonly ExplorerRow[], sel: Pick<ExplorerSelection, "collectionKey" | "furnitureType">): ExplorerRow[] {
  return rows.filter((r) => inCollection(r, sel.collectionKey) && matchesFurnitureType(r.productName, sel.furnitureType));
}

/** Picking a new collection resets a type that does not exist there (and the lens stays). */
export function selectCollection(rows: readonly ExplorerRow[], sel: ExplorerSelection, collectionKey: string): ExplorerSelection {
  const types = deriveCategoryCards(rows, collectionKey).map((c) => c.key);
  return { ...sel, collectionKey, furnitureType: types.includes(sel.furnitureType) ? sel.furnitureType : "all" };
}

/** Falls back to "All" when the chosen warning lens has emptied out. */
export function effectiveLens(rows: readonly ExplorerRow[], sel: ExplorerSelection): ReadinessLensKey {
  const segs = deriveLensSegments(scopeForLens(rows, sel));
  return segs.some((s) => s.key === sel.lens) ? sel.lens : "all";
}

/* ───────────────────────── Studio View cards ───────────────────────── */

export type StudioCardMeta = {
  heroUrl: string | null;
  netDims: string | null;
  startingMsrp: string | null;
  dots: ReadinessDots;
  /** Resolved Build & Ship pill, e.g. "6–8 weeks in-house". */
  shipPill: string | null;
};

/** Family-level dots: a dot is done only when every size in the family has it. */
export function familyReadinessDots(children: readonly ReadinessDots[]): ReadinessDots {
  const all = (pick: (d: ReadinessDots) => boolean) => children.length > 0 && children.every(pick);
  return {
    photo: children.some((d) => d.photo),
    netSizes: all((d) => d.netSizes),
    copyAndPrice: all((d) => d.copyAndPrice),
    miaCertified: all((d) => d.miaCertified),
  };
}

/** Studio View readiness label: "Certified & Complete" only at 4/4, else "N of 4 checks complete". */
export function studioReadinessLabel(dots: ReadinessDots): string {
  const done = [dots.photo, dots.netSizes, dots.copyAndPrice, dots.miaCertified].filter(Boolean).length;
  return done === 4 ? "Certified & Complete" : `${done} of 4 checks complete`;
}

/** Lowest numeric price among the sizes, formatted "$1,200"; null when none is set. */
export function startingMsrpLabel(prices: readonly (number | null | undefined)[]): string | null {
  const nums = prices.filter((p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0);
  if (nums.length === 0) return null;
  return `$${Math.min(...nums).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

type CheckLike = { woo_product_id: number | null; family_sku: string | null };

/** Storefront Sentinel issues + open notes for one family (same matching as the Sentinel card). */
export function familyChecksWaiting(input: {
  issues: readonly CheckLike[];
  comments: readonly CheckLike[];
  childSkus: readonly string[];
  wooProductId: number | null;
}): number {
  const skus = new Set(input.childSkus.map((s) => s.toUpperCase()));
  const hit = (x: CheckLike) =>
    (input.wooProductId != null && x.woo_product_id === input.wooProductId) ||
    Boolean(x.family_sku && skus.has(x.family_sku.toUpperCase()));
  return input.issues.filter(hit).length + input.comments.filter(hit).length;
}
