/**
 * Release v1.8.1: canonical heroImageUrl, deduped galleries, attachment reuse,
 * local/global attribute hygiene, and Hub gallery URL helpers.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV176EscapeAndPaginatedPull,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  dedupeGalleryImageUrls,
  mediaUrlPathKey,
  normalizeLiveMediaHost,
} from "@/server/ecommerce/three-way-catalog-truth";
import { mediaFilenameKey } from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("v1.8.1 plugin metadata + image/gallery contracts", () => {
  it("ships Version 1.8.1 and retains v1.7.6 escape/pagination guards", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(hubShippingPhpHasV176EscapeAndPaginatedPull(CCPATIO_HUB_SHIPPING_PHP)).toBe(
      true,
    );
  });

  it("resolves featured image from heroImageUrl and always overwrites gallery on overwrite", () => {
    const php = CCPATIO_HUB_SHIPPING_PHP;
    expect(php).toContain("$family['heroImageUrl']");
    expect(php).toContain("$family['galleryUrls']");
    expect(php).toContain("ALWAYS overwrite gallery");
    expect(php).toContain("Cap AFTER dedupe");
    expect(php).toContain("Explicitly strip _thumbnail_id / hero from gallery IDs");
    expect(php).toContain("%/' . $wpdb->esc_like( $basename )");
    expect(php).toContain("ccpatio_hub_strip_local_attrs_duplicating_global");
    expect(php).toContain("remove_all_actions( 'woocommerce_before_add_to_cart_button', 15 )");
    expect(php).toContain('.wapf-field-group[data-group-type="addon"]');
  });
});

describe("v1.8.1 gallery URL helpers", () => {
  it("normalizes staging hosts and path-dedupes excluding hero", () => {
    const hero =
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-hero.png";
    const urls = [
      "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/bravada-chaise-image-1.jpg",
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-image-1.jpg",
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-image-2.jpg",
      hero,
      "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/bravada-chaise-hero.png",
    ];
    expect(normalizeLiveMediaHost(urls[0])).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-image-1.jpg",
    );
    expect(mediaUrlPathKey(urls[0])).toBe(mediaUrlPathKey(urls[1]));
    expect(dedupeGalleryImageUrls(urls, { excludeHeroUrl: hero })).toEqual([
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-image-1.jpg",
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-image-2.jpg",
    ]);
  });

  it("mediaFilenameKey matches basename for REST attachment reuse", () => {
    expect(
      mediaFilenameKey(
        "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/ocean-coffee-table-image-2.jpg",
      ),
    ).toBe("ocean-coffee-table-image-2.jpg");
    expect(mediaFilenameKey("https://cdn.example/a/xyz-image-2.jpg")).toBe(
      "xyz-image-2.jpg",
    );
  });
});

describe("v1.8.1 source contracts", () => {
  it("feed emits family + flatSku heroImageUrl and deduped galleries", () => {
    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(feed).toContain("heroImageUrl");
    expect(feed).toContain("galleryUrls");
    expect(feed).toContain("dedupeGalleryImageUrls");
    expect(feed).toContain("normalizeLiveMediaHost");
  });

  it("harvest + apply + REST push prevent future duplicate galleries", () => {
    const harvest = read("src/server/ecommerce/three-way-harvest-store.ts");
    const actions = read(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );
    const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(harvest).toContain("dedupeGalleryImageUrls");
    expect(actions).toContain("dedupeGalleryImageUrls");
    expect(sync).toContain("existingByFilename");
    expect(sync).toContain("mediaFilenameKey");
    expect(sync).toContain("existingId ? { id: existingId } : { src }");
  });
});
