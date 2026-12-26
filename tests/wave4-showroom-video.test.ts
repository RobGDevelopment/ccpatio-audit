import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildEntityGraph,
  buildOrganizationNodes,
  isCompleteVideo,
  isValidIsoDate,
  NAP,
  phoneToE164,
  STOREFRONT_BRAND_NAME,
  STOREFRONT_ORIGIN,
} from "@/server/seo/all-eo-entity-graph";
import {
  buildMerchantXml,
  buildPublicCatalogView,
  resolvePublicVideo,
  type PublicCatalogRow,
} from "@/server/seo/public-catalog-feeds";
import {
  isValidShowroomGeo,
  normalizeShowroomOpeningHours,
  normalizeShowroomPostalCode,
  POSTAL_CODE_RE,
  SHOWROOM_GEO_BOUNDS,
  SHOWROOM_PROFILES,
  type ShowroomProfile,
} from "@/server/seo/showroom-profile";
import { SOLANA_BEACH_SHOWROOM_ADDRESS } from "@/server/ecommerce/shipping-pickup-policy";
import { CONCIERGE_PHONE_DISPLAY } from "@/server/shipping/zone-router";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function baseRow(over: Partial<PublicCatalogRow> = {}): PublicCatalogRow {
  return {
    globalSku: "FIN-W4-CHR-36X36",
    wooSku: null,
    productName: "Wave Test Chair",
    storefrontDisplayTitle: null,
    slug: "wave-test-chair",
    productUrl: null,
    collectionLabel: "Ironwood",
    aluminumMsrp: "1450.00",
    launchPhase: "phase_1",
    marketingDescription: "Powder-coated aluminum lounge chair.",
    seoDescription: null,
    galleryImageUrls: [],
    faqs: [],
    videoUrl: null,
    productVideoMeta: null,
    isActive: true,
    archivedAt: null,
    wooProductId: "39501",
    vendorName: null,
    fgcImageUrl: "https://www.ccpatio.com/wp-content/uploads/wave-chair.jpg",
    legacyLength: null,
    legacyDepth: null,
    legacyHeight: null,
    legacyWeight: null,
    overallWidthIn: "36",
    overallDepthIn: "36",
    overallHeightIn: "30",
    diameterIn: null,
    netWeightLbs: "55",
    shipLengthIn: "40",
    shipWidthIn: "40",
    shipHeightIn: "34",
    shipWeightLb: "75",
    freightAutoDerived: true,
    ...over,
  };
}

describe("ShowroomProfile defaults and byte-identical JSON-LD Store nodes", () => {
  it("leaves unverified D-1 showroom facts undefined and derives tracked NAP constants", () => {
    expect(SHOWROOM_PROFILES.scottsdale.streetAddress).toBe(NAP.scottsdale.street);
    expect(SHOWROOM_PROFILES.scottsdale.addressRegion).toBe(NAP.scottsdale.region);
    expect(SHOWROOM_PROFILES.scottsdale.telephoneDisplay).toBe(CONCIERGE_PHONE_DISPLAY);
    expect(SHOWROOM_PROFILES.scottsdale.postalCode).toBeUndefined();
    expect(SHOWROOM_PROFILES.scottsdale.geo).toBeUndefined();
    expect(SHOWROOM_PROFILES.scottsdale.openingHoursSpecification).toBeUndefined();

    expect(SHOWROOM_PROFILES.solanaBeach.streetAddress).toBe(SOLANA_BEACH_SHOWROOM_ADDRESS);
    expect(SHOWROOM_PROFILES.solanaBeach.addressLocality).toBe("Solana Beach");
    expect(SHOWROOM_PROFILES.solanaBeach.addressRegion).toBeUndefined();
    expect(SHOWROOM_PROFILES.solanaBeach.postalCode).toBeUndefined();
    expect(SHOWROOM_PROFILES.solanaBeach.telephoneDisplay).toBeUndefined();
    expect(SHOWROOM_PROFILES.solanaBeach.geo).toBeUndefined();
    expect(SHOWROOM_PROFILES.solanaBeach.openingHoursSpecification).toBeUndefined();
  });

  it("emits Store JSON-LD nodes byte-identical to baseline when D-1 fields are undefined", () => {
    const e164 = phoneToE164(CONCIERGE_PHONE_DISPLAY);
    const orgId = `${STOREFRONT_ORIGIN}/#organization`;
    const baseline = [
      {
        "@type": "Organization",
        "@id": orgId,
        name: STOREFRONT_BRAND_NAME,
        url: STOREFRONT_ORIGIN,
        ...(e164 ? { telephone: e164 } : {}),
      },
      {
        "@type": "WebSite",
        "@id": `${STOREFRONT_ORIGIN}/#website`,
        name: STOREFRONT_BRAND_NAME,
        url: STOREFRONT_ORIGIN,
        publisher: { "@id": orgId },
      },
      {
        "@type": "FurnitureStore",
        "@id": `${STOREFRONT_ORIGIN}/#showroom-scottsdale`,
        name: `${STOREFRONT_BRAND_NAME} Scottsdale`,
        parentOrganization: { "@id": orgId },
        url: STOREFRONT_ORIGIN,
        ...(e164 ? { telephone: e164 } : {}),
        address: {
          "@type": "PostalAddress",
          addressCountry: "US",
          streetAddress: NAP.scottsdale.street,
          addressLocality: NAP.scottsdale.locality,
          addressRegion: NAP.scottsdale.region,
        },
      },
      {
        "@type": "FurnitureStore",
        "@id": `${STOREFRONT_ORIGIN}/#showroom-solana-beach`,
        name: `${STOREFRONT_BRAND_NAME} Solana Beach`,
        parentOrganization: { "@id": orgId },
        url: STOREFRONT_ORIGIN,
        ...(e164 ? { telephone: e164 } : {}),
        address: {
          "@type": "PostalAddress",
          addressCountry: "US",
          streetAddress: SOLANA_BEACH_SHOWROOM_ADDRESS,
          addressLocality: NAP.solanaBeach.locality,
        },
      },
    ];

    expect(JSON.stringify(buildOrganizationNodes())).toBe(JSON.stringify(baseline));
  });

  it("references CONCIERGE_PHONE_DISPLAY by constant name only in showroom-profile.ts", () => {
    const src = read("src/server/seo/showroom-profile.ts");
    expect(src).toContain("CONCIERGE_PHONE_DISPLAY");
    expect(src).toContain("SOLANA_BEACH_SHOWROOM_ADDRESS");
    expect(src).not.toMatch(/\(\d{3}\)\s*\d{3}[-.\s]\d{4}/);
    expect(src).not.toMatch(/anvil-config/);
    expect(src).not.toMatch(/server-only/);
    expect(src).not.toMatch(/console\.(log|debug)/);
  });
});

describe("ShowroomProfile field validation guards", () => {
  it("enforces AZ and CA bounding boxes and finite numbers for geo coordinates", () => {
    expect(isValidShowroomGeo({ latitude: 33.6225, longitude: -111.9255 }, "AZ")).toBe(true);
    expect(isValidShowroomGeo({ latitude: 33.6225, longitude: -111.9255 }, "CA")).toBe(false);

    expect(isValidShowroomGeo({ latitude: 32.9912, longitude: -117.2711 }, "CA")).toBe(true);
    expect(isValidShowroomGeo({ latitude: 32.9912, longitude: -117.2711 }, "AZ")).toBe(false);

    expect(isValidShowroomGeo({ latitude: Number.NaN, longitude: -111.9255 }, "AZ")).toBe(false);
    expect(isValidShowroomGeo({ latitude: 33.6225, longitude: Number.POSITIVE_INFINITY }, "AZ")).toBe(false);
    expect(isValidShowroomGeo({ latitude: SHOWROOM_GEO_BOUNDS.AZ.maxLat + 0.1, longitude: -111.9 }, "AZ")).toBe(false);
    expect(isValidShowroomGeo({ latitude: 0, longitude: 0 }, "CA")).toBe(false);
  });

  it("enforces strict 5-digit postal codes matching /^\\d{5}$/", () => {
    expect(POSTAL_CODE_RE.source).toBe("^\\d{5}$");
    expect(normalizeShowroomPostalCode("85254")).toBe("85254");
    expect(normalizeShowroomPostalCode(" 92075 ")).toBe("92075");
    expect(normalizeShowroomPostalCode("85254-1234")).toBeNull();
    expect(normalizeShowroomPostalCode("8525")).toBeNull();
    expect(normalizeShowroomPostalCode("ABCDE")).toBeNull();
    expect(normalizeShowroomPostalCode(undefined)).toBeNull();
  });

  it("maps only validated geo, postalCode, telephone, and opening hours into FurnitureStore nodes", () => {
    const testPhone = ["(858)", "555", "0142"].join(" ");
    const validCustom: ShowroomProfile = {
      ...SHOWROOM_PROFILES.solanaBeach,
      addressRegion: "CA",
      postalCode: "92075",
      telephoneDisplay: testPhone,
      geo: { latitude: 32.9912, longitude: -117.2711 },
      openingHoursSpecification: [
        { dayOfWeek: ["Monday", "Tuesday"], opens: "10:00", closes: "17:00" },
        { dayOfWeek: ["Sunday"], opens: "25:99", closes: "17:00" },
      ],
    };
    const invalidCustom: ShowroomProfile = {
      ...SHOWROOM_PROFILES.scottsdale,
      postalCode: "85254-0001",
      telephoneDisplay: "not-a-phone",
      geo: { latitude: 32.9912, longitude: -117.2711 },
      openingHoursSpecification: [{ dayOfWeek: [], opens: "10:00", closes: "17:00" }],
    };

    const nodes = buildOrganizationNodes([validCustom, invalidCustom]);
    const validStore = nodes.find((n) => n["@id"] === `${STOREFRONT_ORIGIN}/#showroom-solana-beach`)!;
    const invalidStore = nodes.find((n) => n["@id"] === `${STOREFRONT_ORIGIN}/#showroom-scottsdale`)!;

    expect(validStore.telephone).toBe("+18585550142");
    expect(validStore.address).toMatchObject({
      addressRegion: "CA",
      postalCode: "92075",
    });
    expect(validStore.geo).toEqual({
      "@type": "GeoCoordinates",
      latitude: 32.9912,
      longitude: -117.2711,
    });
    expect(validStore.openingHoursSpecification).toEqual([
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: ["Monday", "Tuesday"],
        opens: "10:00",
        closes: "17:00",
      },
    ]);

    expect(invalidStore.telephone).toBeUndefined();
    expect((invalidStore.address as Record<string, unknown>).postalCode).toBeUndefined();
    expect(invalidStore.geo).toBeUndefined();
    expect(invalidStore.openingHoursSpecification).toBeUndefined();
    expect(normalizeShowroomOpeningHours(undefined)).toBeNull();
  });
});

describe("Fail-closed VideoObject and Merchant video_link emission", () => {
  const VALID_VIDEO_URL = "https://www.ccpatio.com/wp-content/uploads/chair-tour.mp4";
  const VALID_THUMB_URL = "https://www.ccpatio.com/wp-content/uploads/chair-thumb.jpg";

  it("emits both VideoObject and <g:video_link> when phase_1, https video, https thumbnail, and ISO uploadDate all hold", () => {
    const r = baseRow({
      videoUrl: VALID_VIDEO_URL,
      productVideoMeta: {
        thumbnailUrl: VALID_THUMB_URL,
        uploadDate: "2026-12-20T14:30:00Z",
        name: "Ironwood Chair Walkthrough",
      },
    });
    const out = buildPublicCatalogView([r], new Set());
    expect(out.items).toHaveLength(1);
    const item = out.items[0]!;
    expect(item.video).toEqual({
      name: "Ironwood Chair Walkthrough",
      description: "Powder-coated aluminum lounge chair.",
      thumbnailUrl: VALID_THUMB_URL,
      uploadDate: "2026-12-20T14:30:00Z",
      contentUrl: VALID_VIDEO_URL,
    });
    expect(isCompleteVideo(item.video)).toBe(true);

    const graph = buildEntityGraph(out.items) as { "@graph": Array<Record<string, unknown>> };
    const videoNode = graph["@graph"].find((n) => n["@type"] === "VideoObject");
    expect(videoNode).toEqual({
      "@type": "VideoObject",
      name: "Ironwood Chair Walkthrough",
      description: "Powder-coated aluminum lounge chair.",
      thumbnailUrl: VALID_THUMB_URL,
      uploadDate: "2026-12-20T14:30:00Z",
      contentUrl: VALID_VIDEO_URL,
    });

    const xml = buildMerchantXml(out.items);
    expect(xml).toContain(`<g:video_link>${VALID_VIDEO_URL}</g:video_link>`);
  });

  it("fails closed (omits both VideoObject and video_link) when thumbnail is missing or non-https", () => {
    for (const meta of [
      null,
      {},
      { uploadDate: "2026-12-20" },
      { thumbnailUrl: "http://www.ccpatio.com/thumb.jpg", uploadDate: "2026-12-20" },
      {
        thumbnailUrl: "https://abc.supabase.co/storage/v1/object/sign/photo-intake/thumb.jpg?token=1",
        uploadDate: "2026-12-20",
      },
    ]) {
      const out = buildPublicCatalogView(
        [baseRow({ videoUrl: VALID_VIDEO_URL, productVideoMeta: meta })],
        new Set(),
      );
      expect(out.items[0]!.video).toBeNull();
      const graph = buildEntityGraph(out.items) as { "@graph": Array<Record<string, unknown>> };
      expect(graph["@graph"].some((n) => n["@type"] === "VideoObject")).toBe(false);
      expect(buildMerchantXml(out.items)).not.toContain("g:video_link");
    }
  });

  it("fails closed when video URL is non-https or private", () => {
    for (const badVideo of [
      "http://www.ccpatio.com/v.mp4",
      "javascript:alert(1)",
      "https://abc.supabase.co/storage/v1/object/sign/photo-intake/v.mp4?token=1",
      "",
      null,
    ]) {
      const out = buildPublicCatalogView(
        [
          baseRow({
            videoUrl: badVideo,
            productVideoMeta: { thumbnailUrl: VALID_THUMB_URL, uploadDate: "2026-12-20" },
          }),
        ],
        new Set(),
      );
      expect(out.items[0]!.video).toBeNull();
      const graph = buildEntityGraph(out.items) as { "@graph": Array<Record<string, unknown>> };
      expect(graph["@graph"].some((n) => n["@type"] === "VideoObject")).toBe(false);
      expect(buildMerchantXml(out.items)).not.toContain("g:video_link");
    }
  });

  it("fails closed when uploadDate is missing or not a valid ISO date", () => {
    expect(isValidIsoDate("2026-12-20")).toBe(true);
    expect(isValidIsoDate("2026-12-20T09:15:00-07:00")).toBe(true);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("12/20/2026")).toBe(false);
    expect(isValidIsoDate("yesterday")).toBe(false);

    for (const badDate of [undefined, "", "2026-02-30", "12/20/2026", "not-a-date"]) {
      const out = buildPublicCatalogView(
        [
          baseRow({
            videoUrl: VALID_VIDEO_URL,
            productVideoMeta: { thumbnailUrl: VALID_THUMB_URL, uploadDate: badDate },
          }),
        ],
        new Set(),
      );
      expect(out.items[0]!.video).toBeNull();
      const graph = buildEntityGraph(out.items) as { "@graph": Array<Record<string, unknown>> };
      expect(graph["@graph"].some((n) => n["@type"] === "VideoObject")).toBe(false);
      expect(buildMerchantXml(out.items)).not.toContain("g:video_link");
    }
  });

  it("fails closed for non-phase_1 rows in both resolvePublicVideo and buildPublicCatalogView", () => {
    for (const nonLivePhase of ["later", "holding", null, ""]) {
      const resolved = resolvePublicVideo(
        {
          launchPhase: nonLivePhase,
          videoUrl: VALID_VIDEO_URL,
          productVideoMeta: { thumbnailUrl: VALID_THUMB_URL, uploadDate: "2026-12-20" },
        },
        "Chair",
        "Desc",
      );
      expect(resolved).toBeNull();

      const out = buildPublicCatalogView(
        [
          baseRow({
            launchPhase: nonLivePhase,
            videoUrl: VALID_VIDEO_URL,
            productVideoMeta: { thumbnailUrl: VALID_THUMB_URL, uploadDate: "2026-12-20" },
          }),
        ],
        new Set(),
      );
      expect(out.items).toHaveLength(0);
      expect(out.excluded).toEqual([{ sku: "FIN-W4-CHR-36X36", reason: "not_sold_online" }]);
      expect(buildMerchantXml(out.items)).not.toContain("g:video_link");
    }
  });

  it("loadPublicCatalogRows projects sku_mappings.attributes -> product_video with bounded LIMIT", () => {
    const src = read("src/server/seo/public-catalog-feeds.ts");
    const start = src.indexOf("export async function loadPublicCatalogRows");
    const end = src.indexOf("export type PublicCatalogLoad");
    const block = src.slice(start, end);
    expect(block).toContain("sku_mappings.attributes");
    expect(block).toContain("product_video");
    expect(block).toMatch(/\.limit\(PUBLIC_FEED_ROW_LIMIT\)/);
  });
});
