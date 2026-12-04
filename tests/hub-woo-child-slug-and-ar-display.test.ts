import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blockChildSlugSyncChoice,
  formatHubWooMediaFileDisplay,
  hubWooLiveSyncConfirmMessage,
  looksLikeRawMediaStorageUrl,
  parentOwnedSlugNotice,
  resolveHubWooChildVariationContext,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import { computeWooHubRowDiffs } from "@/server/ecommerce/woo-row-discrepancy";
import { resolveWooProductShape } from "@/server/ecommerce/woo-size-family-membership-pure";
import {
  assertGuidancePlainEnglish,
  buildHubWooSmartGuidance,
  guidanceCopyContainsForbiddenJargon,
} from "@/server/ecommerce/hub-woo-smart-guidance";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const CHAIRS_LS = "FIN-BRV-COR-CHS-72X34-LS";
const CHAIRS_RS = "FIN-BRV-COR-CHS-72X34-RS";
const CHAIRS_ANCHOR = "FIN-BRV-COR-CHS-72X34";

describe("hub-woo-child-slug-and-ar-display", () => {
  describe("child variation context", () => {
    it("treats -LS / -RS as child variations whose parent owns the website address", () => {
      const ls = resolveHubWooChildVariationContext({ globalSku: CHAIRS_LS });
      expect(ls.isFacingChild).toBe(true);
      expect(ls.isChildVariation).toBe(true);
      expect(ls.slugOwnedByParent).toBe(true);
      expect(ls.parentAnchorSku).toBe(CHAIRS_ANCHOR);

      const rs = resolveHubWooChildVariationContext({ globalSku: CHAIRS_RS });
      expect(rs.parentAnchorSku).toBe(CHAIRS_ANCHOR);
      expect(rs.slugOwnedByParent).toBe(true);

      const notice = parentOwnedSlugNotice(CHAIRS_ANCHOR);
      expect(notice).toContain(CHAIRS_ANCHOR);
      expect(guidanceCopyContainsForbiddenJargon(notice)).toBeNull();
      expect(notice.toLowerCase()).not.toMatch(/usdz|glb|ssot|acf|json|api|payload|schema/);
    });

    it("blocks child Website Address Name sync choices", () => {
      const blocked = blockChildSlugSyncChoice({
        field: "slug",
        isChildVariation: true,
        slugOwnedByParent: true,
      });
      expect(blocked.blocked).toBe(true);
      expect(blocked.reason).toMatch(/cannot change the shared website address/i);
      expect(guidanceCopyContainsForbiddenJargon(blocked.reason!)).toBeNull();

      const allowed = blockChildSlugSyncChoice({
        field: "slug",
        isChildVariation: false,
        slugOwnedByParent: false,
      });
      expect(allowed.blocked).toBe(false);
    });
  });

  describe("Hub vs Woo shape + slug for Corner Chaise -LS", () => {
    it("never labels -LS as Variable Parent Group even with a multi-size family", () => {
      expect(
        resolveWooProductShape({
          globalSku: CHAIRS_LS,
          isFacingChild: true,
          hubVariationCount: 8,
          familyProductKind: "variable_parent",
          wooProductType: "variable",
        }),
      ).toBe("size_variation");

      const diff = computeWooHubRowDiffs({
        hub: {
          id: "1",
          globalSku: CHAIRS_LS,
          wooSku: CHAIRS_LS,
          productName: 'Bravada Corner Chaise 72" x 34" Left-Side',
          storefrontDisplayTitle: 'Bravada Corner Chaise 72" x 34" Left-Side',
          marketingDescription: null,
          seoDescription: null,
          slug: "bravada-corner-chaise-72-x-34-x-31-bh-left-side-facing",
          aluminumMsrp: 4160,
          imageUrl: null,
          model3dGlbUrl: null,
          model3dUsdzUrl:
            "https://xyz.supabase.co/storage/v1/object/public/media/bravada-corner-chaise-ar.usdz",
          attributes: null,
        },
        woo: {
          wooProductId: 501,
          sku: `${CHAIRS_ANCHOR}-PARENT`,
          name: "Bravada Corner Chaise",
          slug: "bravada-corner-chaise",
          regularPrice: 4160,
          description: null,
          shortDescription: null,
          imageUrl: null,
          glbUrl: null,
          usdzUrl:
            "https://xyz.supabase.co/storage/v1/object/public/media/bravada-corner-chaise-ar.usdz",
          productType: "variable",
          variations: [
            { id: 1, sku: CHAIRS_LS, sizeLabel: '72" × 34"', regularPrice: 4160 },
            { id: 2, sku: CHAIRS_RS, sizeLabel: '72" × 34"', regularPrice: 4160 },
          ],
        },
        hubVariations: [
          { sku: CHAIRS_LS, sizeLabel: '72" × 34"' },
          { sku: CHAIRS_RS, sizeLabel: '72" × 34"' },
          { sku: "FIN-BRV-COR-CHS-84X34-LS", sizeLabel: '84" × 34"' },
          { sku: "FIN-BRV-COR-CHS-84X34-RS", sizeLabel: '84" × 34"' },
        ],
      });

      expect(diff.productShape).toBe("size_variation");
      expect(diff.productShapeLabel).toBe("Size Variation");
      expect(diff.productShapeLabel).not.toBe("Variable Parent Group");
      expect(diff.isChildVariation).toBe(true);
      expect(diff.isFacingChild).toBe(true);
      expect(diff.slugOwnedByParent).toBe(true);
      expect(diff.parentAnchorSku).toBe(CHAIRS_ANCHOR);
      expect(diff.parentSlugNotice).toMatch(/owned by/i);

      const slugField = diff.fields.find((f) => f.field === "slug");
      expect(slugField).toBeTruthy();
      expect(slugField!.differs).toBe(false);
      expect(slugField!.acceptAllowed).toBe(false);
      // Must not surface a child-only slug fighting the shared parent address.
      expect(String(slugField!.hubValue ?? "")).not.toContain(
        "left-side-facing",
      );
      expect(String(slugField!.wooValue ?? "")).toBe("bravada-corner-chaise");
    });

    it("keeps the true Variable Parent Group label for the bare anchor size row", () => {
      const diff = computeWooHubRowDiffs({
        hub: {
          id: "2",
          globalSku: CHAIRS_ANCHOR,
          wooSku: CHAIRS_ANCHOR,
          productName: 'Bravada Corner Chaise 72" x 34"',
          storefrontDisplayTitle: 'Bravada Corner Chaise 72" x 34"',
          marketingDescription: null,
          seoDescription: null,
          slug: "bravada-corner-chaise",
          aluminumMsrp: 4160,
          imageUrl: null,
          model3dGlbUrl: null,
          model3dUsdzUrl: null,
          attributes: null,
        },
        woo: {
          wooProductId: 501,
          sku: `${CHAIRS_ANCHOR}-PARENT`,
          name: "Bravada Corner Chaise",
          slug: "bravada-corner-chaise",
          regularPrice: 4160,
          description: null,
          shortDescription: null,
          imageUrl: null,
          glbUrl: null,
          usdzUrl: null,
          productType: "variable",
          variations: [],
        },
        hubVariations: [
          { sku: CHAIRS_LS, sizeLabel: '72" × 34"' },
          { sku: CHAIRS_RS, sizeLabel: '72" × 34"' },
        ],
      });
      // Bare size without -LS/-RS and without explicit membership, with multi
      // family sides, remains the variable parent group shell.
      expect(diff.isFacingChild).toBe(false);
      expect(diff.isChildVariation).toBe(false);
      expect(diff.productShape).toBe("variable_parent_group");
    });
  });

  describe("plain-English Phone AR file display", () => {
    it("replaces raw storage URLs with a jargon-free staged-file summary", () => {
      const raw =
        "https://xyz.supabase.co/storage/v1/object/public/media/bravada-corner-chaise-ar.usdz";
      expect(looksLikeRawMediaStorageUrl(raw)).toBe(true);
      const display = formatHubWooMediaFileDisplay(raw, "phone_ar", "hub");
      expect(display).toMatch(/^Staged in Hub Studio \(Ready\)/);
      expect(display).toContain("Phone AR preview");
      expect(display).toContain("bravada-corner-chaise-ar");
      expect(display.toLowerCase()).not.toContain("usdz");
      expect(display).not.toContain("https://");
      expect(display).not.toContain("supabase");
      expect(guidanceCopyContainsForbiddenJargon(display)).toBeNull();

      const glb = formatHubWooMediaFileDisplay(
        "https://cdn.example.com/models/sofa-preview.glb",
        "preview_3d",
        "hub",
      );
      expect(glb).toMatch(/^Staged in Hub Studio \(Ready\)/);
      expect(glb).toContain("3D preview");
      expect(glb.toLowerCase()).not.toContain("glb");
      expect(guidanceCopyContainsForbiddenJargon(glb)).toBeNull();

      expect(formatHubWooMediaFileDisplay(null, "phone_ar")).toBe("Not staged");
      expect(
        formatHubWooMediaFileDisplay(raw, "phone_ar", "woo"),
      ).toMatch(/^Staged on website \(Ready\)/);
    });
  });

  describe("Apply Choices live-write + child slug guardrails", () => {
    it("emits plain-English live sync confirmation for child rows", () => {
      const msg = hubWooLiveSyncConfirmMessage({
        globalSku: CHAIRS_LS,
        isChildVariation: true,
        parentAnchorSku: CHAIRS_ANCHOR,
        liveWrite: true,
      });
      expect(msg).toBeTruthy();
      expect(msg!).toContain(CHAIRS_LS);
      expect(msg!).toContain(CHAIRS_ANCHOR);
      expect(msg!.toLowerCase()).toMatch(/will not be overwritten/);
      expect(guidanceCopyContainsForbiddenJargon(msg!)).toBeNull();
      expect(
        hubWooLiveSyncConfirmMessage({
          globalSku: CHAIRS_LS,
          isChildVariation: true,
          parentAnchorSku: CHAIRS_ANCHOR,
          liveWrite: false,
        }),
      ).toBeNull();
    });

    it("slug guidance stays plain English and mentions parent ownership", () => {
      const g = buildHubWooSmartGuidance({
        field: "slug",
        acceptAllowed: false,
        hubValue: "bravada-corner-chaise",
        wooValue: "bravada-corner-chaise",
      });
      assertGuidancePlainEnglish(g);
      expect(g.whyRecommended.toLowerCase()).toMatch(/parent/);
    });

    it("modal surfaces child badge, parent slug notice, and media formatter", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("formatHubWooMediaFileDisplay");
      expect(views).toContain("hub-woo-parent-slug-notice-");
      expect(views).toContain("hub-woo-child-variation-");
      expect(views).toContain("hub-woo-live-write-warning-");
      expect(views).toContain("slugOwnedByParent");
      expect(views).toMatch(/window\.confirm/);

      const actions = read(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(actions).toContain("blockChildSlugSyncChoice");
      expect(actions).toContain("safeChoices.slug = \"keep_hub\"");
    });
  });
});
