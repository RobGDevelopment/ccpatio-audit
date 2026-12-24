/**
 * Storefront Sentinel Tier-1 fast scanner (PR #42).
 * Read-only vs www.ccpatio.com + Hub Postgres. Zero Woo writes.
 */

import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  sentinel_issues,
  sentinel_scan_runs,
  sku_mappings,
} from "@/server/db/schema";
import { ALL_EO_SENTINEL_CHECK_CODES, type SentinelCheckCode } from "@/server/sentinel/checkCodes";
import { probeArchiveGrid } from "@/server/sentinel/archiveGrid";
import {
  computeDhash64,
  isNearDuplicateDhash,
  isStudioBackdropSuspect,
  sha256Hex,
} from "@/server/sentinel/dhash";
import { msrpFixRoute } from "@/server/sentinel/msrpDiagnostic";
import {
  classifySharedModelOwnership,
  formatStandInDeltaDetail,
  STAND_IN_3D_ENTRIES,
  STAND_IN_WOO_PRODUCT_IDS,
  standInByWooId,
  TAYLOR_CHAIR_STUDIO_SUSPECT,
} from "@/server/sentinel/standIns";
import {
  listActiveSuppressions,
  suppressionKey,
} from "@/server/sentinel/suppressions";
import {
  backfillIncludesStandardPillows,
  detectStandardPillowsIssues,
} from "@/server/sentinel/standardPillows";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelPublicGetHtml,
  sentinelWooGetJson,
  type SentinelWooConn,
} from "@/server/sentinel/wooReadonly";

export type SentinelIssueDraft = {
  wooProductId: number | null;
  familySku: string | null;
  checkCode: SentinelCheckCode;
  severity: "info" | "warn" | "block";
  title: string;
  detail: Record<string, unknown>;
  artifactFingerprint: string;
  fixRoute: Record<string, unknown>;
};

export type Tier1ScanSummary = {
  familyCount: number;
  issueCount: number;
  openAfterSuppressions: number;
  byCheckCode: Record<string, number>;
  standInCount: number;
  ghostWapfPillowCount: number;
  heroCollisions: number;
  secondaryShares: number;
  studioSuspects: number;
  pricingIssues: number;
  archiveOk: boolean;
  wooWrites: 0;
  durationMs: number;
};

type WooImage = {
  id?: number;
  src?: string;
  name?: string;
  alt?: string;
};

type WooProduct = {
  id: number;
  name?: string;
  sku?: string;
  type?: string;
  status?: string;
  purchasable?: boolean;
  price?: string;
  regular_price?: string;
  images?: WooImage[];
  meta_data?: Array<{ key?: string; value?: unknown }>;
  variations?: number[];
};

type WooVariation = {
  id: number;
  sku?: string;
  purchasable?: boolean;
  price?: string;
  regular_price?: string;
  status?: string;
};

function metaValue(product: WooProduct, key: string): string | null {
  const row = (product.meta_data ?? []).find((m) => m.key === key);
  if (row == null) return null;
  if (typeof row.value === "string") return row.value;
  if (typeof row.value === "number" || typeof row.value === "boolean") {
    return String(row.value);
  }
  return row.value == null ? null : JSON.stringify(row.value);
}

function fingerprint(parts: Array<string | number | null | undefined>): string {
  return createHash("sha256")
    .update(parts.map((p) => String(p ?? "")).join("|"))
    .digest("hex")
    .slice(0, 32);
}

function parseMoney(raw: string | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(String(raw).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

async function fetchBuyNowParents(conn: SentinelWooConn): Promise<WooProduct[]> {
  const products: WooProduct[] = [];
  let page = 1;
  for (;;) {
    const { data, status, headers } = await sentinelWooGetJson<WooProduct[]>(
      conn,
      `/products?category=626&status=publish&per_page=100&page=${page}&_fields=id,name,sku,type,status,purchasable,price,regular_price,images,meta_data,variations`,
    );
    if (status >= 400) {
      throw new Error(`Woo products GET failed: ${status}`);
    }
    const batch = Array.isArray(data) ? data : [];
    products.push(...batch);
    const totalPages = Number(headers.get("x-wp-totalpages") || "1");
    if (page >= totalPages || batch.length === 0) break;
    page += 1;
  }
  return products;
}

async function fetchVariations(
  conn: SentinelWooConn,
  parentId: number,
): Promise<WooVariation[]> {
  const { data, status } = await sentinelWooGetJson<WooVariation[]>(
    conn,
    `/products/${parentId}/variations?per_page=100&_fields=id,sku,purchasable,price,regular_price,status`,
  );
  if (status >= 400) return [];
  return Array.isArray(data) ? data : [];
}

async function loadHubMsrpBySku(
  skus: string[],
): Promise<Map<string, number | null>> {
  const map = new Map<string, number | null>();
  if (skus.length === 0) return map;
  const db = getDb();
  const rows = await db
    .select({
      global_sku: ecommerce_listings.global_sku,
      aluminum_msrp: ecommerce_listings.aluminum_msrp,
    })
    .from(ecommerce_listings)
    .where(
      and(
        inArray(ecommerce_listings.global_sku, skus),
        eq(ecommerce_listings.launch_phase, "phase_1"),
        eq(ecommerce_listings.is_active, true),
        isNull(ecommerce_listings.archived_at),
      ),
    );
  for (const row of rows) {
    const raw = row.aluminum_msrp;
    const n =
      raw == null ? null : Number(typeof raw === "string" ? raw : String(raw));
    map.set(row.global_sku, Number.isFinite(n as number) ? (n as number) : null);
  }
  return map;
}

async function loadHubWooIds(): Promise<Map<number, string>> {
  const db = getDb();
  const rows = await db
    .select({
      woo_product_id: sku_mappings.woo_product_id,
      global_sku: sku_mappings.global_sku,
    })
    .from(sku_mappings)
    .where(sql`${sku_mappings.woo_product_id} is not null`);
  const map = new Map<number, string>();
  for (const row of rows) {
    const id = Number(row.woo_product_id);
    if (Number.isFinite(id) && row.global_sku) map.set(id, row.global_sku);
  }
  return map;
}

function imageKey(img: WooImage): string {
  if (img.id != null) return `id:${img.id}`;
  const src = (img.src ?? "").split("?")[0] ?? "";
  return `src:${src}`;
}

function basenameOfUrl(src: string | undefined): string {
  if (!src) return "";
  try {
    const path = new URL(src).pathname;
    return path.split("/").pop()?.toLowerCase() ?? "";
  } catch {
    return src.split("/").pop()?.toLowerCase() ?? "";
  }
}

async function checkArchiveGrid(): Promise<SentinelIssueDraft | null> {
  const result = await probeArchiveGrid({
    getHtml: (path) => sentinelPublicGetHtml(path),
  });
  if (result.ok) return null;
  return {
    wooProductId: null,
    familySku: null,
    checkCode: "archive_grid_health",
    severity: "warn",
    title: `Archive grid health · found ${result.found}/${result.expected}`,
    detail: {
      found: result.found,
      expected: result.expected,
      pagesFetched: result.pagesFetched,
      totalPagesHint: result.totalPagesHint,
      issues: result.issues,
    },
    artifactFingerprint: fingerprint([
      "archive",
      result.found,
      result.issues.join(","),
    ]),
    fixRoute: { surface: "archive", path: "/online-products/" },
  };
}

/** Parse L×W from SKU tokens like `60X48` or Hub title fallback. */
function parseCatalogDimsFromSku(sku: string | null | undefined): {
  l: number | null;
  w: number | null;
} {
  if (!sku) return { l: null, w: null };
  const m = sku.toUpperCase().match(/(\d{2,3})\s*[X×]\s*(\d{2,3})/);
  if (!m) return { l: null, w: null };
  return { l: Number(m[1]), w: Number(m[2]) };
}

export async function runTier1Scan(input: {
  scope: "family" | "all";
  wooProductId?: number | null;
  triggeredBy?: string | null;
  downloadImages?: boolean;
}): Promise<{
  runId: string;
  summary: Tier1ScanSummary;
  issues: SentinelIssueDraft[];
  openIssues: SentinelIssueDraft[];
}> {
  const started = Date.now();
  const db = getDb();
  const [run] = await db
    .insert(sentinel_scan_runs)
    .values({
      scope:
        input.scope === "family"
          ? { familyWooProductId: input.wooProductId ?? null }
          : { allPhase1: true },
      tier: 1,
      triggered_by: input.triggeredBy ?? "manual",
      status: "running",
      summary_json: {},
    })
    .returning({ id: sentinel_scan_runs.id });

  if (!run) throw new Error("Failed to create sentinel_scan_runs row.");

  const drafts: SentinelIssueDraft[] = [];
  let archiveOk = true;

  try {
    const conn = await loadSentinelWooCredentialsFromHub();
    let products = await fetchBuyNowParents(conn);
    if (input.scope === "family" && input.wooProductId) {
      products = products.filter((p) => p.id === input.wooProductId);
      if (products.length === 0) {
        const one = await sentinelWooGetJson<WooProduct>(
          conn,
          `/products/${input.wooProductId}?_fields=id,name,sku,type,status,purchasable,price,regular_price,images,meta_data,variations`,
        );
        if (one.status < 400 && one.data?.id) products = [one.data];
      }
    }

    const hubWoo = await loadHubWooIds();
    const allSkus = new Set<string>();
    for (const p of products) {
      if (p.sku) allSkus.add(p.sku);
      const mapped = hubWoo.get(p.id);
      if (mapped) allSkus.add(mapped);
    }
    const hubMsrp = await loadHubMsrpBySku([...allSkus]);

    // Cross-product image maps
    const heroOwners = new Map<string, Array<{ id: number; sku: string | null; name: string }>>();
    const secondaryOwners = new Map<
      string,
      Array<{ id: number; sku: string | null; name: string }>
    >();
    const modelUrlOwners = new Map<string, number[]>();

    for (const product of products) {
      const familySku = product.sku || hubWoo.get(product.id) || null;
      const images = product.images ?? [];
      const hero = images[0];
      if (hero) {
        const key = imageKey(hero);
        const list = heroOwners.get(key) ?? [];
        list.push({ id: product.id, sku: familySku, name: product.name ?? "" });
        heroOwners.set(key, list);
      }
      for (const img of images.slice(1)) {
        const key = imageKey(img);
        const list = secondaryOwners.get(key) ?? [];
        list.push({ id: product.id, sku: familySku, name: product.name ?? "" });
        secondaryOwners.set(key, list);
      }

      const modelUrl = metaValue(product, "_w3d_model_url");
      if (modelUrl) {
        const list = modelUrlOwners.get(modelUrl) ?? [];
        list.push(product.id);
        modelUrlOwners.set(modelUrl, list);
      }

      // Purchasability + MSRP
      if (product.type === "variable" && (product.variations?.length ?? 0) > 0) {
        const variations = await fetchVariations(conn, product.id);
        for (const v of variations) {
          const price = parseMoney(v.price ?? v.regular_price);
          if (v.purchasable === false || price === 0 || price == null) {
            drafts.push({
              wooProductId: product.id,
              familySku,
              checkCode: "variation_purchasability",
              severity: "block",
              title: `$0 / unpurchasable variation #${v.id}`,
              detail: {
                variationId: v.id,
                sku: v.sku,
                price,
                purchasable: v.purchasable,
              },
              artifactFingerprint: fingerprint([
                product.id,
                "variation_purchasability",
                v.id,
                price,
              ]),
              fixRoute: { surface: "pricing", wooProductId: product.id },
            });
          }
          if (v.sku && hubMsrp.has(v.sku)) {
            const hub = hubMsrp.get(v.sku);
            if (hub != null && price != null && Math.abs(hub - price) > 0.01) {
              const deltaUsd = Math.round((hub - price) * 100) / 100;
              drafts.push({
                wooProductId: product.id,
                familySku: v.sku,
                checkCode: "aluminum_msrp_parity",
                severity: "block",
                title: `MSRP mismatch ${v.sku} · Hub $${hub.toFixed(2)} vs Woo $${price.toFixed(2)} (Δ ${deltaUsd >= 0 ? "+" : ""}$${deltaUsd.toFixed(2)})`,
                detail: {
                  hub,
                  woo: price,
                  deltaUsd,
                  variationId: v.id,
                  sku: v.sku,
                },
                artifactFingerprint: fingerprint([
                  product.id,
                  "aluminum_msrp_parity",
                  v.sku,
                  hub,
                  price,
                ]),
                fixRoute: msrpFixRoute(v.sku, v.id, product.id),
              });
            }
          }
        }
      } else {
        const price = parseMoney(product.price ?? product.regular_price);
        if (product.purchasable === false || price === 0 || price == null) {
          drafts.push({
            wooProductId: product.id,
            familySku,
            checkCode: "variation_purchasability",
            severity: "block",
            title: `$0 / unpurchasable product #${product.id}`,
            detail: { price, purchasable: product.purchasable },
            artifactFingerprint: fingerprint([
              product.id,
              "variation_purchasability",
              price,
            ]),
            fixRoute: { surface: "pricing", wooProductId: product.id },
          });
        }
        if (familySku && hubMsrp.has(familySku)) {
          const hub = hubMsrp.get(familySku);
          if (hub != null && price != null && Math.abs(hub - price) > 0.01) {
            drafts.push({
              wooProductId: product.id,
              familySku,
              checkCode: "aluminum_msrp_parity",
              severity: "block",
              title: `MSRP mismatch ${familySku}`,
              detail: { hub, woo: price },
              artifactFingerprint: fingerprint([
                product.id,
                "aluminum_msrp_parity",
                familySku,
                hub,
                price,
              ]),
              fixRoute: { surface: "pricing", sku: familySku },
            });
          }
        }
      }

      // Intra-product duplicate photos (attachment id collision)
      const seen = new Map<string, number>();
      for (const img of images) {
        const key = imageKey(img);
        const prev = seen.get(key);
        if (prev != null) {
          drafts.push({
            wooProductId: product.id,
            familySku,
            checkCode: "intra_product_duplicate_photo",
            severity: "warn",
            title: `Duplicate photo within product (#${img.id ?? "src"})`,
            detail: { imageKey: key, firstIndex: prev },
            artifactFingerprint: fingerprint([
              product.id,
              "intra_product_duplicate_photo",
              key,
            ]),
            fixRoute: { surface: "photos", wooProductId: product.id },
          });
        } else {
          seen.set(key, images.indexOf(img));
        }
      }

      // Optional dHash near-dup within product (download)
      if (input.downloadImages !== false && images.length >= 2) {
        const hashes: Array<{ idx: number; dhash: string }> = [];
        for (let i = 0; i < Math.min(images.length, 8); i += 1) {
          const src = images[i]?.src;
          if (!src) continue;
          try {
            const res = await fetch(src, {
              method: "GET",
              signal: AbortSignal.timeout(12_000),
            });
            if (!res.ok) continue;
            const buf = Buffer.from(await res.arrayBuffer());
            const dhash = await computeDhash64(buf);
            for (const prev of hashes) {
              if (isNearDuplicateDhash(prev.dhash, dhash)) {
                drafts.push({
                  wooProductId: product.id,
                  familySku,
                  checkCode: "intra_product_duplicate_photo",
                  severity: "warn",
                  title: `Near-duplicate photos (dHash) idx ${prev.idx} & ${i}`,
                  detail: {
                    dhashA: prev.dhash,
                    dhashB: dhash,
                    sha: sha256Hex(buf).slice(0, 12),
                  },
                  artifactFingerprint: fingerprint([
                    product.id,
                    "intra_dhash",
                    prev.dhash,
                    dhash,
                  ]),
                  fixRoute: { surface: "photos", wooProductId: product.id },
                });
              }
            }
            hashes.push({ idx: i, dhash });

            // Taylor chair studio suspect
            if (
              product.id === TAYLOR_CHAIR_STUDIO_SUSPECT.wooProductId &&
              basenameOfUrl(src).includes(
                TAYLOR_CHAIR_STUDIO_SUSPECT.imageBasename.replace(/\.jpg$/i, ""),
              )
            ) {
              const suspect = await isStudioBackdropSuspect(buf);
              if (suspect.suspect) {
                drafts.push({
                  wooProductId: product.id,
                  familySku,
                  checkCode: "studio_or_cad_backdrop_suspect",
                  severity: "warn",
                  title: `#28191 studio backdrop suspect (${TAYLOR_CHAIR_STUDIO_SUSPECT.imageBasename})`,
                  detail: {
                    meanCornerLuma: suspect.meanCornerLuma,
                    image: basenameOfUrl(src),
                  },
                  artifactFingerprint: fingerprint([
                    product.id,
                    "studio_or_cad_backdrop_suspect",
                    basenameOfUrl(src),
                    Math.round(suspect.meanCornerLuma),
                  ]),
                  fixRoute: { surface: "photos", wooProductId: product.id },
                });
              }
            }
          } catch {
            /* soft — image download optional */
          }
        }
      } else if (product.id === TAYLOR_CHAIR_STUDIO_SUSPECT.wooProductId) {
        // Filename-based seed when downloads disabled
        const hit = images.some((img) =>
          basenameOfUrl(img.src).includes("taylor-chair-img-3"),
        );
        if (hit) {
          drafts.push({
            wooProductId: product.id,
            familySku,
            checkCode: "studio_or_cad_backdrop_suspect",
            severity: "warn",
            title: `#28191 studio backdrop suspect (${TAYLOR_CHAIR_STUDIO_SUSPECT.imageBasename})`,
            detail: { seeded: true },
            artifactFingerprint: fingerprint([
              product.id,
              "studio_or_cad_backdrop_suspect",
              "taylor-chair-img-3.jpg",
            ]),
            fixRoute: { surface: "photos", wooProductId: product.id },
          });
        }
      }

      // Stand-in 3D (exact 7 roster — Accept-locked)
      const standIn = standInByWooId(product.id);
      if (standIn || STAND_IN_WOO_PRODUCT_IDS.has(product.id)) {
        const entry = standIn ?? STAND_IN_3D_ENTRIES.find((e) => e.wooProductId === product.id)!;
        drafts.push({
          wooProductId: product.id,
          familySku: entry.familySku,
          checkCode: "stand_in_3d_geometry",
          severity: "block",
          title: `Stand-In 3D mesh · ${entry.familyTitle}`,
          detail: {
            measured: entry.catalogLxWxHIn,
            expected: entry.meshIntentLxWxHIn,
            deltaLIn: entry.deltaLIn,
            model: entry.liveModelBasename,
            reason: entry.reason,
            message: formatStandInDeltaDetail(entry),
          },
          artifactFingerprint: fingerprint([
            product.id,
            "stand_in_3d_geometry",
            entry.liveModelBasename,
            entry.deltaLIn,
          ]),
          fixRoute: { surface: "studio3d", wooProductId: product.id },
        });
      }

      // PR #47 — Standard Pillows confirmation (calm, 0 Woo writes).
      // Retires duplicate_wapf_pillow_group as a hard block.
      const wapfGroup =
        metaValue(product, "_wapf_fieldgroup") ??
        metaValue(product, "wapf_fieldgroup") ??
        metaValue(product, "_wapf_fieldgroups");
      const includesStd = backfillIncludesStandardPillows(wapfGroup);
      for (const pillowIssue of detectStandardPillowsIssues({
        includesStandardPillows: includesStd,
        confirmationStatus: "needs_confirmation",
        wapfFieldgroup: wapfGroup,
      })) {
        drafts.push({
          wooProductId: product.id,
          familySku,
          checkCode: pillowIssue.checkCode,
          severity: pillowIssue.severity,
          title: `${pillowIssue.title} · ${product.name ?? familySku ?? product.id}`,
          detail: pillowIssue.detail,
          artifactFingerprint: fingerprint([
            product.id,
            pillowIssue.checkCode,
            "standard_pillows",
          ]),
          fixRoute: {
            surface: "swatches",
            wooProductId: product.id,
            action: "confirm_standard_pillows",
          },
        });
      }

      // w3d + swatch health
      const w3dEnabled = (metaValue(product, "_w3d_enabled") ?? "").toLowerCase();
      if (w3dEnabled !== "yes" || !modelUrl) {
        drafts.push({
          wooProductId: product.id,
          familySku,
          checkCode: "w3d_and_swatch_health",
          severity: "warn",
          title: `_w3d health · enabled=${w3dEnabled || "missing"}`,
          detail: { w3dEnabled, modelUrl },
          artifactFingerprint: fingerprint([
            product.id,
            "w3d_and_swatch_health",
            w3dEnabled,
            modelUrl,
          ]),
          fixRoute: { surface: "studio3d", wooProductId: product.id },
        });
      } else {
        try {
          const head = await fetch(modelUrl, {
            method: "HEAD",
            signal: AbortSignal.timeout(10_000),
            redirect: "follow",
          });
          if (head.status !== 200) {
            drafts.push({
              wooProductId: product.id,
              familySku,
              checkCode: "w3d_and_swatch_health",
              severity: "warn",
              title: `_w3d_model_url HEAD ${head.status}`,
              detail: { modelUrl, status: head.status },
              artifactFingerprint: fingerprint([
                product.id,
                "w3d_head",
                modelUrl,
                head.status,
              ]),
              fixRoute: { surface: "studio3d", wooProductId: product.id },
            });
          }
        } catch (err) {
          drafts.push({
            wooProductId: product.id,
            familySku,
            checkCode: "w3d_and_swatch_health",
            severity: "warn",
            title: `_w3d_model_url HEAD failed`,
            detail: {
              modelUrl,
              error: err instanceof Error ? err.message : String(err),
            },
            artifactFingerprint: fingerprint([product.id, "w3d_head_fail", modelUrl]),
            fixRoute: { surface: "studio3d", wooProductId: product.id },
          });
        }
      }
    }

    // Shared hero across distinct families
    for (const [key, owners] of heroOwners) {
      const distinct = [...new Map(owners.map((o) => [o.id, o])).values()];
      if (distinct.length < 2) continue;
      for (const owner of distinct) {
        drafts.push({
          wooProductId: owner.id,
          familySku: owner.sku,
          checkCode: "shared_hero_photo",
          severity: "warn",
          title: `Shared hero photo with ${distinct.length - 1} other famil${distinct.length - 1 === 1 ? "y" : "ies"}`,
          detail: {
            imageKey: key,
            peers: distinct.filter((d) => d.id !== owner.id),
          },
          artifactFingerprint: fingerprint([
            owner.id,
            "shared_hero_photo",
            key,
            distinct
              .map((d) => d.id)
              .sort()
              .join(","),
          ]),
          fixRoute: { surface: "photos", wooProductId: owner.id },
        });
      }
    }

    // Shared secondary collection shots
    for (const [key, owners] of secondaryOwners) {
      const distinct = [...new Map(owners.map((o) => [o.id, o])).values()];
      if (distinct.length < 2) continue;
      for (const owner of distinct) {
        drafts.push({
          wooProductId: owner.id,
          familySku: owner.sku,
          checkCode: "shared_secondary_collection_photo",
          severity: "info",
          title: `Shared secondary collection photo (${distinct.length} products)`,
          detail: {
            imageKey: key,
            peers: distinct.filter((d) => d.id !== owner.id),
          },
          artifactFingerprint: fingerprint([
            owner.id,
            "shared_secondary_collection_photo",
            key,
            distinct
              .map((d) => d.id)
              .sort()
              .join(","),
          ]),
          fixRoute: { surface: "photos", wooProductId: owner.id },
        });
      }
    }

    // Shared model URL — owner vs borrower precision (PR #43: 13 → 7)
    // Legitimate 1:1 mesh owners whose catalog dims match within ±1.5 in PASS;
    // only mismatched borrowers / cross-collection meshes stay flagged.
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const [url, ids] of modelUrlOwners) {
      const unique = [...new Set(ids)];
      if (unique.length < 2) continue;
      const peers = unique.map((id) => {
        const p = productById.get(id);
        const sku = p?.sku || hubWoo.get(id) || null;
        const dims = parseCatalogDimsFromSku(sku);
        return {
          wooProductId: id,
          familySku: sku,
          familyTitle: p?.name ?? sku ?? String(id),
          catalogLIn: dims.l,
          catalogWIn: dims.w,
          catalogHIn: null as number | null,
        };
      });
      const verdicts = classifySharedModelOwnership({ modelUrl: url, peers });
      for (const verdict of verdicts) {
        if (verdict.role === "owner_pass") continue;
        if (STAND_IN_WOO_PRODUCT_IDS.has(verdict.wooProductId)) continue; // roster already flagged
        const peer = peers.find((p) => p.wooProductId === verdict.wooProductId);
        drafts.push({
          wooProductId: verdict.wooProductId,
          familySku: peer?.familySku ?? hubWoo.get(verdict.wooProductId) ?? null,
          checkCode: "stand_in_3d_geometry",
          severity: "block",
          title: `Stand-In 3D mesh · ${peer?.familyTitle ?? verdict.wooProductId}`,
          detail: {
            modelUrl: url,
            role: verdict.role,
            reason: verdict.reason,
            deltaLIn: verdict.deltaLIn,
            peers: unique.filter((x) => x !== verdict.wooProductId),
          },
          artifactFingerprint: fingerprint([
            verdict.wooProductId,
            "shared_w3d_borrower",
            url,
            verdict.role,
          ]),
          fixRoute: { surface: "studio3d", wooProductId: verdict.wooProductId },
        });
      }
    }

    if (input.scope === "all") {
      const archiveIssue = await checkArchiveGrid();
      if (archiveIssue) {
        archiveOk = false;
        drafts.push(archiveIssue);
      }
    }

    const suppressions = await listActiveSuppressions();
    const suppressed = new Set(
      suppressions.map((s) =>
        suppressionKey(s.woo_product_id, s.check_code, s.artifact_fingerprint),
      ),
    );
    const openIssues = drafts.filter((d) => {
      if (d.wooProductId == null) return true;
      return !suppressed.has(
        suppressionKey(d.wooProductId, d.checkCode, d.artifactFingerprint),
      );
    });

    // Persist issues for this run (replace open rows for scanned products). The Phase 6
    // "Google & AI search" codes belong to the daily SEO probe, which this scan never evaluates,
    // so they are left alone here.
    const scannedIds = products.map((p) => p.id);
    if (scannedIds.length > 0) {
      await db
        .update(sentinel_issues)
        .set({ status: "resolved", updated_at: new Date() })
        .where(
          and(
            eq(sentinel_issues.status, "open"),
            inArray(sentinel_issues.woo_product_id, scannedIds),
            notInArray(sentinel_issues.check_code, [...ALL_EO_SENTINEL_CHECK_CODES]),
          ),
        );
    }

    for (const issue of openIssues) {
      await db.insert(sentinel_issues).values({
        woo_product_id: issue.wooProductId,
        family_sku: issue.familySku,
        check_code: issue.checkCode,
        severity: issue.severity,
        title: issue.title,
        detail: issue.detail,
        artifact_fingerprint: issue.artifactFingerprint,
        fix_route_json: issue.fixRoute,
        detected_in_run_id: run.id,
        status: "open",
      });
    }

    const byCheckCode: Record<string, number> = {};
    for (const issue of openIssues) {
      byCheckCode[issue.checkCode] = (byCheckCode[issue.checkCode] ?? 0) + 1;
    }

    const summary: Tier1ScanSummary = {
      familyCount: products.length,
      issueCount: drafts.length,
      openAfterSuppressions: openIssues.length,
      byCheckCode,
      standInCount: byCheckCode.stand_in_3d_geometry ?? 0,
      ghostWapfPillowCount: byCheckCode.duplicate_wapf_pillow_group ?? 0,
      heroCollisions: byCheckCode.shared_hero_photo ?? 0,
      secondaryShares: byCheckCode.shared_secondary_collection_photo ?? 0,
      studioSuspects: byCheckCode.studio_or_cad_backdrop_suspect ?? 0,
      pricingIssues:
        (byCheckCode.variation_purchasability ?? 0) +
        (byCheckCode.aluminum_msrp_parity ?? 0) +
        (byCheckCode.w3d_and_swatch_health ?? 0),
      archiveOk,
      wooWrites: 0,
      durationMs: Date.now() - started,
    };

    await db
      .update(sentinel_scan_runs)
      .set({
        status: "ok",
        completed_at: new Date(),
        summary_json: summary,
      })
      .where(eq(sentinel_scan_runs.id, run.id));

    return { runId: run.id, summary, issues: drafts, openIssues };
  } catch (err) {
    await db
      .update(sentinel_scan_runs)
      .set({
        status: "failed",
        completed_at: new Date(),
        summary_json: {
          error: err instanceof Error ? err.message : String(err),
          wooWrites: 0,
          durationMs: Date.now() - started,
        },
      })
      .where(eq(sentinel_scan_runs.id, run.id));
    throw err;
  }
}

export async function listOpenSentinelIssues(opts?: {
  checkCodes?: SentinelCheckCode[] | null;
  wooProductId?: number | null;
}) {
  const db = getDb();
  const clauses = [eq(sentinel_issues.status, "open")];
  if (opts?.wooProductId != null) {
    clauses.push(eq(sentinel_issues.woo_product_id, opts.wooProductId));
  }
  if (opts?.checkCodes && opts.checkCodes.length > 0) {
    clauses.push(inArray(sentinel_issues.check_code, opts.checkCodes));
  }
  return db
    .select()
    .from(sentinel_issues)
    .where(and(...clauses))
    .orderBy(sentinel_issues.created_at);
}
