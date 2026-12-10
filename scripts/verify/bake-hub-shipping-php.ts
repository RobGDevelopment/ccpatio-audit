/**
 * Bakes the ccpatio-hub-shipping plugin PHP from the TS source of truth for the zero-trust PHP harness.
 *   npx tsx scripts/verify/bake-hub-shipping-php.ts <out.php>
 * Prints one JSON line: { out, version, build, bytes, v186, v187 }.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  buildCcpatioHubShippingPhp,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV186ZeroTrust,
  hubShippingPhpHasV187PriceFloorEditGuard,
} from "@/server/shipping/woo-shipping-plugin-zip";

const out = process.argv[2];
if (!out) {
  console.error("usage: bake-hub-shipping-php.ts <out.php>");
  process.exit(2);
}
const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "hub-zero-trust-harness-secret",
});
const target = resolve(out);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, php, "utf8");
console.log(
  JSON.stringify({
    out: target,
    version: HUB_SHIPPING_PLUGIN_VERSION,
    build: HUB_SHIPPING_PLUGIN_BUILD,
    bytes: Buffer.byteLength(php),
    v186: hubShippingPhpHasV186ZeroTrust(php),
    v187: hubShippingPhpHasV187PriceFloorEditGuard(php),
  }),
);
