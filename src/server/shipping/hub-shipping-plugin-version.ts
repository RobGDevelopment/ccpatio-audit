/**
 * Client-safe mirror of `HUB_SHIPPING_PLUGIN_VERSION` from woo-shipping-plugin-zip.ts.
 * Do NOT import the zip generator into client components (it pulls node:zlib).
 * Vitest asserts this stays equal to the zip module export (PHP payload at 1.8.13).
 */
export const HUB_SHIPPING_PLUGIN_VERSION = "1.8.13";
/** Mirror of `HUB_SHIPPING_ASSET_VER` — enqueue/query cache-buster only. */
export const HUB_SHIPPING_ASSET_VER = "1.8.13-11db730";
