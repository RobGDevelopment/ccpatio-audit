/** Client-safe Mia resolution UI helpers (no DB imports). */

export function diffBeforeAfter(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Array<{ field: string; before: string; after: string }> {
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  const rows: Array<{ field: string; before: string; after: string }> = [];
  for (const key of keys) {
    const b = before[key];
    const a = after[key];
    const bStr = b == null ? "—" : typeof b === "object" ? JSON.stringify(b) : String(b);
    const aStr = a == null ? "—" : typeof a === "object" ? JSON.stringify(a) : String(a);
    if (bStr === aStr) continue;
    rows.push({ field: key, before: bStr, after: aStr });
  }
  return rows;
}

export function plainEnglishMiaTitle(input: {
  conflictType: string;
  title: string;
  why: string;
  optionA: Record<string, unknown>;
  optionB: Record<string, unknown>;
  displayNameA?: string | null;
  displayNameB?: string | null;
  dimsA?: string | null;
  dimsB?: string | null;
}): string {
  if (input.conflictType !== "price_mismatch") {
    return input.title.replace(/^Price mismatch:\s*/i, "").trim() || input.title;
  }
  const priceA = Number(input.optionA.aluminum_msrp);
  const priceB = Number(input.optionB.aluminum_msrp);
  const name =
    input.displayNameA ||
    input.displayNameB ||
    String(input.optionA.sku ?? input.optionB.sku ?? "Product");
  const family = name.replace(/\s+\d+[×x]\d+.*$/i, "").trim() || name;
  const pA = Number.isFinite(priceA) ? `$${priceA.toFixed(2)}` : "?";
  const pB = Number.isFinite(priceB) ? `$${priceB.toFixed(2)}` : "?";
  const dims =
    input.dimsA && input.dimsB && input.dimsA !== input.dimsB
      ? ` (${input.dimsA} vs ${input.dimsB})`
      : "";
  return `${family} — Verify Sibling Size Pricing (${pA} vs ${pB})${dims}`;
}

export function keepBothPricesGuarantee(): string {
  return "Never retire or delete a distinct sibling size SKU (18×18 vs 24×24, 48×34 vs 60×34). Both purchasable SKUs stay live.";
}