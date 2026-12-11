import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  disambiguateSiblingVariationLabels,
  formatConsumerVariationLabel,
  formatNetLwhLabel,
  resolveConfigOptionPrefix,
} from "@/server/ecommerce/woo-variation-label-pure";
import {
  evaluateParentWooPublishGate,
  isActivePhase1Listing,
} from "@/server/ecommerce/woo-parent-publish-gate-pure";
import {
  injectHeadrestFabricSwatches,
  isLegacyDuplicateAddonWapfField,
  sanitizeWapfFieldGroup,
  stripCoastalFromWapfDescription,
} from "@/server/ecommerce/wapf-fieldgroup-sanitize-pure";
import {
  HEADREST_FABRIC_ADDON_SKU,
  serializeAddonsForWooFeed,
  type ResolvedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV189SingleAddonSsot,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { collectLaterVariationDraftUpdates } from "@/server/woocommerce/woo-catalog-sync";

const pillowTemplate = {
  id: "p_9455",
  fields: [
    {
      id: "2051cee",
      label: "Powder-Coated Frames",
      type: "image-swatch",
      class: "w3d-target-frame",
      description:
        "Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.",
      options: { choices: [{ slug: "blk", label: "Black" }] },
    },
    {
      id: "fece4fa",
      label: "Fabric",
      type: "radio",
      class: "w3d-target-cushion",
      options: {
        choices: [
          { slug: "sun", label: "Premium Sunbrella®" },
          { slug: "ult", label: "Premium Ultraleather®" },
        ],
      },
    },
    {
      id: "2efb4af",
      label: "Add-ons",
      type: "checkboxes",
      options: {
        choices: [
          { slug: "fly", label: "Fly Table" },
          { slug: "iron", label: "Ironwood" },
        ],
      },
    },
    {
      id: "00dfe8f",
      label: "Ironwood Arms quantity",
      type: "number",
    },
    {
      id: "f52c2bf",
      label: "Pillow",
      type: "radio",
      class: "w3d-target-pillows",
      options: {
        choices: [
          { slug: "bcp7s", label: "Premium Sunbrella®" },
          { slug: "7m5ll", label: "Premium Ultraleather®" },
        ],
      },
    },
    {
      id: "e2cb2e0",
      label: "Premium Sunbrella® Fabrics",
      type: "image-swatch",
      class: "w3d-target-pillows",
      conditionals: [
        {
          rules: [
            { condition: "==", value: "bcp7s", field: "f52c2bf", generated: false },
          ],
        },
      ],
      options: {
        choices: Array.from({ length: 16 }, (_, i) => ({
          slug: `s${i}`,
          label: `Sun ${i}`,
          attachment: 30000 + i,
        })),
      },
    },
    {
      id: "4b0e0db",
      label: "Premium Ultraleather® Fabrics",
      type: "image-swatch",
      class: "w3d-target-pillows",
      conditionals: [
        {
          rules: [
            { condition: "==", value: "7m5ll", field: "f52c2bf", generated: false },
          ],
        },
      ],
      options: {
        choices: Array.from({ length: 4 }, (_, i) => ({
          slug: `u${i}`,
          label: `Ultra ${i}`,
          attachment: 30100 + i,
        })),
      },
    },
  ],
};

describe("PR #20 — WAPF sanitizer (preserve 3D finishes, strip coastal, prune dupes, Headrest)", () => {
  it("strips coastal copy from Powder-Coated Frames description", () => {
    const out = stripCoastalFromWapfDescription(
      "Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.",
    );
    expect(out).not.toMatch(/15 miles/i);
    expect(out).not.toMatch(/Aluminum frame recommended/i);
  });

  it("preserves Frame/Fabric/Cushion/Pillow for _w3d_* and prunes duplicate add-ons", () => {
    const result = sanitizeWapfFieldGroup(pillowTemplate, {
      hubManagesAddonsJson: true,
      injectHeadrestFabric: false,
    });
    const labels = (result.group.fields ?? []).map((f) => f.label);
    expect(labels).toContain("Powder-Coated Frames");
    expect(labels).toContain("Fabric");
    expect(labels).toContain("Pillow");
    expect(labels).not.toContain("Add-ons");
    expect(labels).not.toContain("Ironwood Arms quantity");
    expect(result.addonsPruned).toBeGreaterThanOrEqual(2);
    expect(result.coastalStripped).toBeGreaterThanOrEqual(1);
    expect(isLegacyDuplicateAddonWapfField({ label: "Fly Table quantity" })).toBe(
      true,
    );
  });

  it("idempotently injects 3-field Headrest Fabric swatches from Pillow pattern", () => {
    const first = sanitizeWapfFieldGroup(pillowTemplate, {
      hubManagesAddonsJson: true,
      injectHeadrestFabric: true,
    });
    expect(first.headrestInjected).toBe(true);
    const headrest = (first.group.fields ?? []).filter((f) =>
      /^headrest\s+fabric$/i.test(String(f.label ?? "")),
    );
    expect(headrest).toHaveLength(1);
    expect(headrest[0]?.type).toBe("radio");

    const second = injectHeadrestFabricSwatches(first.group);
    expect(second.injected).toBe(false);
    expect(second.updated).toBe(true);
    const again = (second.group.fields ?? []).filter((f) =>
      /^headrest\s+fabric$/i.test(String(f.label ?? "")),
    );
    expect(again).toHaveLength(1);
  });

  it("excludes ADDON-HEADREST-FABRIC from _ccpatio_addons_json checkbox payload", () => {
    const payload = serializeAddonsForWooFeed([
      {
        addonSku: HEADREST_FABRIC_ADDON_SKU,
        label: "Headrest Fabric",
        description: "x",
        priceDelta: 0,
        unitPrice: 0,
        qty: 1,
        pricingMode: "flat",
        weightLb: 0,
        katanaVariantId: null,
        katanaSku: null,
        requiresDektonFinish: false,
      },
      {
        addonSku: "FIN-ESY-MIS-ARMS",
        label: "Arms",
        description: "Add metal arms",
        priceDelta: 200,
        unitPrice: 200,
        qty: 1,
        pricingMode: "flat",
        weightLb: 5,
        katanaVariantId: null,
        katanaSku: null,
        requiresDektonFinish: false,
      },
    ] as ResolvedStorefrontAddon[]);
    expect(payload.map((a) => a.addonSku)).toEqual(["FIN-ESY-MIS-ARMS"]);
  });
});

describe("PR #20 — plugin v1.8.10 storefront contracts", () => {
  it("ships monotonic 1.8.10 with verbatim descriptions, Ironwood contingency, coastal suppress, FAQ", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.10");
    expect(hubShippingPhpHasV189SingleAddonSsot()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-addon-description");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Select Arms above to add Ironwood accents",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("elementor-element-31e9e4aa");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_disclaimer_html");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_install_pdf_url");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_faqs_json");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_validate_ironwood_requires_arms",
    );
  });
});

describe("PR #20 — label disambiguation + inactive twin gate", () => {
  it("disambiguates #28316 Laylo Lounger identical L×W×H siblings", () => {
    const labels = disambiguateSiblingVariationLabels([
      {
        globalSku: "FIN-TJM-MIS-LAYLO-4R",
        productName: 'LAYLO LOUNGER W/4" RISERS',
        lengthIn: 80,
        widthIn: 30,
        depthIn: 30,
        heightIn: 20,
      },
      {
        globalSku: "FIN-TJM-MIS-LAYLO-NR",
        productName: "LAYLO LOUNGER, NO RISERS",
        lengthIn: 80,
        widthIn: 30,
        depthIn: 30,
        heightIn: 20,
      },
    ]);
    expect(labels.get("FIN-TJM-MIS-LAYLO-4R")).toBe(
      'With 4" Risers — 80" × 30" × 20"',
    );
    expect(labels.get("FIN-TJM-MIS-LAYLO-NR")).toBe(
      'No Risers — 80" × 30" × 20"',
    );
    expect(resolveConfigOptionPrefix({ globalSku: "FIN-TJM-MIS-LAYLO-4R" })).toBe(
      'With 4" Risers',
    );
  });

  it("builds #27719 Bravada Daybed labels from each child SKU's own FGC dims", () => {
    const a = formatNetLwhLabel({ lengthIn: 84, widthIn: 72, depthIn: 72, heightIn: 27 });
    const b = formatNetLwhLabel({ lengthIn: 84, widthIn: 78, depthIn: 78, heightIn: 27 });
    expect(a).toBe('84" × 72" × 27"');
    expect(b).toBe('84" × 78" × 27"');
    expect(
      formatConsumerVariationLabel({
        globalSku: "FIN-BRV-DYB-84X72",
        lengthIn: 84,
        widthIn: 72,
        depthIn: 72,
        heightIn: 27,
        productName: "Bravada Daybed",
      }),
    ).toBe('84" × 72" × 27"');
  });

  it("excludes is_active=false #30749 Round Daybed twin from phase_1 publish + drafts on Woo", () => {
    expect(
      isActivePhase1Listing({
        launchPhase: "later",
        archivedAt: null,
        isActive: false,
      }),
    ).toBe(false);

    const gate = evaluateParentWooPublishGate([
      {
        globalSku: "FIN-BRV-DYB-84X84",
        launchPhase: "phase_1",
        isActive: true,
        archivedAt: null,
        miaApprovalStatus: "approved",
        netLengthIn: 84,
        netWidthIn: 84,
        netDepthIn: 84,
        netHeightIn: 23,
        retailPrice: 4500,
        heroImageUrl: "https://www.ccpatio.com/wp-content/uploads/daybed.jpg",
        variationLabel: '84" × 84" × 23"',
      },
      {
        globalSku: "FIN-BRV-DYB-84X84-RND",
        launchPhase: "later",
        isActive: false,
        archivedAt: null,
        miaApprovalStatus: "approved",
        netLengthIn: 84,
        netWidthIn: 84,
        netDepthIn: 84,
        netHeightIn: 23,
        retailPrice: 4500,
        heroImageUrl: "https://www.ccpatio.com/wp-content/uploads/daybed.jpg",
        variationLabel: '84" × 84" × 23"',
      },
    ]);
    expect(gate.phase1Rows.map((r) => r.globalSku)).toEqual([
      "FIN-BRV-DYB-84X84",
    ]);
    expect(gate.strippedLaterSkus).toContain("FIN-BRV-DYB-84X84-RND");

    const drafts = collectLaterVariationDraftUpdates({
      keepSkus: ["FIN-BRV-DYB-84X84"],
      existingVariationIdsBySku: {
        "FIN-BRV-DYB-84X84": 30750,
        "FIN-BRV-DYB-84X84-RND": 30749,
      },
      strippedLaterSkus: gate.strippedLaterSkus,
    });
    expect(drafts.map((d) => d.id)).toEqual([30749]);
  });
});

describe("PR #20 — Hub Mia visual preview + zero-WP copy surfaces", () => {
  it("ships CustomerStorefrontPreview + ComparisonApprovalPanel copy controls", () => {
    const preview = readFileSync(
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
      "utf8",
    );
    const panel = readFileSync(
      "src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx",
      "utf8",
    );
    const actions = readFileSync(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      "utf8",
    );
    expect(preview).toContain('data-testid="customer-storefront-preview"');
    expect(preview).toContain("Select Configuration");
    expect(preview).toContain("Contingent on Arms");
    expect(panel).toContain("CustomerStorefrontPreview");
    expect(panel).toContain("hub-storefront-copy-controls");
    expect(actions).toContain("saveStorefrontCopyFieldsAction");
    expect(actions).toContain("toggleParentAssignedAddonAction");
    expect(actions).toContain("storefront_disclaimer_html");
  });
});
