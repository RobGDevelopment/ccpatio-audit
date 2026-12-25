/**
 * Phase 8 — "✨ Walk Me Through" interactive guided tour copy (pure, client-safe).
 *
 * Seven coach cards. Each says what the tool does, who uses it, shows a live status line built
 * from the catalog that is already loaded, and names where "Take Me There" goes. Copy says
 * "CC Patio Hub" only: this tour also renders for PrimeView partners.
 */

export type TourDestination =
  | "explorer"
  | "photo-studio"
  | "storefront-preview"
  | "lead-time-studio"
  | "mia-certification"
  | "search-feeds"
  | "phone-app";

export type TourTone = "good" | "attention" | "info";

export type TourStats = {
  products: number;
  collections: number;
  withPhoto: number;
  missingPhoto: number;
  curatedGalleries: number;
  withAddOns: number;
  leadTimeRules: number;
  live: number;
  miaCertified: number;
  readyToCertify: number;
  readyForSearchAndAi: number;
};

export type TourStep = {
  id: TourDestination;
  number: number;
  title: string;
  whatItDoes: string;
  whoUsesIt: string;
  status: string;
  tone: TourTone;
  takeMeThereLabel: string;
};

export const TOUR_TITLE = "Walk Me Through the CC Patio Hub";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function buildTourSteps(s: TourStats): TourStep[] {
  return [
    {
      id: "explorer",
      number: 1,
      title: "Cascading Collection & Category Explorer",
      whatItDoes:
        "Pick a collection or partner brand, then a furniture type, then a readiness lens. The list underneath narrows with every tap, and each card shows how complete it is.",
      whoUsesIt: "Everyone on the catalog team, every day: Mia, the showroom and PrimeView.",
      status: `${plural(s.products, "product")} across ${plural(s.collections, "collection")}`,
      tone: s.products > 0 ? "good" : "info",
      takeMeThereLabel: "Open the Explorer",
    },
    {
      id: "photo-studio",
      number: 2,
      title: "50 MB Hi-Res Photo Studio & Auto 2048px WebP Pipeline",
      whatItDoes:
        "Drop in photos up to 50 MB. The Hub crops, checks them and makes a sharp 2048px WebP for the website automatically.",
      whoUsesIt: "The photo and showroom team after a shoot.",
      status:
        s.missingPhoto > 0
          ? `${plural(s.missingPhoto, "product")} still need a photo · ${s.withPhoto} done`
          : `All ${plural(s.withPhoto, "product")} have a photo`,
      tone: s.missingPhoto > 0 ? "attention" : "good",
      takeMeThereLabel: "Open the Photo Studio",
    },
    {
      id: "storefront-preview",
      number: 3,
      title: "Customer Storefront Preview, Gallery Order & Add-On Display Order",
      whatItDoes:
        "See a product the way shoppers will, drag photos into the right order and choose which add-ons show first.",
      whoUsesIt: "Mia and the website team before a product goes live.",
      status: `${plural(s.curatedGalleries, "gallery", "galleries")} hand-ordered · ${plural(s.withAddOns, "product")} with add-ons`,
      tone: "info",
      takeMeThereLabel: "Open the Storefront Preview",
    },
    {
      id: "lead-time-studio",
      number: 4,
      title: "Build & Ship Lead-Time Studio (6–8 Weeks In-House / 20 Days Partner)",
      whatItDoes:
        "Set how long a product takes to build and ship. A product setting beats its family, then its brand, then the default, and shoppers see the result under the price.",
      whoUsesIt: "Catalog approvers. Partners can look but not change anything.",
      status:
        s.leadTimeRules > 0
          ? `${plural(s.leadTimeRules, "custom setting")} · defaults 6–8 weeks in-house, 20 business days partner`
          : "Using the defaults: 6–8 weeks in-house, 20 business days partner",
      tone: "good",
      takeMeThereLabel: "Open the Lead-Time Studio",
    },
    {
      id: "mia-certification",
      number: 5,
      title: "Mia's Completion Certification → Live Website & Search Promotion",
      whatItDoes:
        "When a product has a photo, net sizes, copy and a price, Mia certifies it. A live push then puts it on the website and in search.",
      whoUsesIt: "Mia, with PrimeView reviewing.",
      status: `${s.miaCertified} certified · ${plural(s.readyToCertify, "product")} ready for Mia`,
      tone: s.readyToCertify > 0 ? "attention" : "good",
      takeMeThereLabel: "Show products ready to certify",
    },
    {
      id: "search-feeds",
      number: 6,
      title: "Google Shopping, AI Search (llms.txt / JSON-LD) & Storefront Sentinel",
      whatItDoes:
        "Live, certified products flow to Google Shopping, the AI-search summaries and product structured data. The Sentinel checks the live storefront for problems.",
      whoUsesIt: "Leadership and the website team, weekly.",
      status: `${s.live} live on the website · ${s.readyForSearchAndAi} ready for Search & AI`,
      tone: s.readyForSearchAndAi > 0 ? "good" : "attention",
      takeMeThereLabel: "Open Sync & Health",
    },
    {
      id: "phone-app",
      number: 7,
      title: "Phone Companion App (/m Camera Studio, 1:1 Patio AR, Docs Links, Review Deck & Delivery QC)",
      whatItDoes:
        "The phone app takes product photos, shows pieces at true size on a patio, shares collection docs, runs the review deck and checks deliveries.",
      whoUsesIt: "Showroom, shop and delivery staff (staff only, not partners).",
      status: "Open /m on a staff phone",
      tone: "info",
      takeMeThereLabel: "Open the phone app",
    },
  ];
}

/** Every visible string of the tour (used by the brand-boundary test). */
export function tourCopy(steps: readonly TourStep[]): string {
  return [
    TOUR_TITLE,
    ...steps.flatMap((s) => [s.title, s.whatItDoes, s.whoUsesIt, s.status, s.takeMeThereLabel]),
  ].join("\n");
}

/** Clamp for Next / Back. */
export function nextTourIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(total - 1, Math.max(0, current + delta));
}
