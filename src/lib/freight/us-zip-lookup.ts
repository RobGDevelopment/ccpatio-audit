/**
 * Deterministic, zero-dependency US 3-digit ZIP prefix (005–999) + curated 5-digit
 * metro/showroom override table. Replaces external runtime calls to `api.zippopotam.us`
 * so FedEx Freight rating and zone-matrix banding never depend on a third-party lookup host.
 */

export type UsZipPlace = {
  city: string;
  state: string;
  postalCode: string;
  source: "exact_zip5" | "zip3_prefix";
};

/** Curated 5-digit overrides (CC Patio docks, showrooms, major metros, and test ZIPs). */
export const CURATED_US_ZIP5_PLACES: Readonly<Record<string, { city: string; state: string }>> = {
  // CC Patio factory & showrooms
  "85043": { city: "PHOENIX", state: "AZ" },
  "85251": { city: "SCOTTSDALE", state: "AZ" },
  "85254": { city: "SCOTTSDALE", state: "AZ" },
  "85260": { city: "SCOTTSDALE", state: "AZ" },
  "92075": { city: "SOLANA BEACH", state: "CA" },
  "92887": { city: "YORBA LINDA", state: "CA" },
  // Major US metros
  "02108": { city: "BOSTON", state: "MA" },
  "10001": { city: "NEW YORK", state: "NY" },
  "19102": { city: "PHILADELPHIA", state: "PA" },
  "20001": { city: "WASHINGTON", state: "DC" },
  "30301": { city: "ATLANTA", state: "GA" },
  "33101": { city: "MIAMI", state: "FL" },
  "37201": { city: "NASHVILLE", state: "TN" },
  "60601": { city: "CHICAGO", state: "IL" },
  "75201": { city: "DALLAS", state: "TX" },
  "77002": { city: "HOUSTON", state: "TX" },
  "78701": { city: "AUSTIN", state: "TX" },
  "80202": { city: "DENVER", state: "CO" },
  "84101": { city: "SALT LAKE CITY", state: "UT" },
  "85001": { city: "PHOENIX", state: "AZ" },
  "85701": { city: "TUCSON", state: "AZ" },
  "89101": { city: "LAS VEGAS", state: "NV" },
  "90005": { city: "LOS ANGELES", state: "CA" },
  "90210": { city: "BEVERLY HILLS", state: "CA" },
  "92101": { city: "SAN DIEGO", state: "CA" },
  "92660": { city: "NEWPORT BEACH", state: "CA" },
  "94102": { city: "SAN FRANCISCO", state: "CA" },
  "97201": { city: "PORTLAND", state: "OR" },
  "98101": { city: "SEATTLE", state: "WA" },
};

type Zip3Range = readonly [start: number, end: number, state: string, defaultCity: string];

/**
 * USPS 3-digit ZIP prefix ranges (005–999) covering all 50 US states, DC, and territories.
 * Ranges are evaluated in order; exact single-prefix exceptions precede broader state spans.
 */
const US_ZIP3_RANGES: readonly Zip3Range[] = [
  [5, 5, "NY", "HOLTSVILLE"],
  [6, 7, "PR", "SAN JUAN"],
  [8, 8, "VI", "ST THOMAS"],
  [9, 9, "PR", "SAN JUAN"],
  [10, 27, "MA", "BOSTON"],
  [28, 29, "RI", "PROVIDENCE"],
  [30, 38, "NH", "MANCHESTER"],
  [39, 49, "ME", "PORTLAND"],
  [50, 54, "VT", "BURLINGTON"],
  [55, 55, "MA", "ANDOVER"],
  [56, 59, "VT", "MONTPELIER"],
  [60, 69, "CT", "HARTFORD"],
  [70, 89, "NJ", "NEWARK"],
  [90, 99, "AE", "APO"],
  [100, 149, "NY", "NEW YORK"],
  [150, 196, "PA", "PHILADELPHIA"],
  [197, 199, "DE", "WILMINGTON"],
  [200, 200, "DC", "WASHINGTON"],
  [201, 201, "VA", "DULLES"],
  [202, 205, "DC", "WASHINGTON"],
  [206, 219, "MD", "BALTIMORE"],
  [220, 246, "VA", "RICHMOND"],
  [247, 268, "WV", "CHARLESTON"],
  [270, 289, "NC", "CHARLOTTE"],
  [290, 299, "SC", "COLUMBIA"],
  [300, 319, "GA", "ATLANTA"],
  [320, 349, "FL", "MIAMI"],
  [350, 369, "AL", "BIRMINGHAM"],
  [370, 385, "TN", "NASHVILLE"],
  [386, 397, "MS", "JACKSON"],
  [398, 399, "GA", "ATLANTA"],
  [400, 427, "KY", "LOUISVILLE"],
  [430, 459, "OH", "COLUMBUS"],
  [460, 479, "IN", "INDIANAPOLIS"],
  [480, 499, "MI", "DETROIT"],
  [500, 528, "IA", "DES MOINES"],
  [530, 549, "WI", "MILWAUKEE"],
  [550, 567, "MN", "MINNEAPOLIS"],
  [569, 569, "DC", "WASHINGTON"],
  [570, 577, "SD", "SIOUX FALLS"],
  [580, 588, "ND", "FARGO"],
  [590, 599, "MT", "BILLINGS"],
  [600, 629, "IL", "CHICAGO"],
  [630, 658, "MO", "ST LOUIS"],
  [660, 679, "KS", "WICHITA"],
  [680, 693, "NE", "OMAHA"],
  [700, 714, "LA", "NEW ORLEANS"],
  [716, 729, "AR", "LITTLE ROCK"],
  [730, 731, "OK", "OKLAHOMA CITY"],
  [733, 733, "TX", "AUSTIN"],
  [734, 749, "OK", "TULSA"],
  [750, 799, "TX", "DALLAS"],
  [800, 816, "CO", "DENVER"],
  [820, 831, "WY", "CHEYENNE"],
  [832, 838, "ID", "BOISE"],
  [840, 847, "UT", "SALT LAKE CITY"],
  [850, 865, "AZ", "PHOENIX"],
  [870, 884, "NM", "ALBUQUERQUE"],
  [885, 885, "TX", "EL PASO"],
  [889, 898, "NV", "LAS VEGAS"],
  [900, 961, "CA", "LOS ANGELES"],
  [962, 966, "AP", "APO"],
  [967, 968, "HI", "HONOLULU"],
  [969, 969, "GU", "HAGATNA"],
  [970, 979, "OR", "PORTLAND"],
  [980, 994, "WA", "SEATTLE"],
  [995, 999, "AK", "ANCHORAGE"],
];

function lookupZip3Prefix(zip5: string): { state: string; defaultCity: string } | null {
  const prefix = Number(zip5.slice(0, 3));
  if (!Number.isInteger(prefix)) return null;
  for (const [start, end, state, defaultCity] of US_ZIP3_RANGES) {
    if (prefix >= start && prefix <= end) {
      return { state, defaultCity };
    }
  }
  return null;
}

function cleanCallerCity(city: string | undefined): string | null {
  const cleaned = (city ?? "").trim().toUpperCase();
  if (cleaned.length < 2 || cleaned.length > 35) return null;
  return cleaned;
}

/**
 * Deterministic US ZIP5 -> `{ city, state, postalCode, source }` lookup.
 *
 * Rules:
 *  - Exact 5-digit overrides are authoritative (defeat stale checkout city/state).
 *  - 3-digit prefix determines the authoritative state and default city.
 *  - Caller city is preserved ONLY when caller state matches the ZIP's authoritative state
 *    (so stale Scottsdale, AZ from a prior Woo AJAX quote never leaks onto 78701 TX).
 */
export function lookupUsZipPlace(
  rawZip: string,
  hint?: { city?: string; state?: string },
): UsZipPlace | null {
  const postalCode = rawZip.trim();
  if (!/^\d{5}$/.test(postalCode)) return null;

  const exact = CURATED_US_ZIP5_PLACES[postalCode];
  if (exact) {
    return {
      city: exact.city,
      state: exact.state,
      postalCode,
      source: "exact_zip5",
    };
  }

  const prefix = lookupZip3Prefix(postalCode);
  if (!prefix) return null;

  const callerState = (hint?.state ?? "").trim().toUpperCase();
  const callerCity = cleanCallerCity(hint?.city);
  const useCallerCity = Boolean(callerCity && callerState === prefix.state);

  return {
    city: useCallerCity ? callerCity! : prefix.defaultCity,
    state: prefix.state,
    postalCode,
    source: "zip3_prefix",
  };
}
