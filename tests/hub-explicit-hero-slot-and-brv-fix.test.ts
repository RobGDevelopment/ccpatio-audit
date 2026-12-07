/**
 * Hub explicit hero slot + Bravada double/single hero invariant contracts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyHeroAndGalleryInvariant,
  dedupeGalleryImageUrls,
  mediaUrlPathKey,
  normalizeLiveMediaHost,
} from "@/server/ecommerce/three-way-catalog-truth";
import { LINE_ITEM_PHOTO_ACTIONS } from "@/lib/photo-picker-candidates";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const BRV_DOU_HERO =
  "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-1.jpg";
const BRV_SGL_HERO =
  "https://www.ccpatio.com/wp-content/uploads/2026/05/8-BRAVADA-single-chaise-lounge-EDITED.png";

describe("applyHeroAndGalleryInvariant", () => {
  it("promotes hero, demotes previous hero, host-normalizes, and excludes hero from gallery", () => {
    const previous =
      "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/8-BRAVADA-single-chaise-lounge-EDITED.png";
    const next =
      "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-1.jpg";
    const gallery = [
      next,
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-3.jpg",
      "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-3.jpg",
      BRV_DOU_HERO,
    ];
    const applied = applyHeroAndGalleryInvariant({
      nextHeroUrl: next,
      previousHeroUrl: previous,
      galleryUrls: gallery,
    });
    expect(applied.heroImageUrl).toBe(BRV_DOU_HERO);
    expect(applied.galleryUrls).toEqual([
      BRV_SGL_HERO,
      "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-3.jpg",
    ]);
    expect(
      applied.galleryUrls.some(
        (u) => mediaUrlPathKey(u) === mediaUrlPathKey(applied.heroImageUrl),
      ),
    ).toBe(false);
  });

  it("is idempotent when hero already canonical and gallery already clean", () => {
    const applied = applyHeroAndGalleryInvariant({
      nextHeroUrl: BRV_DOU_HERO,
      previousHeroUrl: BRV_DOU_HERO,
      galleryUrls: [
        "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-3.jpg",
      ],
    });
    expect(applied).toEqual({
      heroImageUrl: BRV_DOU_HERO,
      galleryUrls: [
        "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-chaise-lounge-image-3.jpg",
      ],
    });
  });
});

describe("hub explicit hero UI + action contracts", () => {
  it("drawer exposes hero slot, badge, helper copy, Set as Hero, and hero URL field", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("Primary Hero Image (WooCommerce Featured Photo)");
    expect(drawer).toContain("HERO · WOO FEATURED");
    expect(drawer).toContain(
      "Synced as WooCommerce Featured Image on Pull &amp; Sync",
    );
    expect(drawer).toContain("Gallery Images (Secondary Photos Only)");
    expect(drawer).toContain("Set as Hero");
    expect(drawer).toContain("portal-drawer-hero-url-input");
    expect(drawer).toContain("setProductPrimaryImageAction");
  });

  it("setProductPrimaryImageAction enforces applyHeroAndGalleryInvariant", () => {
    const actions = read(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );
    expect(actions).toContain("applyHeroAndGalleryInvariant");
    expect(actions).toContain("gallery_image_urls: galleryUrls");
    expect(actions).toContain("normalizeLiveMediaHost");
  });

  it("photo picker labels Set as Hero", () => {
    expect(
      LINE_ITEM_PHOTO_ACTIONS.find((a) => a.id === "set_main")?.label,
    ).toBe("Set as Hero");
  });

  it("ops fix script targets Bravada double/single canonical heroes", () => {
    const script = read(
      "scripts/ops/fix-brv-dou-chaise-hero-and-siblings.ts",
    );
    expect(script).toContain("FIN-BRV-DOU-CHS-58X79");
    expect(script).toContain("FIN-BRV-SGL-CHS-30X79");
    expect(script).toContain(BRV_DOU_HERO);
    expect(script).toContain(BRV_SGL_HERO);
    expect(script).toContain("applyHeroAndGalleryInvariant");
    expect(script).toContain("BEGIN");
  });
});

describe("legacy gallery helpers still host-normalize", () => {
  it("normalizeLiveMediaHost + dedupeGalleryImageUrls remain available", () => {
    expect(
      normalizeLiveMediaHost(
        "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/x.jpg",
      ),
    ).toBe("https://www.ccpatio.com/wp-content/uploads/2026/05/x.jpg");
    expect(
      dedupeGalleryImageUrls(
        [
          "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/x.jpg",
          BRV_DOU_HERO,
        ],
        { excludeHeroUrl: BRV_DOU_HERO },
      ),
    ).toEqual(["https://www.ccpatio.com/wp-content/uploads/2026/05/x.jpg"]);
  });
});
