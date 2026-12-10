/**
 * Wave 3A — pure planner that maps QuickBooks "Weatherproof Cover" Items onto
 * Hub listings and stages them as `ADD-PRO-COV` entries in
 * `ecommerce_listings.assigned_addons` (zero DDL, always `enabled: false`).
 *
 * No DB / network: the ops script supplies QBO Items + listings.
 */
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  normalizeAssignedAddonEntries,
  type AssignedAddonEntry,
} from "@/server/ecommerce/storefront-addons";

export const PROTECTIVE_COVER_OPTIONS = ["Gray", "Tan"] as const;
export const PROTECTIVE_COVER_CHOICE_LABEL = "Cover Color";

export type CoverKind =
  | "SOFA"
  | "LOVESEAT"
  | "MINI LOVESEAT"
  | "CLUB CHAIR"
  | "SWIVEL CHAIR"
  | "OTTOMAN"
  | "CUBE OTTOMAN"
  | "SINGLE CHAISE"
  | "DOUBLE CHAISE"
  | "TRANSITIONAL CHAISE"
  | "DAYBED"
  | "SWING"
  | "L-SECTIONAL"
  | "U-SECTIONAL"
  | "DINING BOOTH"
  | "DINING SET"
  | "FLY LEG STOOL"
  | "FLY LEG GROUPED"
  | "BARSTOOL"
  | "BARSTOOL GROUPED";

const COVER_KINDS: readonly CoverKind[] = [
  "TRANSITIONAL CHAISE",
  "MINI LOVESEAT",
  "SINGLE CHAISE",
  "DOUBLE CHAISE",
  "CLUB CHAIR",
  "SWIVEL CHAIR",
  "CUBE OTTOMAN",
  "L-SECTIONAL",
  "U-SECTIONAL",
  "DINING BOOTH",
  "DINING SET",
  "FLY LEG GROUPED",
  "FLY LEG STOOL",
  "BARSTOOL GROUPED",
  "BARSTOOL",
  "LOVESEAT",
  "OTTOMAN",
  "DAYBED",
  "SWING",
  "SOFA",
];

const COLLECTION_BY_SKU_CODE: Readonly<Record<string, string>> = {
  BRV: "BRAVADA",
  BRK: "BROOKLYN",
  OCN: "OCEAN",
  MLN: "MILAN",
};
const COLLECTION_NAMES = new Set(Object.values(COLLECTION_BY_SKU_CODE));

export type QboCoverItemInput = {
  id: string;
  name: string;
  unitPrice: number | null;
  active: boolean;
};

export type ParsedCover = { collection: string | null; kind: CoverKind };

/** `WEATHERPROOF COVER - BROOKLYN SINGLE CHAISE` → `{ BROOKLYN, SINGLE CHAISE }` (typo-tolerant). */
export function parseWeatherproofCoverName(name: string): ParsedCover | null {
  const upper = String(name ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  const m = upper.match(/^WEATHER\s*P\w*F\s+COVER\s*-?\s*(.+)$/);
  if (!m) return null;
  const rest = m[1]!.trim();
  const firstWord = rest.split(" ")[0] ?? "";
  const collection = COLLECTION_NAMES.has(firstWord) ? firstWord : null;
  const tail = collection ? rest.slice(firstWord.length).trim() : rest;
  const kind = COVER_KINDS.find((k) => tail === k);
  return kind ? { collection, kind } : null;
}

export function isStageableWeatherproofCover(item: QboCoverItemInput): boolean {
  return (
    item.active &&
    item.unitPrice != null &&
    item.unitPrice > 0 &&
    parseWeatherproofCoverName(item.name) != null
  );
}

export type CoverListingInput = {
  id: string;
  globalSku: string;
  title: string;
  hasCoverEntry: boolean;
};

/** Listing → cover kind from Hub SKU grammar + storefront title; null when no cover fits. */
export function classifyListingCoverKind(listing: Pick<CoverListingInput, "globalSku" | "title">): ParsedCover | null {
  const sku = listing.globalSku.trim().toUpperCase();
  const title = listing.title.toUpperCase();
  const code = sku.split("-")[1] ?? "";
  const collection = COLLECTION_BY_SKU_CODE[code] ?? null;
  const kind = ((): CoverKind | null => {
    if (/-TRA-(?:SGL|DOU)-CHS-/.test(sku) || (/TRANSITIONAL/.test(title) && /CHAISE/.test(title))) {
      return "TRANSITIONAL CHAISE";
    }
    if (/-COR-(?:CHS|SOF)-/.test(sku)) return null;
    if (/-SGL-CHS-/.test(sku)) return "SINGLE CHAISE";
    if (/-DOU-CHS-/.test(sku)) return "DOUBLE CHAISE";
    if (/-DYB-/.test(sku)) return /ROUND/.test(title) ? null : "DAYBED";
    if (/-SWG-/.test(sku)) return /ROUND/.test(title) ? null : "SWING";
    if (/-SWV-CHA-/.test(sku)) return "SWIVEL CHAIR";
    if (/-CLB-CHA-/.test(sku)) return "CLUB CHAIR";
    if (/-MIN-LOV-/.test(sku)) return /ARMLESS/.test(sku) || /ARMLESS/.test(title) ? null : "MINI LOVESEAT";
    if (/-LOV-/.test(sku)) return "LOVESEAT";
    if (/-ARM-SOF-/.test(sku)) return null;
    if (/-SOF-/.test(sku)) return /DOUBLE-SIDED|T-SHAPED/.test(title) ? null : "SOFA";
    if (/-OTT-22X22$/.test(sku) || /CUBE OTTOMAN/.test(title)) return "CUBE OTTOMAN";
    if (/-OTT-/.test(sku)) return "OTTOMAN";
    if (/-DIN-BTH-/.test(sku) || /BOOTH/.test(title)) return "DINING BOOTH";
    if (/FLY LEG/.test(title) && /STOOL/.test(title)) return "FLY LEG STOOL";
    if (/-BST-/.test(sku) || /BARSTOOL|BAR STOOL/.test(title)) return "BARSTOOL";
    return null;
  })();
  return kind ? { collection, kind } : null;
}

/** QBO Items carry no Sku today; the Item Id is the stable QuickBooks key. */
export function qboCoverItemKey(item: Pick<QboCoverItemInput, "id">): string {
  return `QBO-ITEM-${item.id}`;
}

export type StagedCover = {
  listingId: string;
  globalSku: string;
  title: string;
  kind: CoverKind;
  qboItemId: string;
  qboItemName: string;
  qboItemSku: string;
  priceOverride: number;
  hadCoverEntry: boolean;
};

export type CoverStagingPlan = {
  /** Listings already carrying Mia's ADD-PRO-COV assignment, matched to a QBO cover. */
  staged: StagedCover[];
  /** Listings carrying an ADD-PRO-COV entry with no matching QBO cover. */
  unmatched: Array<{ listingId: string; globalSku: string; title: string; reason: string }>;
  /** Matched a QBO cover but have no ADD-PRO-COV assignment — reported, never injected. */
  matchedWithoutEntry: StagedCover[];
  /** Priced weatherproof covers that matched no listing. */
  unusedCovers: QboCoverItemInput[];
};

export function planProtectiveCoverStaging(
  listings: readonly CoverListingInput[],
  qboItems: readonly QboCoverItemInput[],
): CoverStagingPlan {
  const covers = qboItems.filter(isStageableWeatherproofCover);
  const used = new Set<string>();
  const staged: StagedCover[] = [];
  const matchedWithoutEntry: StagedCover[] = [];
  const unmatched: CoverStagingPlan["unmatched"] = [];

  for (const listing of listings) {
    const parsed = classifyListingCoverKind(listing);
    const candidates = parsed
      ? covers.filter((c) => {
          const cp = parseWeatherproofCoverName(c.name)!;
          if (cp.kind !== parsed.kind) return false;
          if (cp.collection == null || cp.collection === parsed.collection) return true;
          // Collection-less SKUs (e.g. FIN-MIS-OTT-22X22) only borrow the one cube-ottoman cover.
          return parsed.collection == null && parsed.kind === "CUBE OTTOMAN";
        })
      : [];
    // Prefer the collection-specific cover over a generic one.
    const match =
      candidates.find((c) => parseWeatherproofCoverName(c.name)!.collection === parsed?.collection) ??
      (candidates.length === 1 ? candidates[0] : undefined);
    if (parsed && match) {
      used.add(match.id);
      (listing.hasCoverEntry ? staged : matchedWithoutEntry).push({
        listingId: listing.id,
        globalSku: listing.globalSku,
        title: listing.title,
        kind: parsed.kind,
        qboItemId: match.id,
        qboItemName: match.name,
        qboItemSku: qboCoverItemKey(match),
        priceOverride: Math.round((match.unitPrice ?? 0) * 100) / 100,
        hadCoverEntry: listing.hasCoverEntry,
      });
      continue;
    }
    if (listing.hasCoverEntry) {
      unmatched.push({
        listingId: listing.id,
        globalSku: listing.globalSku,
        title: listing.title,
        reason: parsed
          ? `No priced QBO weatherproof cover for ${parsed.collection ?? "generic"} ${parsed.kind}`
          : "No cover kind for this product type (table / sectional piece / armless / round)",
      });
    }
  }

  return {
    staged,
    unmatched,
    matchedWithoutEntry,
    unusedCovers: covers.filter((c) => !used.has(c.id)),
  };
}

/**
 * Upsert the staged `ADD-PRO-COV` entry (always `enabled: false`) without
 * touching any other add-on assignment on the listing.
 */
export function stageCoverOnAssignedAddons(
  existing: readonly AssignedAddonEntry[] | null | undefined,
  stage: Pick<StagedCover, "priceOverride" | "qboItemSku">,
): AssignedAddonEntry[] {
  const list = normalizeAssignedAddonEntries(existing);
  const entry: AssignedAddonEntry = {
    addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
    enabled: false,
    priceOverride: stage.priceOverride,
    options: [...PROTECTIVE_COVER_OPTIONS],
    requiredChoiceLabel: PROTECTIVE_COVER_CHOICE_LABEL,
    qboItemSku: stage.qboItemSku,
  };
  const idx = list.findIndex((e) => e.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  return list;
}

export function renderCoverStagingMarkdown(input: {
  plan: CoverStagingPlan;
  generatedAt: string;
  qboEnvironment: string;
  coverLikeItemCount: number;
  pricedWeatherproofCount: number;
  otherCoverItems: ReadonlyArray<{ id: string; name: string; unitPrice: number | null }>;
  applied: boolean;
}): string {
  const { plan } = input;
  const money = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`);
  const lines: string[] = [
    "# CC Patio — QBO Protective Cover Pricing (Staged, `enabled: false`)",
    "",
    `- Generated: ${input.generatedAt}`,
    `- QBO environment: ${input.qboEnvironment} (read-only \`GET /query\`; zero QBO writes)`,
    `- Hub write: ${input.applied ? "APPLIED to `ecommerce_listings.assigned_addons`" : "DRY RUN (no Hub writes)"}`,
    `- Cover-like QBO Items: ${input.coverLikeItemCount}; priced weatherproof covers: ${input.pricedWeatherproofCount}`,
    `- Listings staged: ${plan.staged.length}; unmatched listings for Mia: ${plan.unmatched.length}`,
    "",
    "Every staged entry: `addonSku: ADD-PRO-COV`, `enabled: false`, `priceOverride` = QBO UnitPrice, `options: [\"Gray\",\"Tan\"]`, `requiredChoiceLabel: \"Cover Color\"`, `qboItemSku: QBO-ITEM-<Id>`.",
    "Nothing reaches WooCommerce until Mia enables the cover per listing and runs a Hub sync.",
    "",
    "## Staged cover prices",
    "",
    "| Hub SKU | Product | Cover kind | QBO Item | UnitPrice |",
    "|---|---|---|---|---|",
    ...plan.staged.map(
      (s) =>
        `| \`${s.globalSku}\` | ${s.title.replace(/\|/g, "/")} | ${s.kind} | ${s.qboItemName} (#${s.qboItemId}) | ${money(s.priceOverride)} |`,
    ),
    "",
    "## Unmatched listings (need Mia's cover decision)",
    "",
    "| Hub SKU | Product | Why |",
    "|---|---|---|",
    ...plan.unmatched.map(
      (u) => `| \`${u.globalSku}\` | ${u.title.replace(/\|/g, "/")} | ${u.reason} |`,
    ),
    "",
    "## Matched a QBO cover but no `ADD-PRO-COV` assignment (not staged — assign first if wanted)",
    "",
    "| Hub SKU | Product | Cover kind | QBO Item | UnitPrice |",
    "|---|---|---|---|---|",
    ...plan.matchedWithoutEntry.map(
      (s) =>
        `| \`${s.globalSku}\` | ${s.title.replace(/\|/g, "/")} | ${s.kind} | ${s.qboItemName} (#${s.qboItemId}) | ${money(s.priceOverride)} |`,
    ),
    "",
    "## Priced weatherproof covers not mapped to any listing",
    "",
    "| QBO Item | UnitPrice |",
    "|---|---|",
    ...plan.unusedCovers.map((c) => `| ${c.name} (#${c.id}) | ${money(c.unitPrice)} |`),
    "",
    "## Other cover-like QBO Items (not staged on `ADD-PRO-COV`)",
    "",
    "| QBO Item | UnitPrice |",
    "|---|---|",
    ...input.otherCoverItems.map((c) => `| ${c.name} (#${c.id}) | ${money(c.unitPrice)} |`),
    "",
  ];
  return lines.join("\n");
}
