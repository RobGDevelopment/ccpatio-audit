import { SOLANA_BEACH_SHOWROOM_ADDRESS } from "@/server/ecommerce/shipping-pickup-policy";
import { CONCIERGE_PHONE_DISPLAY } from "@/server/shipping/zone-router";

export type ShowroomKey = "scottsdale" | "solanaBeach";
export type ShowroomStateCode = "AZ" | "CA";

export interface ShowroomGeoCoordinates {
  latitude: number;
  longitude: number;
}

export interface ShowroomOpeningHours {
  dayOfWeek: readonly string[];
  opens: string;
  closes: string;
}

export interface ShowroomProfile {
  key: ShowroomKey;
  id: string;
  name: string;
  stateCode: ShowroomStateCode;
  streetAddress: string;
  addressLocality: string;
  addressRegion?: string;
  postalCode?: string;
  telephoneDisplay?: string | null;
  geo?: ShowroomGeoCoordinates;
  openingHoursSpecification?: readonly ShowroomOpeningHours[];
}

export const SHOWROOM_GEO_BOUNDS: Readonly<
  Record<ShowroomStateCode, { minLat: number; maxLat: number; minLng: number; maxLng: number }>
> = {
  AZ: { minLat: 31.3, maxLat: 37.05, minLng: -114.85, maxLng: -109.0 },
  CA: { minLat: 32.5, maxLat: 42.05, minLng: -124.5, maxLng: -114.1 },
};

export const POSTAL_CODE_RE = /^\d{5}$/;
const OPENING_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Verified showroom profiles. Unknown facts (hours, coordinates, postal codes,
 * and Solana Beach public phone / region) stay undefined until owner-verified
 * so structured data omits unverified fields rather than guessing.
 */
export const SHOWROOM_PROFILES: Readonly<Record<ShowroomKey, ShowroomProfile>> = {
  scottsdale: {
    key: "scottsdale",
    id: "showroom-scottsdale",
    name: "CC Patio Scottsdale",
    stateCode: "AZ",
    streetAddress: "15037 N Scottsdale Rd",
    addressLocality: "Scottsdale",
    addressRegion: "AZ",
    postalCode: undefined,
    telephoneDisplay: CONCIERGE_PHONE_DISPLAY,
    geo: undefined,
    openingHoursSpecification: undefined,
  },
  solanaBeach: {
    key: "solanaBeach",
    id: "showroom-solana-beach",
    name: "CC Patio Solana Beach",
    stateCode: "CA",
    streetAddress: SOLANA_BEACH_SHOWROOM_ADDRESS,
    addressLocality: "Solana Beach",
    addressRegion: undefined,
    postalCode: undefined,
    telephoneDisplay: undefined,
    geo: undefined,
    openingHoursSpecification: undefined,
  },
};

export function isValidShowroomGeo(
  geo: ShowroomGeoCoordinates | undefined | null,
  stateCode: ShowroomStateCode,
): geo is ShowroomGeoCoordinates {
  if (!geo) return false;
  const { latitude, longitude } = geo;
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return false;
  }
  const box = SHOWROOM_GEO_BOUNDS[stateCode];
  return (
    latitude >= box.minLat &&
    latitude <= box.maxLat &&
    longitude >= box.minLng &&
    longitude <= box.maxLng
  );
}

export function normalizeShowroomPostalCode(postalCode: string | undefined | null): string | null {
  if (typeof postalCode !== "string") return null;
  const trimmed = postalCode.trim();
  return POSTAL_CODE_RE.test(trimmed) ? trimmed : null;
}

export function normalizeShowroomOpeningHours(
  hours: readonly ShowroomOpeningHours[] | undefined | null,
): ShowroomOpeningHours[] | null {
  if (!Array.isArray(hours) || hours.length === 0) return null;
  const valid: ShowroomOpeningHours[] = [];
  for (const entry of hours) {
    if (!entry || !Array.isArray(entry.dayOfWeek)) continue;
    const days = entry.dayOfWeek
      .map((d: unknown) => (typeof d === "string" ? d.trim() : ""))
      .filter(Boolean);
    const opens = typeof entry.opens === "string" ? entry.opens.trim() : "";
    const closes = typeof entry.closes === "string" ? entry.closes.trim() : "";
    if (days.length === 0 || !OPENING_TIME_RE.test(opens) || !OPENING_TIME_RE.test(closes)) continue;
    valid.push({ dayOfWeek: days, opens, closes });
  }
  return valid.length > 0 ? valid : null;
}
