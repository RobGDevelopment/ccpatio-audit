/**
 * Phase 6 "All-EO" entity graph (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §6.3, ADR-6.1).
 *
 * Pure builder for the storefront structured data served at `/api/feeds/jsonld/{wooProductId}`.
 * It receives only the allow-listed public catalog view (`PublicCatalogItem`), so it can never see
 * a cost, supplier, inventory, draft or internal-id field.
 *
 * Brand boundary: this module (like everything under `src/server/seo/`) says "CC Patio" only and
 * must never import the internal staff brand config.
 *
 * NAP & Showrooms: sourced from `showroom-profile.ts` (`SOLANA_BEACH_SHOWROOM_ADDRESS`,
 * `CONCIERGE_PHONE_DISPLAY`, and tracked Scottsdale constants). Unverified showroom fields
 * (hours, geo coordinates, postal codes, Solana Beach phone / region) stay undefined and are
 * omitted rather than invented.
 */
import { CONCIERGE_PHONE_DISPLAY } from "@/server/shipping/zone-router";
import { DEFAULT_LEAD_TIMES } from "@/server/ecommerce/lead-time-rules-pure";
import {
  isValidShowroomGeo,
  normalizeShowroomOpeningHours,
  normalizeShowroomPostalCode,
  SHOWROOM_PROFILES,
  type ShowroomProfile,
} from "@/server/seo/showroom-profile";

export const STOREFRONT_ORIGIN = "https://www.ccpatio.com";
export const STOREFRONT_BRAND_NAME = "CC Patio";

export type AllEoMode = "log" | "live";

/** `ALL_EO_MODE` — only the exact value `live` is live. Read at request time. */
export function allEoMode(env: Record<string, string | undefined> = process.env): AllEoMode {
  return env.ALL_EO_MODE?.trim() === "live" ? "live" : "log";
}

/** Tracked NAP constants derived from verified showroom profiles. */
export const NAP = {
  phoneDisplay: CONCIERGE_PHONE_DISPLAY,
  scottsdale: {
    street: SHOWROOM_PROFILES.scottsdale.streetAddress,
    locality: SHOWROOM_PROFILES.scottsdale.addressLocality,
    region: SHOWROOM_PROFILES.scottsdale.addressRegion ?? "AZ",
  },
  solanaBeach: {
    street: SHOWROOM_PROFILES.solanaBeach.streetAddress,
    locality: SHOWROOM_PROFILES.solanaBeach.addressLocality,
  },
} as const;

/** `(480) 949-4500` → `+14809494500` (US only; null when the digits do not fit). */
export function phoneToE164(display: string): string | null {
  const digits = display.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export interface PublicDims {
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightLb: number | null;
}

/** The allow-listed public view of one sellable SKU. Nothing else may reach a feed. */
export interface PublicCatalogItem {
  sku: string;
  wooProductId: number | null;
  title: string;
  description: string;
  link: string;
  imageLink: string;
  priceUsd: number;
  brand: string;
  isThirdParty: boolean;
  collection: string | null;
  /** Net furniture dimensions (never crated). */
  net: PublicDims;
  /** Crated shipping dimensions, only when the ship profile is genuinely crated. */
  crated: PublicDims | null;
  faqs: Array<{ question: string; answer: string }>;
  video: PublicVideo | null;
  /** Phase 7: resolved Build & Ship window (Lead-Time Studio rule or origin default). */
  leadTime?: PublicLeadTime;
}

/** Public build / ship window in business days plus the customer wording. */
export interface PublicLeadTime {
  minBusinessDays: number;
  maxBusinessDays: number;
  customerLabel: string;
  originKind: "in_house" | "third_party";
}

/** Fallback when an item carries no resolved lead time (in-house 30–40, third-party 20). */
function leadTimeOf(item: PublicCatalogItem): PublicLeadTime {
  if (item.leadTime) return item.leadTime;
  const kind = item.isThirdParty ? "third_party" : "in_house";
  return { ...DEFAULT_LEAD_TIMES[kind], originKind: kind };
}

/** schema.org `OfferShippingDetails` → `ShippingDeliveryTime` → `handlingTime` (business days). */
export function shippingDetailsFor(item: PublicCatalogItem): Json {
  const lead = leadTimeOf(item);
  return {
    "@type": "OfferShippingDetails",
    shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      handlingTime: {
        "@type": "QuantitativeValue",
        minValue: lead.minBusinessDays,
        maxValue: lead.maxBusinessDays,
        unitCode: "DAY",
      },
    },
  };
}

export interface PublicVideo {
  name: string;
  description: string;
  thumbnailUrl: string;
  uploadDate: string;
  contentUrl: string;
}

type Json = Record<string, unknown>;

function quantity(value: number | null, unitCode: "INH" | "LBR"): Json | null {
  return value != null && Number.isFinite(value) && value > 0
    ? { "@type": "QuantitativeValue", value, unitCode }
    : null;
}

function withDims(target: Json, net: PublicDims): Json {
  const width = quantity(net.lengthIn, "INH");
  const depth = quantity(net.widthIn, "INH");
  const height = quantity(net.heightIn, "INH");
  const weight = quantity(net.weightLb, "LBR");
  if (width) target.width = width;
  if (depth) target.depth = depth;
  if (height) target.height = height;
  if (weight) target.weight = weight;
  return target;
}

function offerFor(item: PublicCatalogItem): Json {
  return {
    "@type": "Offer",
    url: item.link,
    priceCurrency: "USD",
    // Pre-tax price, equal to the visible storefront price.
    price: item.priceUsd.toFixed(2),
    itemCondition: "https://schema.org/NewCondition",
    // Made to order: treated as available; the build / ship window is the handling time below.
    availability: "https://schema.org/InStock",
    shippingDetails: shippingDetailsFor(item),
  };
}

function variantFor(item: PublicCatalogItem): Json {
  return withDims(
    {
      "@type": "Product",
      sku: item.sku,
      name: item.title,
      image: item.imageLink,
      url: item.link,
      brand: { "@type": "Brand", name: item.brand },
      offers: offerFor(item),
    },
    item.net,
  );
}

export function buildOrganizationNodes(
  profiles: readonly ShowroomProfile[] = [SHOWROOM_PROFILES.scottsdale, SHOWROOM_PROFILES.solanaBeach],
): Json[] {
  const e164 = phoneToE164(NAP.phoneDisplay);
  const orgId = `${STOREFRONT_ORIGIN}/#organization`;
  const store = (profile: ShowroomProfile): Json => {
    const rawPhone = profile.telephoneDisplay === undefined ? NAP.phoneDisplay : profile.telephoneDisplay;
    const telephone = rawPhone ? phoneToE164(rawPhone) : null;
    const region = profile.addressRegion?.trim();
    const postalCode = normalizeShowroomPostalCode(profile.postalCode);
    const address: Json = {
      "@type": "PostalAddress",
      addressCountry: "US",
      streetAddress: profile.streetAddress,
      addressLocality: profile.addressLocality,
      ...(region ? { addressRegion: region } : {}),
      ...(postalCode ? { postalCode } : {}),
    };
    const geo = isValidShowroomGeo(profile.geo, profile.stateCode)
      ? {
          "@type": "GeoCoordinates",
          latitude: profile.geo.latitude,
          longitude: profile.geo.longitude,
        }
      : null;
    const hours = normalizeShowroomOpeningHours(profile.openingHoursSpecification);
    return {
      "@type": "FurnitureStore",
      "@id": `${STOREFRONT_ORIGIN}/#${profile.id}`,
      name: profile.name,
      parentOrganization: { "@id": orgId },
      url: STOREFRONT_ORIGIN,
      ...(telephone ? { telephone } : {}),
      address,
      ...(geo ? { geo } : {}),
      ...(hours
        ? {
            openingHoursSpecification: hours.map((h) => ({
              "@type": "OpeningHoursSpecification",
              dayOfWeek: [...h.dayOfWeek],
              opens: h.opens,
              closes: h.closes,
            })),
          }
        : {}),
    };
  };
  return [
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
    ...profiles.map(store),
  ];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export function isValidIsoDate(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? "").trim();
  if (!ISO_DATE_RE.test(trimmed)) return false;
  const [datePart] = trimmed.split("T");
  const [yStr, mStr, dStr] = datePart!.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  return Number.isFinite(Date.parse(trimmed));
}

function isHttpsUrl(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

export function isCompleteVideo(video: PublicVideo | null): video is PublicVideo {
  return Boolean(
    video &&
      video.name.trim() &&
      video.description.trim() &&
      isHttpsUrl(video.thumbnailUrl) &&
      isValidIsoDate(video.uploadDate) &&
      isHttpsUrl(video.contentUrl),
  );
}

/**
 * `@graph` for one product family: the business nodes plus a `ProductGroup` whose variants are the
 * given items. `aggregateRating` is never emitted: no verified review source exists today.
 */
export function buildEntityGraph(variants: readonly PublicCatalogItem[]): Json {
  const graph: Json[] = buildOrganizationNodes();
  const lead = variants[0];
  if (lead) {
    const group: Json = {
      "@type": "ProductGroup",
      "@id": `${lead.link}#product-group`,
      productGroupID: String(lead.wooProductId ?? lead.sku),
      name: lead.title,
      description: lead.description,
      url: lead.link,
      image: lead.imageLink,
      brand: { "@type": "Brand", name: lead.brand },
      variesBy: ["https://schema.org/size"],
      hasVariant: variants.map(variantFor),
    };
    if (lead.collection) group.category = lead.collection;
    graph.push(group);
    // Stage 4 QC: every published product carries a BreadcrumbList (Home → product page). Google
    // allows several breadcrumb trails, so a theme / SEO-plugin trail next to this one is valid.
    graph.push({
      "@type": "BreadcrumbList",
      "@id": `${lead.link}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: STOREFRONT_BRAND_NAME, item: `${STOREFRONT_ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: lead.title, item: lead.link },
      ],
    });

    const faqs = lead.faqs.filter((f) => f.question.trim() && f.answer.trim());
    if (faqs.length > 0) {
      graph.push({
        "@type": "FAQPage",
        mainEntity: faqs.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: { "@type": "Answer", text: f.answer },
        })),
      });
    }
    if (isCompleteVideo(lead.video)) {
      graph.push({
        "@type": "VideoObject",
        name: lead.video.name,
        description: lead.video.description,
        thumbnailUrl: lead.video.thumbnailUrl,
        uploadDate: lead.video.uploadDate,
        contentUrl: lead.video.contentUrl,
      });
    }
  }
  return { "@context": "https://schema.org", "@graph": graph };
}

/** Hub-side escape for inline `<script type="application/ld+json">` bodies (`</` → `<\/`). */
export function serializeJsonLd(graph: unknown): string {
  return JSON.stringify(graph)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
