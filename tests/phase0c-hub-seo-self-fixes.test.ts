/**
 * Phase 0c — Hub-created SEO, media and catalog drift self-fixes.
 * docs/audits/CCPATIO_ALL_EO_FORENSIC_REPORT.md §1.6, §2, §3.2.
 *
 * No network: global fetch is stubbed, Supabase Storage and the DB are in-memory fakes, and every
 * host is `.invalid`. Real `sharp` is used for the derivative test.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: new Map<string, { woo_site_host: string; source_sha256: string; wp_attachment_id: number; woo_web_path: string }>(),
  objects: new Map<string, Uint8Array>(),
  uploads: [] as string[],
}));

vi.mock("@/server/db/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => [...h.rows.values()].map((r) => ({ sha: r.source_sha256, id: r.wp_attachment_id })),
      }),
    }),
    insert: () => ({
      values: (v: { woo_site_host: string; source_sha256: string; wp_attachment_id: number; woo_web_path: string }) => ({
        onConflictDoUpdate: async () => {
          h.rows.set(`${v.woo_site_host}|${v.source_sha256}`, v);
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        h.rows.clear();
      },
    }),
  }),
}));
vi.mock("@/server/woocommerce/woo-credentials-store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hydrateWooConnectionFromDb: vi.fn(async () => undefined),
  getCachedWooCredentialsOverride: () => null,
}));
/** In-memory Supabase Storage behind the real `supabasePhotoStorage()` adapter. */
vi.mock("@/lib/supabase-storage", () => ({
  getSupabaseAdmin: () => ({
    storage: {
      from: (bucket: string) => ({
        download: async (p: string) => {
          const bytes = h.objects.get(`${bucket}/${p}`);
          return bytes ? { data: new Blob([Buffer.from(bytes)]), error: null } : { data: null, error: { message: "Object not found" } };
        },
        upload: async (p: string, bytes: Uint8Array) => {
          h.uploads.push(`${bucket}/${p}`);
          h.objects.set(`${bucket}/${p}`, new Uint8Array(bytes));
          return { error: null };
        },
        list: async (dir: string, opts?: { search?: string }) => ({
          data: [...h.objects.keys()]
            .filter((k) => k.startsWith(`${bucket}/${dir}/`))
            .map((k) => ({ name: k.slice(`${bucket}/${dir}/`.length), id: "obj", created_at: null }))
            .filter((o) => !opts?.search || o.name === opts.search),
          error: null,
        }),
        remove: async () => ({ error: null }),
      }),
    },
  }),
}));

import {
  bodyOpensWithProductName,
  buildWholeSentenceMetaDescription,
  classifySeoCopyProfile,
  buildWooImageAltText,
  buildWooImageTitle,
  generateCleanSeoMetadata,
  isGenuineHumanMediaText,
  isLegacyTruncatedSeoDescription,
  shouldRegenerateSeoDescription,
  splitWholeSentences,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  WOO_HUB_COMPARISON_FIELD_SPECS,
  readWooSeoMeta,
} from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import {
  computeWooHubRowDiffs,
  parseWooProductRowForDiff,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import {
  clearWooWebSourceCache,
  commitStagedPhoto,
  identifyWooWebSource,
  processPhotoBytes,
  resetWooMediaMapAvailability,
  resolveWooWebSource,
  sanitizeWooWebSlug,
  stagingKeyFor,
  wooWebPathFor,
  PHOTO_INTAKE_BUCKET,
  type PhotoStorage,
} from "@/server/assets/photo-pipeline";
import {
  applyWooImageSeo,
  applyWooMediaReuse,
  pushParentToWoo,
  snapshotWooImages,
  writeWooProductWithMedia,
} from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const SB = "https://sb.phase0c.invalid";
const WOO_HOST = "woo.phase0c.invalid";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const publicUrl = (p: string) => `${SB}/storage/v1/object/public/product-images/${p}`;
const legacyUrl = (sha: string) => publicUrl(`woo-web/${sha}.webp`);

const ENV_KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_URL",
  "CATALOG_PUBLISH_MODE",
  "WOO_CATALOG_PUBLISH_MODE",
  "QA_EGRESS_BLOCK",
  "WOOCOMMERCE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
  "CATALOG_DERIVATIVE_PIPELINE",
] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.NEXT_PUBLIC_SUPABASE_URL = SB;
  process.env.WOOCOMMERCE_URL = `https://${WOO_HOST}`;
  process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_phase0c_test";
  process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_phase0c_test";
  delete process.env.CATALOG_DERIVATIVE_PIPELINE;
  h.rows.clear();
  h.objects.clear();
  h.uploads.length = 0;
  resetWooMediaMapAvailability();
  clearWooWebSourceCache();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setLive() {
  process.env.CATALOG_PUBLISH_MODE = "live";
  process.env.WOO_CATALOG_PUBLISH_MODE = "live";
  delete process.env.QA_EGRESS_BLOCK;
}
function setPractice() {
  process.env.CATALOG_PUBLISH_MODE = "log";
  process.env.WOO_CATALOG_PUBLISH_MODE = "log";
}

type Sent = { method: string; url: string; body: Record<string, unknown> | null };
function stubWoo(route: (n: number, s: Sent) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const s: Sent = {
        method: String(init?.method ?? "GET").toUpperCase(),
        url,
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      sent.push(s);
      return route(sent.length, s);
    }),
  );
  return sent;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Img = { id?: number; src?: string; alt?: string; name?: string };
const BAD_ALT = /(?:\.{3}|…)|\bFIN-|-(?:img|image|scaled)(?:-\d+)?\b|\.(?:jpe?g|png|webp)\b/i;

/* ─────────────────────────────────────────────────────────── A. descriptions */

describe("A. whole-sentence meta descriptions (no \"...\" truncation)", () => {
  const SWING_BODY =
    "The Bravada Round Swing is a bold, minimalist statement piece engineered for ultimate relaxation and sophisticated outdoor style. True to the Bravada collection, it pairs a marine-grade powder-coated aluminum frame with plush Sunbrella cushions, and every swing is welded and finished by hand at our Phoenix factory for decades of use.";
  const PADS = [
    "Custom finishes and nationwide delivery from Phoenix, AZ.",
    "Made to order.",
    "Visit a CC Patio showroom or shop online.",
    "Shop online at CC Patio.",
  ];

  function assertCleanMeta(text: string) {
    expect(text.length).toBeGreaterThanOrEqual(120);
    expect(text.length).toBeLessThanOrEqual(155);
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text).not.toMatch(/(?:\.{3}|…)/);
    expect(text).toMatch(/[.!?]$/);
  }

  it("long body copy → 120–155 chars of complete sentences, never a cut-off", () => {
    const seo = generateCleanSeoMetadata({
      cleanTitle: "Bravada Round Swing",
      globalSku: "FIN-BRV-SWG-72X12",
      marketingDescription: SWING_BODY,
    });
    assertCleanMeta(seo.seoDescription);
    // Every sentence is a whole sentence from the body, the product lead, or a brand pad.
    for (const sentence of splitWholeSentences(seo.seoDescription)) {
      const ok = SWING_BODY.includes(sentence) || PADS.includes(sentence) || /^Shop the .+ CC Patio\.$/.test(sentence);
      expect(ok, sentence).toBe(true);
    }
  });

  it("realistic catalog names all land in range (with and without body copy)", () => {
    const titles = [
      "Bravada Coffee Table",
      "Ocean Swivel Chair",
      "Brooklyn Transitional Double Chaise",
      "Cabana 10' X 10' X 9' With Sunbrella Top & Curtains",
      "Bravada Armless Mini Loveseat",
      "Ocean Triangle Side Table",
      "Brooklyn Corner Sofa",
      "Lido Umbrella",
    ];
    for (const cleanTitle of titles) {
      for (const marketingDescription of [null, SWING_BODY.replace(/Bravada Round Swing/g, cleanTitle)]) {
        const seo = generateCleanSeoMetadata({ cleanTitle, marketingDescription });
        assertCleanMeta(seo.seoDescription);
      }
    }
  });

  it("never fragments a sentence at a comma", () => {
    const body =
      "Bold, luxurious, and highly functional, the Brooklyn Ottoman features a substantial frame and an oversized, extra-thick cushion designed for plush, everyday lounging in every season of the year.";
    const out = buildWholeSentenceMetaDescription({
      baseTitle: "Brooklyn Ottoman",
      body,
      fallback: "Shop the Brooklyn Ottoman handcrafted in Phoenix by CC Patio. Marine-grade powder-coated aluminum frame with custom Sunbrella cushions built to last.",
    });
    expect(out).not.toMatch(/designed for plush\./);
    assertCleanMeta(out);
  });

  it("aluminum-only: hardscape fallback says aluminum, never steel and never cushions", () => {
    const seo = generateCleanSeoMetadata({ cleanTitle: "Bravada Coffee Table", globalSku: "FIN-BRV-COF-TAB-42X56" });
    assertCleanMeta(seo.seoDescription);
    expect(seo.seoDescription).toMatch(/aluminum/i);
    expect(seo.seoDescription).not.toMatch(/steel|sunbrella|cushion/i);
  });

  it("legacy \"...\" copy is regenerated; human copy without it is preserved verbatim", () => {
    const legacy = "Handcrafted in Phoenix, Arizona by CC Patio, the Round Swing from the Bravada Collection is engineered with a marine-grade powder-coated aluminum frame...";
    expect(isLegacyTruncatedSeoDescription(legacy)).toBe(true);
    expect(isLegacyTruncatedSeoDescription("Cut off here…")).toBe(true);
    expect(shouldRegenerateSeoDescription("")).toBe(true);
    const regenerated = generateCleanSeoMetadata({
      cleanTitle: "Bravada Round Swing",
      marketingDescription: SWING_BODY,
      existingSeoDescription: legacy,
    }).seoDescription;
    expect(regenerated).not.toBe(legacy);
    assertCleanMeta(regenerated);

    const human = "Our best-selling swing. Hand-welded in Phoenix!";
    expect(shouldRegenerateSeoDescription(human)).toBe(false);
    expect(
      generateCleanSeoMetadata({ cleanTitle: "Bravada Round Swing", existingSeoDescription: human }).seoDescription,
    ).toBe(human);
  });

  it("duplicate body copy (Ocean Loveseat / Ocean Mini Loveseat) still yields distinct summaries", () => {
    const shared = "Striking architectural lines meet luxurious, ergonomically minded comfort in a frame welded by hand for lasting outdoor performance and style.";
    const a = generateCleanSeoMetadata({ cleanTitle: "Ocean Loveseat", marketingDescription: shared }).seoDescription;
    const b = generateCleanSeoMetadata({ cleanTitle: "Ocean Mini Loveseat", marketingDescription: shared }).seoDescription;
    expect(a).not.toBe(b);
    assertCleanMeta(a);
    assertCleanMeta(b);
  });

  it("never splits after an abbreviation or inside an open parenthesis (FIN-TJM-UMB / FIN-MLN-UMB)", () => {
    const lido =
      "The Scolaro Lido 2x2m (approx. 6.5 x 6.5 ft.) square umbrella offers generous shade with a sleek aluminum center pole. No. 1 for poolside shade, it tilts and rotates with ease.";
    const parts = splitWholeSentences(lido);
    expect(parts).toEqual([
      "The Scolaro Lido 2x2m (approx. 6.5 x 6.5 ft.) square umbrella offers generous shade with a sleek aluminum center pole.",
      "No. 1 for poolside shade, it tilts and rotates with ease.",
    ]);
    expect(splitWholeSentences("Ships from Ste. 100 in the U.S. Within days. Approx. 40 lbs. Total.")).toEqual([
      "Ships from Ste. 100 in the U.S. Within days.",
      "Approx. 40 lbs. Total.",
    ]);
    for (const [cleanTitle, globalSku, body] of [
      ["Tenjam Lido Umbrella", "FIN-TJM-UMB", lido],
      [
        "Milan Marina 2x2 Umbrella No Base",
        "FIN-MLN-UMB",
        "The Scolaro Marina center pole umbrella 2x2m (approx. 6.5 x 6.5 ft.) pairs a slim aluminum mast with a fade-resistant canopy. It opens smoothly with a crank lift.",
      ],
    ] as const) {
      const out = generateCleanSeoMetadata({ cleanTitle, globalSku, marketingDescription: body }).seoDescription;
      assertCleanMeta(out);
      expect(out).not.toMatch(/\(approx\.(?:\s+[A-Z][a-z]|\s*$)/);
      expect((out.match(/\(/g) ?? []).length).toBe((out.match(/\)/g) ?? []).length);
    }
  });

  it("shade / table / heater / pillow items never claim Sunbrella cushions; curated brands never claim Phoenix-made", () => {
    const phoenixBody =
      "Handcrafted in Phoenix by our welders, this piece pairs a powder-coated frame with plush Sunbrella cushions for lasting comfort. It is designed for year-round outdoor living in every climate.";
    const cases = [
      { cleanTitle: "Flexy Zen Shade System (No Base)", globalSku: "FIN-FLE-ZEN-NO-BAS", curated: true },
      { cleanTitle: "Flexy Twin (No Base)", globalSku: "FIN-ESY-MIS", curated: true },
      { cleanTitle: "Tenjam Lido Umbrella", globalSku: "FIN-TJM-UMB", curated: true },
      { cleanTitle: "Tenjam Ripple Table", globalSku: "FIN-TJM-TAB", curated: true },
      { cleanTitle: "Tenjam Moon Chair With Cup Holders", globalSku: "3P-TJM-CHA-MOON", curated: true },
      { cleanTitle: "Kingston Kindle Living Heater (Allison)", globalSku: "FIN-KIN-MIS-HEATER", curated: true },
      { cleanTitle: "Scolaro Marina Umbrella", globalSku: "FIN-MLN-UMB", curated: true },
      { cleanTitle: "Cabana w/ Sunbrella Top & Curtains", globalSku: "FIN-CAB-MIS-10X10", curated: false },
      { cleanTitle: "Cantilever Umbrella With Base", globalSku: "FIN-CAN-UMB", curated: false },
      { cleanTitle: "Daisy Propane Fire Pit Table", globalSku: "FIN-DAI-FIR-TAB-42X42", curated: false },
      { cleanTitle: "Bravada Square Pillow", globalSku: "FIN-BRV-MIS-17", curated: false },
    ];
    for (const c of cases) {
      for (const marketingDescription of [null, phoenixBody]) {
        const out = generateCleanSeoMetadata({ cleanTitle: c.cleanTitle, globalSku: c.globalSku, marketingDescription }).seoDescription;
        assertCleanMeta(out);
        expect(out, `${c.globalSku}: ${out}`).not.toMatch(/\b(?:sunbrella|custom|plush)\s+cushions?\b/i);
        if (c.curated) {
          expect(out, `${c.globalSku}: ${out}`).not.toMatch(/handcrafted in phoenix|hand-?crafted|made to order|from Phoenix, AZ/i);
        }
      }
    }
    // Brand from the body text alone (no brand token in the name or SKU) still counts as curated.
    expect(
      classifySeoCopyProfile({ globalSku: "FIN-MLN-UMB", name: "Milan Marina Umbrella", body: "The Scolaro Marina is …" }),
    ).toEqual({ isCuratedThirdParty: true, isShade: true, isNoCushion: true, isAmbianceAccessory: false });
    // An in-house seating piece still gets its accurate cushion copy.
    expect(generateCleanSeoMetadata({ cleanTitle: "Bravada Swivel Chair", globalSku: "FIN-BRV-SWV-CHA-34X34" }).seoDescription).toMatch(
      /handcrafted in Phoenix.*Sunbrella cushions/,
    );
  });

  it("no title stutter: a body that opens with the product name is not prefixed with \"Shop the <Name>\"", () => {
    const cases = [
      [
        "Ocean Round Side Table",
        "FIN-OCN-SID-TAB-36X36",
        "The Ocean Round Side Table seamlessly blends minimalist geometry with versatile outdoor functionality. Its welded aluminum drum base pairs with any lounge set.",
      ],
      [
        "Ocean T Table",
        "FIN-OCN-SID-TAB-T",
        "The T Table pairs a slim, architectural silhouette with practical everyday surface area for drinks and books. It tucks neatly beside any lounge chair.",
      ],
      [
        "Fly Waterfall Table",
        "FIN-WFT-BAR-TAB-28X120",
        "The Waterfall Table seamlessly blends grand, architectural presence with a fluid, continuous silhouette. Dekton tops resist heat, stains and UV fade.",
      ],
      [
        "Tenjam Moon Chair With Cup Holders",
        "3P-TJM-CHA-MOON",
        "The Tenjam Moon Chair is a retro-futuristic lounge chair known for its fluid, sculptural design. Built-in cup holders keep drinks close at hand.",
      ],
    ] as const;
    for (const [cleanTitle, globalSku, body] of cases) {
      expect(bodyOpensWithProductName(body, cleanTitle), cleanTitle).toBe(true);
      const out = generateCleanSeoMetadata({ cleanTitle, globalSku, marketingDescription: body }).seoDescription;
      assertCleanMeta(out);
      expect(out, out).not.toMatch(/^Shop the [^.]+ (?:by|at) CC Patio\. (?:The |Our )?/);
      expect(out.startsWith(splitWholeSentences(body)[0])).toBe(true);
    }
    expect(bodyOpensWithProductName("The Ocean Collection features low-slung lines.", "Ocean Mini Loveseat")).toBe(false);
    // A brand name alone is not the product name.
    expect(bodyOpensWithProductName("Kindle Living designs handmade patio heaters.", "Kingston Kindle Living Heater (Allison)")).toBe(false);
  });

  it("the old 152-char + \"...\" slicer is gone from the generator", () => {
    const src = read("src/server/ecommerce/three-way-catalog-truth.ts");
    expect(src).not.toMatch(/slice\(0, 152\)/);
    expect(src).not.toMatch(/\}\.\.\.`;/);
  });
});

/* ───────────────────────────────────────────────────────── B. derivative names */

describe("B. SEO-slugged woo-web derivative names (0094 key unchanged)", () => {
  it("{slug}-{view-or-index}-{sha8}.webp, lowercase [a-z0-9-], slug <= 60; unlinked → cc-patio-{sha12}", () => {
    const sha = "1a2b3c4d" + "e".repeat(56);
    expect(wooWebPathFor(sha, { slug: "Bravada Coffee Table!", viewLabel: "Front" })).toBe(
      "woo-web/bravada-coffee-table-front-1a2b3c4d.webp",
    );
    expect(wooWebPathFor(sha, { slug: "bravada-coffee-table", galleryIndex: 2 })).toBe(
      "woo-web/bravada-coffee-table-3-1a2b3c4d.webp",
    );
    expect(wooWebPathFor(sha, { productName: "Ocean Swivel Chair", slot: "detail" })).toBe(
      "woo-web/ocean-swivel-chair-detail-1a2b3c4d.webp",
    );
    expect(wooWebPathFor(sha)).toBe(`woo-web/cc-patio-${sha.slice(0, 12)}.webp`);
    expect(wooWebPathFor(sha, { slug: "  ***  " })).toBe(`woo-web/cc-patio-${sha.slice(0, 12)}.webp`);
    const long = sanitizeWooWebSlug("Cabana 10' X 10' X 9' With Sunbrella Top & Curtains and Matching Daybed Cushions Set");
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const p = wooWebPathFor(sha, { slug: long, galleryIndex: 0 });
    expect(p).toMatch(/^woo-web\/[a-z0-9-]+-1-1a2b3c4d\.webp$/);
  });

  it("intake commit writes the named derivative when the photo is linked to a product", async () => {
    const jpg = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#c47840" } }).jpeg().toBuffer();
    const FINAL = "catalog/PV1/1766440000000-abc.jpg";
    const objects = new Map<string, Uint8Array>([[`${PHOTO_INTAKE_BUCKET}/${stagingKeyFor(FINAL)}`, jpg]]);
    const storage: PhotoStorage = {
      download: async (b, p) => objects.get(`${b}/${p}`) ?? null,
      upload: async (b, p, bytes) => void objects.set(`${b}/${p}`, bytes),
      remove: async (b, ps) => ps.forEach((p) => objects.delete(`${b}/${p}`)),
      exists: async (b, p) => objects.has(`${b}/${p}`),
      list: async () => [],
      publicUrl: (b, p) => `${SB}/storage/v1/object/public/${b}/${p}`,
    };
    const res = await commitStagedPhoto({ masterPath: FINAL, storage, naming: { slug: "bravada-coffee-table", viewLabel: "front" } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.webPath).toBe(`woo-web/bravada-coffee-table-front-${res.sha256.slice(0, 8)}.webp`);
    expect(objects.has(`product-images/${res.webPath}`)).toBe(true);
    const unlinked = await processPhotoBytes(jpg);
    expect(unlinked.webPath).toBe(`woo-web/cc-patio-${unlinked.sha256.slice(0, 12)}.webp`);
  });

  it("pre-0b Hub master + known slug → one named derivative, built once; full sha256 kept as the key", async () => {
    const master = (await processPhotoBytes(await sharp({ create: { width: 800, height: 600, channels: 3, background: "#456" } }).jpeg().toBuffer())).master;
    h.objects.set("product-images/catalog/PV1/hero.jpg", master);
    const url = `${publicUrl("catalog/PV1/hero.jpg")}?v=2`;
    const id = await identifyWooWebSource(url);
    expect(id?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(h.uploads).toEqual([]); // identifying never writes
    const r = await resolveWooWebSource(url, undefined, { slug: "bravada-coffee-table", galleryIndex: 0 });
    expect(r?.webPath).toBe(`woo-web/bravada-coffee-table-1-${id!.sha256.slice(0, 8)}.webp`);
    expect(r?.sha256).toBe(id!.sha256);
    await resolveWooWebSource(url, undefined, { slug: "bravada-coffee-table", galleryIndex: 0 });
    expect(h.uploads).toEqual([`product-images/${r!.webPath}`]);
  });

  it("applyWooMediaReuse: 0094 hit reuses { id } with NO storage write; miss sideloads a slugged { src }", async () => {
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: `woo-web/${SHA_A}.webp` });
    h.objects.set(`product-images/woo-web/${SHA_B}.webp`, new Uint8Array([1, 2, 3]));
    const product: Record<string, unknown> = {
      slug: "bravada-coffee-table",
      images: [{ src: legacyUrl(SHA_A) }, { src: `${legacyUrl(SHA_B)}?v=9` }, { id: 77 }],
    };
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    expect(product.images).toEqual([
      { id: 501 },
      { src: publicUrl("woo-web/bravada-coffee-table-2-bbbbbbbb.webp") },
      { id: 77 },
    ]);
    expect(plan.map((p) => [p.index, p.reused, p.webPath])).toEqual([
      [0, true, ""],
      [1, false, "woo-web/bravada-coffee-table-2-bbbbbbbb.webp"],
    ]);
    expect(h.uploads).toEqual(["product-images/woo-web/bravada-coffee-table-2-bbbbbbbb.webp"]);
    expect([...h.objects.get("product-images/woo-web/bravada-coffee-table-2-bbbbbbbb.webp")!]).toEqual([1, 2, 3]);
  });

  it("a derivative that already carries the product slug is reused as-is (no rename, no copy)", async () => {
    const named = "woo-web/bravada-coffee-table-1-cafebabe.webp";
    h.objects.set(`product-images/${named}`, new Uint8Array([9, 9]));
    const product: Record<string, unknown> = { slug: "bravada-coffee-table", images: [{ src: publicUrl(named) }] };
    await applyWooMediaReuse(product, WOO_HOST);
    expect(product.images).toEqual([{ src: publicUrl(named) }]);
    expect(h.uploads).toEqual([]);
  });

  it("0094 migration file is untouched by Phase 0c", () => {
    const sql = read("src/server/db/migrations/0094_woo_media_attachment_map.sql");
    expect(sql).toMatch(/PRIMARY KEY \("woo_site_host", "source_sha256"\)/);
  });
});

/* ─────────────────────────────────────────────── C. full-gallery alt + name */

describe("C. full-gallery { id|src, alt, name } with human-alt preservation", () => {
  it("human vs generated media text detection", () => {
    for (const human of ["Bravada coffee table on a Scottsdale patio at dusk", "Ocean sofa in charcoal Sunbrella fabric"]) {
      expect(isGenuineHumanMediaText(human), human).toBe(true);
    }
    for (const auto of [
      "",
      "bravada-coffee-table-img-4",
      "Bravada Coffee Table-scaled-3",
      "IMG_4021.jpg",
      "hero.webp",
      "FIN-BRV-COF-TAB-42X56",
      "Milan Ottoman - Image 2",
      "Bravada Img 4",
      "bravadacoffeetable",
    ]) {
      expect(isGenuineHumanMediaText(auto), auto).toBe(false);
    }
  });

  it("generated alt <= 125 chars, word-trimmed, no \"...\", no FIN- SKU or -img-N noise", () => {
    const longName = "FIN-CAB-MIS-10X10 Cabana 10' X 10' X 9' With Sunbrella Top & Curtains-img-4 Extended Edition For Resort And Hospitality Pool Decks";
    for (let index = 0; index < 4; index += 1) {
      const alt = buildWooImageAltText({ productName: longName, collectionLabel: "Bravada", index, viewLabel: index === 3 ? "Detail" : null });
      expect(alt.length).toBeLessThanOrEqual(125);
      expect(alt).not.toMatch(BAD_ALT);
      expect(alt).not.toMatch(/\s$/);
    }
    expect(buildWooImageAltText({ productName: "Bravada Coffee Table", index: 0 })).toBe("Bravada Coffee Table from CC Patio");
    expect(buildWooImageAltText({ productName: "Bravada Coffee Table", index: 1 })).toBe("Bravada Coffee Table from CC Patio, view 2");
    expect(buildWooImageTitle({ productName: "Bravada Coffee Table", index: 2 })).toBe("Bravada Coffee Table - View 3");
  });

  it("every slot gets alt + name, in order; priority Hub alt → human WP alt → generated", () => {
    const product: Record<string, unknown> = {
      name: "Bravada Coffee Table",
      images: [{ id: 11 }, { id: 12 }, { src: "https://cdn.phase0c.invalid/hub-3.jpg" }, { id: 14 }],
    };
    applyWooImageSeo(product, {
      existingImages: [
        { id: 11, alt: "Bravada coffee table on a Scottsdale patio at dusk", name: "bravada-coffee-table-img-4" },
        { id: 12, alt: "Bravada Coffee Table - Image 2", name: "Bravada Coffee Table at golden hour" },
        { id: 14, alt: "bravada-scaled-3.jpg", name: "" },
      ],
      altOverrides: { "https://cdn.phase0c.invalid/hub-3.jpg?v=1": "Approved: Bravada table set for six" },
    });
    const images = product.images as Img[];
    expect(images.map((i) => i.id ?? i.src)).toEqual([11, 12, "https://cdn.phase0c.invalid/hub-3.jpg", 14]);
    expect(images.map((i) => i.alt)).toEqual([
      "Bravada coffee table on a Scottsdale patio at dusk",
      "Bravada Coffee Table from CC Patio, view 2",
      "Approved: Bravada table set for six",
      "Bravada Coffee Table from CC Patio, view 4",
    ]);
    expect(images.map((i) => i.name)).toEqual([
      "Bravada Coffee Table",
      "Bravada Coffee Table at golden hour",
      "Bravada Coffee Table - View 3",
      "Bravada Coffee Table - View 4",
    ]);
    for (const i of images) {
      expect(i.alt!.length).toBeLessThanOrEqual(125);
      expect(`${i.alt} ${i.name}`).not.toMatch(BAD_ALT);
    }
  });

  it("Phase 0a preserve mode (no images[]) stays untouched", () => {
    const product: Record<string, unknown> = { name: "Bravada Coffee Table" };
    applyWooImageSeo(product, { existingImages: [{ id: 1, alt: "x" }] });
    expect(product.images).toBeUndefined();
  });

  it("live push: cache hit keeps { id, alt, name }; invalid-id self-heal retries { src, alt, name } (slugged)", async () => {
    setLive();
    h.rows.set(`${WOO_HOST}|${SHA_A}`, { woo_site_host: WOO_HOST, source_sha256: SHA_A, wp_attachment_id: 501, woo_web_path: "x" });
    h.objects.set(`product-images/woo-web/${SHA_A}.webp`, new Uint8Array([4, 4]));
    const product: Record<string, unknown> = {
      slug: "bravada-coffee-table",
      name: "Bravada Coffee Table",
      images: [{ src: legacyUrl(SHA_A) }],
    };
    const source = snapshotWooImages(product);
    const plan = await applyWooMediaReuse(product, WOO_HOST);
    applyWooImageSeo(product, { productName: "Bravada Coffee Table", sourceImages: source });
    expect(h.uploads).toEqual([]);
    const sent = stubWoo((n) =>
      n === 1
        ? json({ code: "woocommerce_product_invalid_image_id", message: "#501 is an invalid image ID.", data: { status: 400 } }, 400)
        : json({ id: 42, images: [{ id: 903 }] }),
    );
    await writeWooProductWithMedia("/products/42", "PUT", product, plan, WOO_HOST);
    const slugged = publicUrl("woo-web/bravada-coffee-table-1-aaaaaaaa.webp");
    expect(sent.map((s) => s.body!.images)).toEqual([
      [{ id: 501, alt: "Bravada Coffee Table from CC Patio", name: "Bravada Coffee Table" }],
      [{ src: slugged, alt: "Bravada Coffee Table from CC Patio", name: "Bravada Coffee Table" }],
    ]);
    expect(h.uploads).toEqual(["product-images/woo-web/bravada-coffee-table-1-aaaaaaaa.webp"]);
    expect(h.rows.get(`${WOO_HOST}|${SHA_A}`)).toMatchObject({
      wp_attachment_id: 903,
      woo_web_path: "woo-web/bravada-coffee-table-1-aaaaaaaa.webp",
    });
  });

  const gateRow = (sku: string) => ({
    globalSku: sku,
    launchPhase: "phase_1",
    isActive: true,
    miaApprovalStatus: "approved",
    netLengthIn: 56,
    netWidthIn: 42,
    netDepthIn: 42,
    netHeightIn: 17,
    retailPrice: 3600,
    heroImageUrl: "https://cdn.phase0c.invalid/hero.jpg",
    variationLabel: sku,
  });
  function familyParent() {
    return {
      publishGateRows: [gateRow("FIN-P0C-COF-TAB-42X56")],
      sku: "FIN-P0C-COF-TAB-42X56",
      name: "Phase Zero C Coffee Table",
      slug: "phase-zero-c-coffee-table",
      status: "publish",
      productType: "variable" as const,
      wooProductId: "4343",
      heroImageUrl: "https://cdn.phase0c.invalid/hero.jpg",
      galleryImageUrls: ["https://cdn.phase0c.invalid/g1.jpg", "https://cdn.phase0c.invalid/g2.jpg"],
      globalAttributeIds: {},
      variations: [
        { sku: "FIN-P0C-COF-TAB-42X56", regularPrice: 3600, weightLb: 80, lengthIn: 56, widthIn: 42, heightIn: 17, makeOrResale: "Make" },
      ],
    };
  }
  const UNITS = { weightUnit: "lb", dimensionUnit: "in" } as const;

  it("pushParentToWoo live: PUT carries alt + name on EVERY gallery image, in Hub order", async () => {
    setLive();
    const sent = stubWoo((_n, s) => {
      if (s.method === "GET" && s.url.includes("_fields=id,status")) return json({ id: 4343, status: "publish" });
      if (s.method === "GET" && s.url.includes("_fields=id,images,meta_data")) {
        return json({ id: 4343, images: [{ id: 801, src: "https://cdn.phase0c.invalid/hero.jpg", alt: "Coffee table beside a pool in Scottsdale", name: "hero" }], meta_data: [] });
      }
      if (s.method === "PUT") return json({ id: 4343, images: [{ id: 801 }, { id: 802 }, { id: 803 }], meta_data: [] });
      return json([]);
    });
    await pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS });
    const put = sent.find((s) => s.method === "PUT" && /\/products\/4343(?:\?|$)/.test(new URL(s.url).pathname + new URL(s.url).search));
    expect(put).toBeTruthy();
    const images = put!.body!.images as Img[];
    expect(images).toHaveLength(3);
    expect(images[0]).toMatchObject({ id: 801, alt: "Coffee table beside a pool in Scottsdale", name: "Phase Zero C Coffee Table" });
    expect(images.slice(1).map((i) => i.src)).toEqual(["https://cdn.phase0c.invalid/g1.jpg", "https://cdn.phase0c.invalid/g2.jpg"]);
    for (const [index, img] of images.entries()) {
      expect(img.alt, `slot ${index}`).toBeTruthy();
      expect(img.name, `slot ${index}`).toBeTruthy();
      expect(img.alt!).not.toMatch(BAD_ALT);
    }
  });

  it("fail-closed gallery read still aborts the family with zero writes", async () => {
    setLive();
    const sent = stubWoo((_n, s) => {
      if (s.url.includes("_fields=id,images,meta_data")) return json({ id: 4343, meta_data: [] });
      if (s.url.includes("_fields=id,status")) return json({ id: 4343, status: "publish" });
      return json([]);
    });
    await expect(
      pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS }),
    ).rejects.toMatchObject({ name: "WooGalleryReadError" });
    expect(sent.filter((s) => s.method !== "GET")).toEqual([]);
  });

  it("Practice mode still blocks: zero Woo writes even with alt/name payloads", async () => {
    setPractice();
    const product: Record<string, unknown> = { name: "Bravada Coffee Table", images: [{ id: 5 }] };
    applyWooImageSeo(product, {});
    const sent = stubWoo(() => json({ id: 1 }));
    await expect(writeWooProductWithMedia("/products/42", "PUT", product, [], WOO_HOST)).rejects.toThrow(/Practice/i);
    expect(sent).toHaveLength(0);
    const pushed = stubWoo(() => json({}));
    const res = await pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS });
    expect(res.practice).toBe(true);
    expect(pushed).toEqual([]);
  });
});

/* ───────────────────────────────────────────── D. Rank Math comparison keys */

describe("D. Rank Math SEO comparison registry", () => {
  it("registry reads Rank Math → _ccpatio_seo_* → Yoast, and seo_description is not short_description", () => {
    const byField = new Map(WOO_HUB_COMPARISON_FIELD_SPECS.map((s) => [s.field, s.wooKey as string]));
    expect(byField.get("seo_title")).toBe("meta:rank_math_title|_ccpatio_seo_title|_yoast_wpseo_title");
    expect(byField.get("seo_description")).toBe("meta:rank_math_description|_ccpatio_seo_description|_yoast_wpseo_metadesc");
    expect(byField.get("seo_description")).not.toMatch(/short_description/);
  });

  it("meta priority: rank_math wins, then _ccpatio_seo_*, then Yoast; blanks are skipped", () => {
    expect(
      readWooSeoMeta([
        { key: "_yoast_wpseo_title", value: "Yoast" },
        { key: "_ccpatio_seo_title", value: "Hub copy" },
        { key: "rank_math_title", value: "Rank Math" },
        { key: "rank_math_description", value: "  " },
        { key: "_ccpatio_seo_description", value: "Hub summary." },
      ]),
    ).toEqual({ seoTitle: "Rank Math", seoDescription: "Hub summary." });
    expect(readWooSeoMeta([{ key: "_yoast_wpseo_metadesc", value: "Legacy." }])).toEqual({ seoTitle: null, seoDescription: "Legacy." });
  });

  it("Hub vs Woo diff matches on Rank Math values, decoupled from the empty short_description", () => {
    const woo = parseWooProductRowForDiff({
      id: 7,
      sku: "FIN-BRV-COF-TAB-42X56",
      name: "Bravada Coffee Table",
      short_description: "",
      meta_data: [
        { key: "rank_math_title", value: "Bravada Coffee Table | CC Patio" },
        { key: "rank_math_description", value: "Shop the Bravada Coffee Table by CC Patio." },
        { key: "_yoast_wpseo_title", value: "Stale Yoast" },
      ],
    });
    expect(woo.seoTitle).toBe("Bravada Coffee Table | CC Patio");
    expect(woo.seoDescription).toBe("Shop the Bravada Coffee Table by CC Patio.");
    const hub = {
      id: "1",
      globalSku: "FIN-BRV-COF-TAB-42X56",
      wooSku: "FIN-BRV-COF-TAB-42X56",
      productName: "Bravada Coffee Table",
      storefrontDisplayTitle: null,
      marketingDescription: null,
      seoTitle: "Bravada Coffee Table | CC Patio",
      seoDescription: "Shop the Bravada Coffee Table by CC Patio.",
      subheaderText: null,
      slug: null,
      aluminumMsrp: null,
      salePrice: null,
      imageUrl: null,
      model3dGlbUrl: null,
      model3dUsdzUrl: null,
      productVideoUrl: null,
      operatorLockedFields: [],
    } as unknown as HubRowSnapshot;
    const diff = computeWooHubRowDiffs({ hub, woo: woo as WooProductSnapshot });
    const title = diff.fields.find((f) => f.field === "seo_title")!;
    const desc = diff.fields.find((f) => f.field === "seo_description")!;
    expect(title.wooValue).toBe("Bravada Coffee Table | CC Patio");
    expect(desc.wooValue).toBe("Shop the Bravada Coffee Table by CC Patio.");
    expect(title.hubValue).toBe(title.wooValue);
    expect(desc.hubValue).toBe(desc.wooValue);
  });

  it("outbound push still writes Rank Math, _ccpatio_seo_* and Yoast keys", () => {
    const src = read("src/server/woocommerce/woo-catalog-sync.ts");
    for (const key of ["rank_math_title", "_ccpatio_seo_title", "_yoast_wpseo_title", "rank_math_description", "_ccpatio_seo_description", "_yoast_wpseo_metadesc"]) {
      expect(src).toContain(`meta_data.push({ key: "${key}"`);
    }
  });
});

/* ─────────────────────────────────────────── E. read-only reconcile script */

describe("E. reconcile-hub-catalog-seo-truth.ts is read-only by construction", () => {
  const src = read("scripts/ops/reconcile-hub-catalog-seo-truth.ts");
  it("GET-only host-allowlisted fetch, max: 1, BEGIN READ ONLY, --apply refused", () => {
    expect(src).toMatch(/if \(method !== "GET"\) throw new Error/);
    expect(src).toMatch(/ALLOWED_HOSTS = new Set\(\["www\.ccpatio\.com", "ccpatio\.com"\]\)/);
    expect(src).toMatch(/max: 1/);
    expect(src).toMatch(/begin\("read only"/);
    expect(src).toMatch(/transaction_read_only/);
    expect(src).toMatch(/CONFIRM_HUB_SEO_REPAIR !== "1"/);
    expect(src).toMatch(/--apply is not implemented in Phase 0c/);
    expect(src).not.toMatch(/\b(?:insert into|update \w+ set|delete from)\b/i);
    expect(src).not.toMatch(/method: "(?:POST|PUT|PATCH|DELETE)"/);
  });
});
