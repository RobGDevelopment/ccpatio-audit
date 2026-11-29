/**
 * GET /api/ecommerce/katana-candidates?q=...&targetSku=...&targetName=...&kind=product|finish|addon
 * Authenticated searchable Katana item picker endpoint.
 */
import { NextResponse } from "next/server";
import { isNotNull } from "drizzle-orm";
import {
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getPimSession } from "@/lib/pim-audit";
import { getDb } from "@/server/db/client";
import { katana_showroom_snapshot, sku_mappings } from "@/server/db/schema";
import {
  rankKatanaCandidates,
  type KatanaCandidate,
  type KatanaCandidateKind,
} from "@/server/ecommerce/katana-match-ranking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorizePortalApi(request: Request): Promise<boolean> {
  if (await getPimSession()) return true;
  const secret = getGhlEmbedSecret();
  const token = extractEmbedTokenFromHeaders((n) => request.headers.get(n));
  return Boolean(await verifyEmbedSessionToken(token, secret));
}

export async function GET(request: Request) {
  if (!(await authorizePortalApi(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const targetSku = url.searchParams.get("targetSku")?.trim() ?? "";
  const targetName = url.searchParams.get("targetName")?.trim() ?? "";
  const kindRaw = url.searchParams.get("kind")?.trim() ?? "product";
  const kind: KatanaCandidateKind =
    kindRaw === "finish" || kindRaw === "addon" ? kindRaw : "product";
  const limitParam = Number(url.searchParams.get("limit") ?? (q ? "40" : "10"));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 40) : q ? 40 : 10;

  try {
    const db = getDb();
    const [snapRows, mappingRows] = await Promise.all([
      db
        .select({
          variantId: katana_showroom_snapshot.variant_id,
          katanaSku: katana_showroom_snapshot.sku,
          katanaName: katana_showroom_snapshot.name,
          category: katana_showroom_snapshot.category,
          inStock: katana_showroom_snapshot.in_stock,
          available: katana_showroom_snapshot.available,
          itemType: katana_showroom_snapshot.item_type,
        })
        .from(katana_showroom_snapshot),
      db
        .select({
          variantId: sku_mappings.katana_variant_id,
          katanaSku: sku_mappings.global_sku,
          matchedSku: sku_mappings.katana_matched_sku,
          matchedName: sku_mappings.katana_matched_name,
          originalName: sku_mappings.original_name,
          category: sku_mappings.category,
          itemType: sku_mappings.item_type,
        })
        .from(sku_mappings)
        .where(isNotNull(sku_mappings.katana_variant_id)),
    ]);

    const pool: KatanaCandidate[] = snapRows.map((r) => ({
      variantId: r.variantId,
      katanaSku: r.katanaSku,
      katanaName: r.katanaName,
      category: r.category ?? null,
      inStock: Number(r.inStock ?? 0) || 0,
      available: Number(r.available ?? 0) || 0,
      itemType: r.itemType,
    }));

    const seenVariants = new Set(pool.map((p) => p.variantId));
    for (const m of mappingRows) {
      if (m.variantId == null || seenVariants.has(m.variantId)) continue;
      seenVariants.add(m.variantId);
      pool.push({
        variantId: m.variantId,
        katanaSku: (m.matchedSku || m.katanaSku).trim(),
        katanaName: (m.matchedName || m.originalName || m.katanaSku).trim(),
        category: m.category ?? null,
        inStock: 0,
        available: 0,
        itemType: m.itemType === "raw_material" ? "material" : "product",
      });
    }

    const candidates = rankKatanaCandidates(pool, {
      q,
      targetSku,
      targetName,
      kind,
      limit,
    });

    return NextResponse.json({ ok: true, candidates });
  } catch (error: unknown) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Failed to load Katana candidates",
      },
      { status: 500 },
    );
  }
}
