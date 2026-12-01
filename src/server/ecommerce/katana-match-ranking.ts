/**
 * Pure ranking & deduplication for searchable Katana Matched Item dropdown.
 * No DB or network I/O.
 */

export type KatanaCandidateKind = "product" | "finish" | "addon";

export type KatanaCandidate = {
  variantId: number;
  katanaSku: string;
  katanaName: string;
  category: string | null;
  inStock: number;
  available: number;
  itemType: string;
  score?: number;
};

const STOP_WORDS = new Set([
  "fin",
  "fab",
  "pwd",
  "dkt",
  "dec",
  "stn",
  "add",
  "3p",
  "rm",
  "sa",
  "the",
  "and",
  "with",
  "for",
  "all",
  "locations",
]);

export function tokenizeMatchText(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .toLowerCase()
    .replace(/["'″]/g, " ")
    .replace(/[^a-z0-9.]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

/** Extract dimension / numeric tokens like `36x56`, `23x23`, `1.2`, `84`, `17`. */
export function extractDimensionTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const norm = raw.toLowerCase().replace(/\s*[×x]\s*/g, "x");
  const out = new Set<string>();
  for (const m of norm.matchAll(/\b\d+(?:\.\d+)?x\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?\b/g)) {
    out.add(m[0]);
  }
  for (const m of norm.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    out.add(m[0]);
  }
  return [...out];
}

export function deduplicateKatanaCandidates(
  rows: ReadonlyArray<{
    variantId: number;
    katanaSku: string;
    katanaName: string;
    category: string | null;
    inStock: number;
    available: number;
    itemType: string;
  }>,
): KatanaCandidate[] {
  const byVariant = new Map<number, KatanaCandidate>();
  for (const r of rows) {
    if (!Number.isFinite(r.variantId) || r.variantId <= 0) continue;
    const prev = byVariant.get(r.variantId);
    if (!prev) {
      byVariant.set(r.variantId, {
        variantId: r.variantId,
        katanaSku: r.katanaSku.trim(),
        katanaName: r.katanaName.trim(),
        category: r.category?.trim() || null,
        inStock: Number.isFinite(r.inStock) ? r.inStock : 0,
        available: Number.isFinite(r.available) ? r.available : 0,
        itemType: r.itemType || "product",
      });
    } else {
      prev.inStock += Number.isFinite(r.inStock) ? r.inStock : 0;
      prev.available += Number.isFinite(r.available) ? r.available : 0;
      if (!prev.category && r.category) prev.category = r.category.trim();
      if (!prev.katanaName && r.katanaName) prev.katanaName = r.katanaName.trim();
    }
  }
  return [...byVariant.values()];
}

function isFinishLikeCandidate(c: KatanaCandidate): boolean {
  const upperSku = c.katanaSku.toUpperCase();
  const itemType = c.itemType.toLowerCase();
  return (
    itemType === "material" ||
    itemType === "raw_material" ||
    /^(FAB|ULT|PWD|DKT|STN-DKT|DEC)-/.test(upperSku)
  );
}

export function rankKatanaCandidates(
  rawCandidates: ReadonlyArray<KatanaCandidate>,
  opts: {
    q?: string | null;
    targetSku?: string | null;
    targetName?: string | null;
    /** Prior / suggested remint SKUs included in target scoring. */
    aliasSkus?: ReadonlyArray<string> | null;
    kind?: KatanaCandidateKind;
    limit?: number;
  } = {},
): KatanaCandidate[] {
  const deduped = deduplicateKatanaCandidates(rawCandidates);
  const q = (opts.q ?? "").trim();
  const qLower = q.toLowerCase();
  const qTokens = tokenizeMatchText(q);
  const targetSku = (opts.targetSku ?? "").trim();
  const targetUpper = targetSku.toUpperCase();
  const aliasUppers = new Set(
    (opts.aliasSkus ?? [])
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s && s !== targetUpper),
  );
  const targetTokens = new Set([
    ...tokenizeMatchText(targetSku),
    ...tokenizeMatchText(opts.targetName),
    ...[...aliasUppers].flatMap((a) => tokenizeMatchText(a)),
  ]);
  const targetDims = new Set([
    ...extractDimensionTokens(targetSku),
    ...extractDimensionTokens(opts.targetName),
    ...[...aliasUppers].flatMap((a) => extractDimensionTokens(a)),
  ]);
  const kind = opts.kind ?? "product";
  const limit = opts.limit ?? (q ? 40 : 10);

  const scored: Array<{ item: KatanaCandidate; score: number }> = [];

  for (const c of deduped) {
    const skuLower = c.katanaSku.toLowerCase();
    const nameLower = c.katanaName.toLowerCase();
    const catLower = (c.category ?? "").toLowerCase();
    const hay = `${skuLower} ${nameLower} ${catLower}`;

    if (q) {
      const directHit =
        skuLower.includes(qLower) ||
        nameLower.includes(qLower) ||
        catLower.includes(qLower) ||
        String(c.variantId) === q;
      const allTokensHit = qTokens.length > 0 && qTokens.every((t) => hay.includes(t));
      if (!directHit && !allTokensHit) continue;

      let score = 0;
      if (skuLower === qLower) score += 200;
      else if (skuLower.startsWith(qLower)) score += 120;
      else if (skuLower.includes(qLower)) score += 80;
      if (nameLower === qLower) score += 110;
      else if (nameLower.startsWith(qLower)) score += 60;
      else if (nameLower.includes(qLower)) score += 45;
      if (catLower.includes(qLower)) score += 20;
      for (const t of qTokens) {
        if (skuLower.includes(t)) score += 18;
        if (nameLower.includes(t)) score += 12;
      }
      if (kind === "finish" && isFinishLikeCandidate(c)) score += 15;
      if (kind === "product" && !isFinishLikeCandidate(c)) score += 15;
      scored.push({ item: { ...c, score }, score });
      continue;
    }

    // Empty query: smart suggested top-10 ranking for targetSku / targetName.
    let score = 0;
    const cUpper = c.katanaSku.toUpperCase();
    if (targetUpper && cUpper === targetUpper) score += 250;
    else if (aliasUppers.has(cUpper)) score += 220;
    else if (targetUpper && (cUpper.includes(targetUpper) || targetUpper.includes(cUpper))) {
      score += 90;
    } else {
      for (const alias of aliasUppers) {
        if (cUpper.includes(alias) || alias.includes(cUpper)) {
          score += 85;
          break;
        }
      }
    }

    const cTokens = tokenizeMatchText(`${c.katanaSku} ${c.katanaName}`);
    for (const t of cTokens) {
      if (targetTokens.has(t)) score += 30;
      else {
        for (const tt of targetTokens) {
          if (tt.length >= 3 && (t.startsWith(tt) || tt.startsWith(t))) {
            score += 18;
            break;
          }
        }
      }
    }

    const cDims = extractDimensionTokens(`${c.katanaSku} ${c.katanaName}`);
    for (const d of cDims) {
      if (targetDims.has(d)) score += 35;
    }

    if (kind === "finish") {
      score += isFinishLikeCandidate(c) ? 25 : -10;
    } else if (kind === "product") {
      score += !isFinishLikeCandidate(c) ? 20 : -15;
    } else if (kind === "addon") {
      if (/pillow|cover|umbrella|base|cushion|foam/i.test(`${c.katanaName} ${c.category ?? ""}`)) {
        score += 30;
      }
    }

    if (c.inStock > 0) score += 2;
    scored.push({ item: { ...c, score }, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.item.katanaSku.localeCompare(b.item.katanaSku);
  });

  return scored.slice(0, limit).map((s) => s.item);
}
