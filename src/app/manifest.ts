/**
 * Phase 2 web app manifest for the `/m` phone shell (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3).
 * Served at `/manifest.webmanifest`, which the proxy already treats as a public static asset
 * (`STATIC_ASSET_EXTENSION` includes `webmanifest`). `scope: "/m"` keeps sign-in (`/m/login`)
 * inside the installed app on iOS.
 */
import type { MetadataRoute } from "next";
import {
  ANVIL_APP_DESCRIPTION,
  ANVIL_APP_NAME,
  ANVIL_SHORT_NAME,
} from "@/lib/brand/anvil-config";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/m",
    name: ANVIL_APP_NAME,
    short_name: ANVIL_SHORT_NAME,
    description: ANVIL_APP_DESCRIPTION,
    start_url: "/m",
    scope: "/m",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0c0e12",
    theme_color: "#0c0e12",
    icons: [
      { src: "/m/icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/m/icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/m/icon/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
