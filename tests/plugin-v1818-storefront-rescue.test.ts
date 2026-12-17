/**
 * v1.8.18 storefront rescue — contracts, JSDOM behavior, and (with CCPATIO_PHP_BIN pointing at a PHP 8.x CLI)
 * real PHP execution through scripts/ops/plugin-php-harness-v1818.php. The PHP cases skip without a binary.
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CCPATIO_HUB_SHIPPING_README,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
  V1818_FAB_ASSET_SHA8,
  buildCcpatioHubShippingPhp,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import { EXPECTED_HUB_VERSION, EXPECTED_ASSET_VER, EXPECTED_BUILD } from "./helpers/expected-hub-version";

const php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "v1818-secret" });
const SUPA = "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes";
const PHP_BIN = process.env.CCPATIO_PHP_BIN && existsSync(process.env.CCPATIO_PHP_BIN) ? process.env.CCPATIO_PHP_BIN : null;
const HARNESS = join(process.cwd(), "scripts", "ops", "plugin-php-harness-v1818.php");
const GUARD_ECHO =
  `echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
const UX_ECHO =
  `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;

function unquotePhpSingle(lit: string): string {
  return lit.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}
/** Concatenate every PHP single-quoted literal from `startNeedle` through the first `endNeedle`. */
function literalsBetween(startNeedle: string, endNeedle: string): string {
  const start = php.indexOf(startNeedle);
  if (start < 0) throw new Error(`missing ${startNeedle}`);
  const end = php.indexOf(endNeedle, start);
  if (end < 0) throw new Error(`missing end ${endNeedle}`);
  return [...php.slice(start, end + endNeedle.length).matchAll(/'(?:\\.|[^'\\])*'/g)]
    .map((m) => unquotePhpSingle(m[0]!))
    .join("");
}
function stripScriptTag(raw: string): string {
  return raw.replace(/^[\s\S]*?<script[^>]*>/i, "").replace(/<\/script>[\s\S]*$/i, "");
}
function phpFunction(name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  expect(start, `missing PHP function ${name}`).toBeGreaterThanOrEqual(0);
  const end = php.indexOf("\n}\n", start + 1);
  return php.slice(start, end + 3);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BRIDGE_JS = stripScriptTag(
  literalsBetween(`echo '<script id="ccpatio-hub-materials-warranty-bridge">(function(){'`, `'})();</script>'`),
);
const ENGINE_JS = literalsBetween("function ccpatio_hub_v1818_stale_copy_engine_js() {", "})(window);';");
const DEKTON_JS = stripScriptTag(
  literalsBetween(
    `echo '<script>(function(){var marker=document.currentScript&&document.currentScript.previousElementSibling;if(!marker)return;var base=`,
    `})();</script>';`,
  ),
);
const DUP_GUARD_JS = stripScriptTag(
  literalsBetween(`echo '<script id="ccpatio-hub-dup-addon-guard">(function(){var HUB='`, `})();</script>';`),
);
const TRAY_JS = stripScriptTag(
  literalsBetween(
    `echo '<script>(function(){var wrap=document.currentScript&&document.currentScript.previousElementSibling;if(!wrap)return;var form=`,
    `})();</script>';`,
  ),
);
const UX_JS = stripScriptTag(
  literalsBetween(UX_ECHO, `'})();</script>'`),
).replace(/var PID=;/, "var PID=27687;");
const GUARD_JS = (() => {
  const map = php.match(/\$map_json = '(\{.*?\})';/)![1]!;
  return stripScriptTag(
    literalsBetween(GUARD_ECHO, `'})();</script>'`),
  ).replace("var MAP=;", `var MAP=${map};`);
})();

/** Elementor nested-accordion markup as served live (template #28728, Elementor 4.4.x optimized markup). */
function accordionHtml(opts: { careText?: string; pdText?: string } = {}): string {
  const care = opts.careText ?? "Clean regularly with a soft cloth, mild soap, and water to remove dirt.";
  const sum = (id: number, idx: number, title: string) =>
    `<summary class="e-n-accordion-item-title" data-accordion-index="${idx}" tabindex="${idx === 1 ? 0 : -1}" aria-expanded="false" aria-controls="e-n-accordion-item-${id}"><span class="e-n-accordion-item-title-header"><div class="e-n-accordion-item-title-text"> ${title} </div></span><span class="e-n-accordion-item-title-icon"><span class="e-opened">-</span><span class="e-closed">+</span></span></summary>`;
  return `<div class="elementor elementor-28728 elementor-location-single"><div class="product-item__accordion elementor-widget-n-accordion"><div class="e-n-accordion">
    <details id="e-n-accordion-item-2380" class="e-n-accordion-item">${sum(2380, 1, "Product Details")}
      <div role="region" aria-labelledby="e-n-accordion-item-2380" class="elementor-element elementor-element-df59cd7 accordion-item e-flex e-con-boxed e-con e-child" data-id="df59cd7"><div class="e-con-inner">${opts.pdText ? `<div class="elementor-element elementor-element-ab93e81 elementor-widget elementor-widget-text-editor" data-id="ab93e81"><p>${opts.pdText}</p></div>` : ""}</div></div></details>
    <details id="e-n-accordion-item-2381" class="e-n-accordion-item">${sum(2381, 2, "Care Instructions")}
      <div role="region" aria-labelledby="e-n-accordion-item-2381" class="elementor-element elementor-element-fb2429b accordion-item e-flex e-con-boxed e-con e-child" data-id="fb2429b"><div class="e-con-inner">${care ? `<div class="elementor-element elementor-element-2a031d6 elementor-widget elementor-widget-text-editor" data-id="2a031d6" data-widget_type="text-editor.default"><p>${care}</p></div><div class="elementor-element elementor-widget elementor-widget-button" data-id="5c8f407"><a href="#">Warranty</a></div>` : ""}</div></div></details>
    <details id="e-n-accordion-item-2384" class="e-n-accordion-item">${sum(2384, 3, "Dekton®")}
      <div role="region" aria-labelledby="e-n-accordion-item-2384" class="elementor-element elementor-element-08a6570 e-con-full e-flex e-con e-child" data-id="08a6570"><div class="elementor-widget elementor-widget-heading"><p class="elementor-heading-title">Dekton®</p></div></div></details>
  </div></div></div>`;
}

function runBridge(html: string, data: Record<string, string>) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { runScripts: "outside-only" });
  dom.window.eval(BRIDGE_JS.replace("var data=;", `var data=${JSON.stringify(data)};`));
  dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded"));
  return dom.window;
}

describe("v1.8.20 — version, flags, README", () => {
  it("ships 1.8.20 everywhere with add-ons live", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(CLIENT_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(php).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(php).toContain(`content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`);
    expect(php).toContain(`paginated v${EXPECTED_HUB_VERSION}`);
    expect(php).toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );");
    expect(php).toContain("define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );");
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`v${EXPECTED_HUB_VERSION} (airgap-a2-ux-polish):`);
  });

  it("every inline script this build touched compiles", () => {
    for (const [name, js] of Object.entries({ BRIDGE_JS, ENGINE_JS, DEKTON_JS, DUP_GUARD_JS, TRAY_JS, UX_JS, GUARD_JS })) {
      const src = js.replace("var data=;", "var data={};").replace("var HUB=;", "var HUB=[];");
      // eslint-disable-next-line no-new-func
      expect(() => new Function(src), name).not.toThrow();
    }
  });
});

describe("v1.8.18 — Care / Warranty / Product Details bridge", () => {
  const data = {
    materialsHtml: "<p>Hub materials &amp; care.</p>",
    warrantyHtml: "<p>5-Year CC Patio Structural Warranty on marine-grade powder-coated aluminum frames.</p>",
    detailsHtml: "<p>Handcrafted in Phoenix from marine-grade powder-coated aluminum.</p>",
    warrantyTitle: "Warranty",
  };

  it("PHP renders Hub copy once (no esc_html double-escape) and never hides Elementor containers", () => {
    expect(php).not.toMatch(/wpautop\( esc_html\( \$(materials|warranty)/);
    expect(phpFunction("ccpatio_hub_v1818_rich_text")).toContain("wp_kses_post( wpautop( $raw ) )");
    expect(php).not.toContain("data-ccpatio-replaced-care");
    expect(php).not.toContain("careChild.setAttribute('hidden'");
    expect(BRIDGE_JS).not.toMatch(/style\.display\s*=\s*["']none/);
    expect(BRIDGE_JS).not.toMatch(/setAttribute\(["']hidden/);
  });

  it("leaves non-empty native Care untouched, fills empty Product Details, clones a full Warranty item", () => {
    const w = runBridge(accordionHtml(), data);
    const d = w.document;
    const items = [...d.querySelectorAll("details.e-n-accordion-item")];
    expect(items).toHaveLength(4);
    const care = items[1]!;
    const careRegion = care.querySelector(":scope > .e-con") as HTMLElement;
    expect(careRegion.hasAttribute("hidden")).toBe(false);
    expect(careRegion.style.display).toBe("");
    expect(careRegion.textContent).toContain("Clean regularly with a soft cloth");
    expect(careRegion.textContent).not.toContain("Hub materials");
    expect(care.getAttribute("data-ccpatio-hub-care-native")).toBe("1");

    const pd = items[0]!.querySelector(":scope > .e-con > .e-con-inner") as HTMLElement;
    expect(pd.querySelector(".ccpatio-hub-details-content")?.textContent).toContain("Handcrafted in Phoenix");

    const warranty = items[2]!;
    expect(warranty.classList.contains("ccpatio-hub-warranty-accordion")).toBe(true);
    expect(warranty.classList.contains("ccpatio-hub-materials-warranty-accordion")).toBe(true);
    expect(warranty.hasAttribute("open")).toBe(false);
    expect(warranty.id).toMatch(/^e-n-accordion-item-ccpw\d+$/);
    expect(warranty.id).not.toBe(care.id);
    expect(warranty.hasAttribute("data-ccpatio-hub-care-native")).toBe(false);
    const sum = warranty.querySelector(":scope > summary")!;
    expect(sum.getAttribute("aria-controls")).toBe(warranty.id);
    expect(sum.getAttribute("aria-expanded")).toBe("false");
    expect(sum.querySelector(".e-n-accordion-item-title-text")!.textContent).toBe("Warranty");
    expect(sum.querySelector(".e-n-accordion-item-title-icon")).toBeTruthy();
    // Elementor's toggle reads `item.querySelector('.e-n-accordion-item > .e-con').offsetHeight` — must exist.
    const region = warranty.querySelector(".e-n-accordion-item > .e-con")!;
    expect(region).toBeTruthy();
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-labelledby")).toBe(warranty.id);
    expect(region.hasAttribute("data-id")).toBe(false);
    expect(region.querySelectorAll("[data-id]")).toHaveLength(0);
    expect(region.textContent).toContain("5-Year CC Patio Structural Warranty");
    expect(region.textContent).not.toContain("Clean regularly");
    expect(region.textContent).not.toContain("<p>");
    // Unique ids across the accordion.
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is idempotent and fills an empty Care panel inside its own container", () => {
    const w = runBridge(accordionHtml({ careText: "" }), data);
    w.eval(BRIDGE_JS.replace("var data=;", `var data=${JSON.stringify(data)};`));
    const d = w.document;
    expect(d.querySelectorAll(".ccpatio-hub-warranty-accordion")).toHaveLength(1);
    const care = d.querySelectorAll("details.e-n-accordion-item")[1]!;
    const inner = care.querySelector(":scope > .e-con > .e-con-inner")!;
    expect(inner.querySelector(".ccpatio-hub-care-content")?.textContent).toContain("Hub materials & care.");
    expect(care.hasAttribute("data-ccpatio-hub-care-native")).toBe(false);
  });

  it("does not touch a Product Details panel that already has copy", () => {
    const w = runBridge(accordionHtml({ pdText: "Built for lasting durability." }), data);
    const pd = w.document.querySelectorAll("details.e-n-accordion-item")[0]!;
    expect(pd.querySelector(".ccpatio-hub-details-content")).toBeNull();
    expect(pd.textContent).toContain("Built for lasting durability.");
  });

  it("warranty fallback covers CC Patio FIN-* only (never 3P-* / FIN-TJM-*)", () => {
    const fb = phpFunction("ccpatio_hub_v1818_warranty_fallback");
    expect(fb).toContain(
      "5-Year Structural Powder-Coated Aluminum Frame Warranty & 5-Year Sunbrella® Cushion / 25-Year Dekton® Surface Limited Warranty.",
    );
    expect(fb).toContain("0 !== strpos( $s, 'FIN-' )");
    expect(phpFunction("ccpatio_hub_v1818_is_third_party_sku")).toContain("0 === strpos( $s, 'FIN-TJM-' )");
    expect(phpFunction("ccpatio_hub_v1818_is_third_party_sku")).toContain("0 === strpos( $s, '3P-' )");
  });
});

describe("v1.8.18 — stale copy (client engine)", () => {
  function engineWindow(body: string) {
    const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: "outside-only" });
    dom.window.eval(ENGINE_JS);
    return dom.window as unknown as Window & {
      __ccpatioStaleCopy: { rewrite: (s: string) => string; sweep: (root: Element | null, o?: object) => number };
    };
  }

  it("rewrite() mirrors the operator rules", () => {
    const { rewrite } = engineWindow("").__ccpatioStaleCopy;
    expect(rewrite("the frame is constructed from American steel or aluminum, treated")).toBe(
      "the frame is constructed from marine-grade powder-coated aluminum, treated",
    );
    expect(rewrite("Aluminum or steel frames")).toBe("Marine-grade powder-coated aluminum frames");
    expect(rewrite("Steel | Aluminum")).toBe("Marine-Grade Powder-Coated Aluminum");
    expect(
      rewrite(
        "Built to last. For properties within fifteen miles of the ocean, we recommend aluminum. Backed by a 10-year structural warranty and a 5-year finish warranty.",
      ),
    ).toBe("Built to last. Backed by a 5-Year structural warranty and a 5-year finish warranty.");
    expect(rewrite("Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.").trim()).toBe("");
    expect(rewrite("Dekton tabletops carry a 25-year warranty.")).toBe("Dekton tabletops carry a 25-year warranty.");
    expect(rewrite("Dekton surfaces: 10-year manufacturer warranty.")).toBe("Dekton surfaces: 10-year manufacturer warranty.");
    expect(rewrite("A ten-year track record.")).toBe("A ten-year track record.");
    expect(rewrite("Stainless steel and aluminum hardware.")).toBe("Stainless steel and aluminum hardware.");
  });

  it("sweep() rewrites the template panels, hides emptied coastal elements, skips scripts", () => {
    const w = engineWindow(`<div class="elementor-location-single">
      <div class="elementor-widget elementor-widget-heading" id="coastal"><p class="elementor-heading-title">Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.</p></div>
      <div class="wapf-field-description" id="wapfdesc">Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.</div>
      <p id="panel">Every CC Patio frame is built from steel or aluminum. Backed by a 10-year structural warranty.</p>
      <script id="s">var t="steel or aluminum";</script>
    </div>`);
    expect(w.__ccpatioStaleCopy.sweep(null, { thirdParty: false })).toBeGreaterThanOrEqual(3);
    const d = w.document;
    expect((d.getElementById("coastal") as HTMLElement).style.display).toBe("none");
    expect((d.getElementById("wapfdesc") as HTMLElement).style.display).toBe("none");
    expect(d.getElementById("panel")!.textContent).toBe(
      "Every CC Patio frame is built from marine-grade powder-coated aluminum. Backed by a 5-Year structural warranty.",
    );
    expect(d.getElementById("s")!.textContent).toBe('var t="steel or aluminum";');
  });

  it("third-party pages keep product-owned copy (Product Details) but still clean template panels", () => {
    const w = engineWindow(`<div class="elementor-location-single">
      <details id="pd"><summary>Product Details</summary><div><p>Powder coated steel or aluminum base (manufacturer copy).</p></div></details>
      <details id="frames"><summary>Powder-Coated Frames</summary><div><p>Every CC Patio frame is built from steel or aluminum.</p></div></details>
    </div>`);
    w.__ccpatioStaleCopy.sweep(null, { thirdParty: true });
    expect(w.document.getElementById("pd")!.textContent).toContain("steel or aluminum base");
    expect(w.document.getElementById("frames")!.textContent).toContain("marine-grade powder-coated aluminum");
  });

  it("sanitizer + coastal suppression are ungated (no SKU / coastal-meta gate)", () => {
    const san = phpFunction("ccpatio_hub_fin_accordion_sanitizer_script");
    expect(san).not.toContain("strpos( $sku, 'FIN-' )");
    expect(san).toContain('id="ccpatio-fin-accordion-sanitizer"');
    const coastal = phpFunction("ccpatio_hub_coastal_elementor_suppression_assets");
    expect(coastal).not.toContain("_ccpatio_coastal_frame_note");
    expect(coastal).toContain(".elementor-element-31e9e4aa{display:none!important;}");
    expect(coastal).toContain("[data-ccpatio-stale-stripped]");
    expect(php).toContain("add_filter( 'elementor/frontend/the_content', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_v1818_stale_copy_content_filter', $a ); }, 20 );");
    expect(php).toContain("add_filter( 'the_content', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_v1818_stale_copy_content_filter', $a ); }, 20 );");
    expect(phpFunction("ccpatio_hub_v1818_stale_copy_content_filter")).toContain("ccpatio_hub_v1818_is_third_party_sku");
  });
});

describe("v1.8.18 — Optional Add-Ons", () => {
  it("renders no tray without visible rows, guards the pillow subtitle, forces Dekton on ADDON-DEKTON-SIDEARM", () => {
    const render = phpFunction("ccpatio_hub_render_storefront_addons");
    const filterIdx = render.indexOf("$visible_addons[ $sku ] = $a;");
    const emptyIdx = render.indexOf("if ( empty( $visible_addons ) ) {");
    const wrapperIdx = render.indexOf("echo '<div class=\"ccpatio-storefront-addons\"");
    expect(filterIdx).toBeGreaterThan(0);
    expect(emptyIdx).toBeGreaterThan(filterIdx);
    expect(wrapperIdx).toBeGreaterThan(emptyIdx);
    expect(render).toMatch(/\$is_per_arm && \$arm_count <= 0/);
    const subtitle = render.indexOf("Additional Throw Pillows — optional extra accent pillows");
    expect(render.lastIndexOf("if ( $has_throw_pillow_addon ) {", subtitle)).toBeGreaterThan(wrapperIdx);
    expect(phpFunction("ccpatio_hub_read_product_addons")).toContain("'ADDON-DEKTON-SIDEARM' === $sku");
    expect(render).toContain('data-texture-url="');
    expect(render).toContain('id="ccpatio-hub-dup-addon-guard"');
  });

  it("dup guard hides only legacy WAPF add-ons that duplicate a Hub row (and disables their inputs)", () => {
    const dom = new JSDOM(
      `<!doctype html><html><body><form class="cart">
        <div class="ccpatio-storefront-addons"></div>
        <div class="wapf-field-container wapf-field-checkboxes" id="addon"><div class="wapf-field-label">Add-on</div>
          <label class="wapf-checkbox" id="opt-arms"><input type="checkbox" data-wapf-label="Arms" checked />Arms</label>
          <label class="wapf-checkbox" id="opt-umb"><input type="checkbox" data-wapf-label="Umbrella Holder" />Umbrella Holder</label></div>
        <div class="wapf-field-container wapf-field-number" id="fly"><div class="wapf-field-label">Fly Tables quantity * (×$480.00)</div><input type="number" value="1" /></div>
        <div class="wapf-field-container wapf-field-number" id="umbqty"><div class="wapf-field-label">Umbrella Holder quantity *</div><input type="number" /></div>
        <div class="wapf-field-container wapf-field-radio" id="pillow"><div class="wapf-field-label">Pillow *</div><input type="radio" /></div>
        <div class="wapf-field-container wapf-field-image-swatch" id="frames"><div class="wapf-field-label">Powder-Coated Frames *</div><div class="wapf-swatch"></div></div>
      </form></body></html>`,
      { runScripts: "outside-only" },
    );
    const hub = [
      { sku: "FIN-ESY-MIS-ARMS", label: "Arms" },
      { sku: "FIN-OCN-TAB-34X12", label: "Fly Table" },
      { sku: "FIN-SQB-MIS-17X17", label: '17" × 17" Square Throw Pillow' },
    ];
    dom.window.eval(DUP_GUARD_JS.replace("var HUB=;", `var HUB=${JSON.stringify(hub)};`));
    dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded"));
    const d = dom.window.document;
    const shown = (id: string) => (d.getElementById(id) as HTMLElement).style.display !== "none";
    expect(shown("opt-arms")).toBe(false);
    expect((d.querySelector("#opt-arms input") as HTMLInputElement).checked).toBe(false);
    expect((d.querySelector("#opt-arms input") as HTMLInputElement).disabled).toBe(true);
    expect(shown("opt-umb")).toBe(true);
    expect(shown("addon")).toBe(true);
    expect(shown("fly")).toBe(false);
    expect(shown("umbqty")).toBe(true);
    expect(shown("pillow")).toBe(true);
    expect(shown("frames")).toBe(true);
  });

  it("accent pillow swatch dispatches the 2048px texture; UX polish applies it to the 3D pillows", async () => {
    const tex = V1818_FAB_ASSETS["FAB-CAN-NAV"]!.texture;
    const thumb = V1818_FAB_ASSETS["FAB-CAN-NAV"]!.thumb;
    const tray = `<div class="ccpatio-storefront-addons" data-arm-count="2">
      <div class="ccpatio-addon-row"><label><input type="checkbox" class="ccpatio-addon-cb" data-sku="FIN-SQB-MIS-17X17" data-throw-pillow="1" data-price="85" data-pricing-mode="flat" data-single-qty="0" /></label></div>
      <div class="ccpatio-pillow-fabric" id="ccpatio-pillow-fabric" hidden>
        <button type="button" class="ccpatio-pillow-mode-btn is-active" data-mode="match">Match</button>
        <button type="button" class="ccpatio-pillow-mode-btn" data-mode="accent">Accent</button>
        <input type="hidden" class="ccpatio-pillow-fabric-mode" value="match" /><input type="hidden" class="ccpatio-pillow-fabric-sku" value="" />
        <input type="hidden" class="ccpatio-pillow-fabric-label" value="" /><input type="hidden" class="ccpatio-pillow-fabric-tier" value="" />
        <div class="ccpatio-pillow-fabric-grids" hidden><button type="button" class="ccpatio-pillow-swatch" data-sku="FAB-CAN-NAV" data-label="Canvas Navy" data-tier="Sunbrella" data-swatch-url="${thumb}" data-texture-url="${tex}"><img src="${thumb}" /></button></div>
        <p class="ccpatio-pillow-fabric-selected"></p><p class="ccpatio-pillow-fabric-error" hidden></p>
      </div><p class="ccpatio-addons-subtotal" data-base="1000"></p></div>`;
    const dom = new JSDOM(
      `<!doctype html><html><body class="postid-27687"><div class="woocommerce-product-gallery w3d-viewer-active"><div class="w3d-viewer--product-gallery" data-w3d-config="{}"></div></div>
       <form class="cart">${tray}<script>${TRAY_JS}</script></form></body></html>`,
      { runScripts: "dangerously", pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-corner-chaise/" },
    );
    const w = dom.window as unknown as Window & typeof globalThis & {
      W3DViewer: unknown;
      Event: typeof Event;
    };
    const events: Array<Record<string, unknown>> = [];
    w.document.addEventListener("ccpatio:pillow-fabric", (ev) => events.push((ev as CustomEvent).detail));
    const calls: Array<{ url: string; target: string }> = [];
    w.W3DViewer = {
      applySwatchTexture: (_v: unknown, url: string, target: string) => {
        calls.push({ url, target });
        return true;
      },
      selectMaterialTarget: () => true,
      boot: () => null,
    };
    (w as unknown as { eval: (s: string) => void }).eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    const d = w.document;
    const cb = d.querySelector(".ccpatio-addon-cb") as HTMLInputElement;
    cb.checked = true;
    cb.dispatchEvent(new w.Event("change", { bubbles: true }));
    (d.querySelector('.ccpatio-pillow-mode-btn[data-mode="accent"]') as HTMLElement).click();
    (d.querySelector(".ccpatio-pillow-swatch") as HTMLElement).click();
    await sleep(1400);
    const accent = events.filter((e) => e.mode === "accent");
    expect(accent.length).toBeGreaterThan(0);
    expect(accent.at(-1)!.textureUrl).toBe(tex);
    expect(calls.some((c) => c.target === "pillows" && c.url === tex)).toBe(true);
    expect(calls.some((c) => c.url === thumb)).toBe(false);
    dom.window.close();
  });
});

describe("v1.8.18 — dektonRoots scoped to form.cart / .wapf-wrapper", () => {
  it("never hides the Dekton® accordion item; hides only theme Dekton fields inside the cart form", () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="product-item__accordion"><details class="e-n-accordion-item" id="acc"><summary><span>Dekton®</span></summary><div class="e-con"><p>Dekton tabletops.</p></div></details></div>
        <div class="acf-field" id="outside"><label>Dekton</label></div>
        <form class="cart">
          <div class="wapf-wrapper"><div class="wapf-field-container" id="wapf"><div class="wapf-field-label">Dekton *</div><div class="wapf-swatch"><input type="radio" required /></div></div></div>
          <div class="acf-field" id="theme"><label>Dekton *</label><select required><option value="">-</option></select></div>
          <div class="ccpatio-conditional-dekton" data-base-required="0"></div><script>${DEKTON_JS}</script>
        </form></body></html>`,
      { runScripts: "dangerously" },
    );
    const d = dom.window.document;
    expect((d.getElementById("acc") as HTMLElement).style.display).toBe("");
    expect((d.getElementById("outside") as HTMLElement).style.display).toBe("");
    expect((d.getElementById("wapf") as HTMLElement).style.display).toBe("");
    expect((d.querySelector("#wapf input") as HTMLInputElement).required).toBe(true);
    expect((d.getElementById("theme") as HTMLElement).style.display).toBe("none");
    expect((d.querySelector("#theme select") as HTMLSelectElement).required).toBe(false);
    dom.window.close();
  });
});

describe("v1.8.18 — universal camera minDistance clamp", () => {
  it("raises OrbitControls.minDistance to 1.12 × max half-extent on w3d-model-loaded and pushes the camera out", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body class="postid-27687"><div class="woocommerce-product-gallery w3d-viewer-active"><div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div></div><form class="cart"></form></body></html>`,
      { runScripts: "outside-only", pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-corner-chaise/" },
    );
    const w = dom.window as unknown as Window & typeof globalThis & {
      W3DViewer: unknown;
      eval: (s: string) => void;
      Event: typeof Event;
      CustomEvent: typeof CustomEvent;
    };
    type V = { x: number; y: number; z: number };
    const box = (min: V, max: V) => ({
      min: { ...min },
      max: { ...max },
      clone() {
        return box(this.min, this.max);
      },
      applyMatrix4() {
        return this;
      },
      union(b: { min: V; max: V }) {
        this.min = { x: Math.min(this.min.x, b.min.x), y: Math.min(this.min.y, b.min.y), z: Math.min(this.min.z, b.min.z) };
        this.max = { x: Math.max(this.max.x, b.max.x), y: Math.max(this.max.y, b.max.y), z: Math.max(this.max.z, b.max.z) };
        return this;
      },
    });
    // Corner chaise footprint 84" × 31" × 34" split across two meshes.
    const meshes = [
      { isMesh: true, matrixWorld: {}, geometry: { boundingBox: box({ x: -42, y: 0, z: -17 }, { x: 10, y: 31, z: 17 }) } },
      { isMesh: true, matrixWorld: {}, geometry: { boundingBox: box({ x: 5, y: 0, z: -17 }, { x: 42, y: 20, z: 17 }) } },
    ];
    const controls = { minDistance: 26.2, maxDistance: 900, target: { x: 0, y: 15.5, z: 0 }, updates: 0, update() { this.updates++; } };
    const camera = { position: { x: 0, y: 15.5, z: 20, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } } };
    const inst = { model: { updateMatrixWorld() {}, traverse(fn: (o: unknown) => void) { meshes.forEach(fn); } }, controls, camera };
    w.W3DViewer = { boot: () => inst, applySwatchTexture: () => true };
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    const viewer = w.document.querySelector(".w3d-viewer--product-gallery")!;
    viewer.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(40);
    const rTarget = Math.hypot(42, 15.5, 17);
    const safeNear = Math.max(rTarget * 0.0025, 0.005);
    const expectedFloor = Math.max(1.18 * rTarget + 2 * safeNear, 1.12 * 42);
    expect(controls.minDistance).toBeCloseTo(expectedFloor, 5);
    const p = camera.position;
    const dist = Math.hypot(p.x - controls.target.x, p.y - controls.target.y, p.z - controls.target.z);
    expect(dist).toBeGreaterThanOrEqual(controls.minDistance - 1e-6);
    expect(controls.updates).toBeGreaterThan(0);
    expect(Number(viewer.getAttribute("data-cc-min-distance"))).toBeCloseTo(expectedFloor, 3);
    expect(Number(viewer.getAttribute("data-cc-max-half-extent"))).toBeCloseTo(42, 3);
    // Never lowers an already-larger PrimeView minimum.
    controls.minDistance = 120;
    viewer.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(40);
    expect(controls.minDistance).toBe(120);
    dom.window.close();
  });

  it("UX polish boots once even when its script lands on the page twice", () => {
    const dom = new JSDOM(`<!doctype html><html><body class="postid-27687"><form class="cart"></form></body></html>`, {
      runScripts: "outside-only",
      pretendToBeVisual: true,
      url: "https://www.ccpatio.com/product/bravada-corner-chaise/",
    });
    const w = dom.window as unknown as Window & typeof globalThis & {
      eval: (s: string) => void;
      Event: typeof Event;
    };
    let pillowListeners = 0;
    const add = w.document.addEventListener.bind(w.document);
    w.document.addEventListener = ((type: string, ...rest: unknown[]) => {
      if (type === "ccpatio:pillow-fabric") pillowListeners++;
      return (add as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof w.document.addEventListener;
    w.eval(UX_JS);
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    expect((w as unknown as { __ccpatioUxPolish: string }).__ccpatioUxPolish).toBe(`${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}`);
    expect(pillowListeners).toBe(1);
    dom.window.close();
  });

  it("never boots a viewer the shopper has not opened", () => {
    expect(UX_JS).toContain('if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!viewer.classList.contains("is-loaded"))return false;');
  });
});

describe("v1.8.18 — content-addressed FAB textures, 512px chips, Dekton/Frame aliases", () => {
  it("embeds 20 content-addressed texture + thumb URLs and Cabana Classic at 6.81in", () => {
    expect(Object.keys(V1818_FAB_ASSET_SHA8)).toHaveLength(20);
    for (const [sku, [tex, thumb]] of Object.entries(V1818_FAB_ASSET_SHA8)) {
      expect(V1818_FAB_ASSETS[sku]).toEqual({
        texture: `${SUPA}/${sku}/texture-2048-${tex}.jpg`,
        thumb: `${SUPA}/${sku}/swatch-512-${thumb}.jpg`,
      });
      expect(php).toContain(V1818_FAB_ASSETS[sku]!.texture);
      expect(php).toContain(V1818_FAB_ASSETS[sku]!.thumb);
    }
    expect(php).not.toMatch(/texture-2048\.jpg\?v=/);
    expect(GUARD_JS).toContain('"FAB-CAB-CLA":6.81');
    expect(V1818_FAB_ASSET_SHA8["FAB-CAB-CLA"]![0]).toBe("9ed4df5d");
  });

  it("swaps FAB chips to swatch-512-{sha8}.jpg (crossOrigin, no srcset) and aliases SketchUp materials", () => {
    const WP = "https://www.ccpatio.com/wp-content/uploads/2026/12";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="w3d-viewer w3d-viewer--product-gallery" data-w3d-config="{}" data-w3d-booted="yes"></div>
        <form class="cart">
          <div class="wapf-swatch wapf-swatch--image" id="nec"><label><input type="radio" data-wapf-label="Ritsy Nectar" /><div class="apf-pick-box"><img src="${WP}/swatch-512-10.jpg" srcset="${WP}/swatch-512-10.jpg 512w, ${WP}/swatch-512-10-100x100.jpg 100w" sizes="(max-width: 512px) 100vw, 512px" /></div></label></div>
          <div class="wapf-swatch wapf-swatch--image" id="bone"><label><input type="radio" data-wapf-label="Bone" /><div class="apf-pick-box"><img src="${WP}/PWD-BONE-bone-6d70fc92-512.jpg" srcset="${WP}/a.jpg 512w" /></div></label></div>
        </form></body></html>`,
      { runScripts: "outside-only", pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-coffee-table/" },
    );
    const w = dom.window as unknown as Window & { W3DViewer: unknown; eval: (s: string) => void };
    const inst = {
      materialTargets: { cushion: "", frame: "", pillows: "", top: "" } as Record<string, string>,
      materialIndex: new Map([
        ["_Carrera_Marble_14", []],
        ["_Color_M06_4", []],
      ]),
    };
    const applied: Array<{ url: string; target: string; resolved: string }> = [];
    w.W3DViewer = {
      boot: () => inst,
      applySwatchTexture: (_v: unknown, url: string, target: string) => {
        applied.push({ url, target, resolved: inst.materialTargets[target] ?? "" });
        return true;
      },
    };
    w.eval(GUARD_JS);
    const d = w.document;
    const nec = d.querySelector("#nec img") as HTMLImageElement;
    expect(nec.getAttribute("src")).toBe(V1818_FAB_ASSETS["FAB-RIT-NEC"]!.thumb);
    expect(nec.crossOrigin).toBe("anonymous");
    expect(nec.hasAttribute("srcset")).toBe(false);
    expect(nec.hasAttribute("sizes")).toBe(false);
    expect(d.querySelector("#nec")!.getAttribute("data-zoom-url")).toBe(V1818_FAB_ASSETS["FAB-RIT-NEC"]!.texture);
    const bone = d.querySelector("#bone img") as HTMLImageElement;
    expect(bone.getAttribute("src")).toBe(`${WP}/PWD-BONE-bone-6d70fc92-512.jpg`);
    expect(bone.hasAttribute("srcset")).toBe(true);

    const viewer = d.querySelector("[data-w3d-config]")!;
    const W = w.W3DViewer as { applySwatchTexture: (v: Element, u: string, t: string) => boolean };
    W.applySwatchTexture(viewer, `${WP}/texture-2048-17.jpg`, "cushion");
    W.applySwatchTexture(viewer, `${WP}/PWD-BONE-bone-6d70fc92-2048.jpg`, "frame");
    expect(applied[0]).toMatchObject({ target: "cushion", resolved: "_Carrera_Marble_14" });
    expect(applied[1]).toMatchObject({ target: "frame", resolved: "_Color_M06_4" });
    dom.window.close();
  });
});

describe("v1.8.18 — _w3d_* self-heal contract", () => {
  it("is option-guarded, single-writer, backs up first, and writes only _w3d_* keys for 3 posts", () => {
    const heal = phpFunction("ccpatio_hub_v1818_w3d_self_heal");
    expect(heal).toContain("false !== get_option( 'ccpatio_v1818_w3d_restore_v1', false )");
    expect(heal).toContain("add_option( 'ccpatio_v1818_w3d_restore_lock_v1'");
    expect(heal.indexOf("'ccpatio_v1818_w3d_restore_backup_v1'")).toBeLessThan(heal.indexOf("update_post_meta("));
    expect(heal).toContain("if ( 0 !== strpos( (string) $key, '_w3d_' ) ) {");
    expect(heal).not.toMatch(/_stock_status|_price|_regular_price|set_stock|wp_update_post|wc_update_product/);
    const plan = phpFunction("ccpatio_hub_v1818_w3d_restore_plan");
    for (const id of [30777, 27660, 30852]) expect(plan).toContain(`${id} => array(`);
    for (const id of [30390, 30438, 28191, 28335]) expect(plan).not.toContain(`${id} =>`);
    expect(plan).toContain("'_w3d_model_url'            => $uploads . '43-Dining-bench-w-no-arms-72-x-22-1.obj'");
    expect(plan).toContain("'_w3d_swatch_material'      => '_Carrera_Marble_14'");
    expect(plan).toContain("'_w3d_frame_material'       => '_Color_M06_4'");
    expect(plan).toContain("$uploads = 'https://www.ccpatio.com/wp-content/uploads/2026/05/';");
    expect(php).toContain("add_action( 'init', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1818_w3d_self_heal' ); }, 30 );");
  });
});

describe("v1.8.18 — governance hygiene", () => {
  it("swatch-cv test writes the Cabana synth to os.tmpdir(), never into staging", () => {
    const test = readFileSync(join(process.cwd(), "tests", "swatch-cv-quality-and-lightbox.test.ts"), "utf8");
    expect(test).toContain('synthesizeCabanaClassic("FAB-CAB-CLA", { outRoot })');
    expect(test).toContain("os.tmpdir()");
    const lib = readFileSync(join(process.cwd(), "scripts", "ops", "lib", "swatch-cv-pipeline.ts"), "utf8");
    expect(lib).toContain('const textureDir = opts.outRoot ? path.join(opts.outRoot, "textures") : TEXTURE_DIR;');
  });

  it("fabric sync uploads content-addressed objects and proves bytes with a full GET + SHA-256", () => {
    const sync = readFileSync(join(process.cwd(), "scripts", "ops", "sync-seamless-hub-fabrics-v1817.ts"), "utf8");
    expect(sync).toContain("return `finishes/${sku}/texture-2048-${textureSha256.slice(0, 8)}.jpg`;");
    expect(sync).toContain("return `finishes/${sku}/swatch-512-${thumbSha256.slice(0, 8)}.jpg`;");
    expect(sync).toContain("`finishes/${p.sku}/texture-2048.jpg`");
    expect(sync).toContain('cache: "no-store"');
    expect(sync).toContain("sha === expectedSha256");
    expect(sync).not.toContain('method: "HEAD"');
  });

  it("v1.8.18 ZIP writer asserts add-ons ON and leaves the v1.8.17 writer frozen", () => {
    const w18 = readFileSync(join(process.cwd(), "scripts", "ops", "write-hub-shipping-v1818-zip.ts"), "utf8");
    expect(w18).toContain(`["define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );"`);
    expect(w18).toContain('join(process.cwd(), "reports", "hub-shipping-v1818")');
    const w15 = readFileSync(join(process.cwd(), "scripts", "ops", "write-hub-shipping-v1815-zip.ts"), "utf8");
    expect(w15).toContain('hubShippingPluginVersion !== "1.8.17"');
  });
});

/* ------------------------------------------------------------------ */
/* Real PHP (CCPATIO_PHP_BIN)                                          */
/* ------------------------------------------------------------------ */

const phpDescribe = PHP_BIN ? describe : describe.skip;

phpDescribe("v1.8.18 — real PHP runtime (plugin-php-harness-v1818)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ccpatio-v1818-php-"));
  const pluginPath = join(dir, "ccpatio-hub-shipping.php");
  writeFileSync(pluginPath, php, "utf8");
  const rows = (list: Array<Record<string, unknown>>) => JSON.stringify(list);
  const pillow = { addonSku: "FIN-LMB-MIS-12X22", label: 'Small Lumbar Pillow (12" × 22")', priceDelta: 80, unitPrice: 80, pricingMode: "flat" };
  const products = [
    {
      id: 501, slug: "armless", name: "Bravada Armless Sofa", sku: "FIN-BRV-ARM-SOF-34X34-PARENT", type: "variable", price: "2355",
      short_description: "", description: "",
      meta: {
        _ccpatio_addons_json: rows([{ addonSku: "FIN-OCN-TAB-34X12", label: "Fly Table", priceDelta: 500, unitPrice: 500, pricingMode: "flat" }]),
        _ccpatio_materials_care: "<p>Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round living. Rinse frames with mild soap and fresh water; clean Sunbrella cushions with warm water.</p>",
        _ccpatio_warranty: "",
      },
    },
    {
      id: 502, slug: "armless-ironwood", name: "Armless", sku: "FIN-BRV-ARM-SOF-34X34-PARENT", type: "variable", price: "2355",
      short_description: "", description: "",
      meta: { _ccpatio_addons_json: rows([{ addonSku: "FIN-ESY-MIS-ADDIRONWOOD", label: "Ironwood Accents", priceDelta: 100, unitPrice: 100, pricingMode: "per_arm" }]) },
    },
    {
      id: 9449, slug: "bravada-club-chair", name: "Bravada Club Chair", sku: "FIN-BRV-CLB-CHA-34X34", type: "simple", price: "2015",
      short_description: "", description: "",
      meta: {
        _ccpatio_addons_json: rows([
          { addonSku: "ADDON-IRONWOOD-UPGRADE", label: "Ironwood Frame Upgrade", priceDelta: 200, unitPrice: 200, pricingMode: "flat" },
          { addonSku: "ADDON-DEKTON-SIDEARM", label: "Dekton Sidearm Upgrade", priceDelta: 300, unitPrice: 300, pricingMode: "flat", requiresDektonFinish: false },
          pillow,
        ]),
        _ccpatio_warranty: "5-Year CC Patio Structural Warranty on marine-grade powder-coated aluminum frames against structural weld and manufacturing defects.",
        _ccpatio_materials_care: "<p>Built for lasting durability in Phoenix, Arizona.</p>",
      },
    },
    {
      id: 503, slug: "lido", name: "Lido", sku: "FIN-TJM-UMB", type: "simple", price: "900",
      short_description: "", description: "",
      meta: { _ccpatio_warranty: "", _ccpatio_materials_care: "<p>Powder coated steel or aluminum pole (manufacturer copy).</p>" },
    },
    {
      id: 504, slug: "sofa", name: "Sofa", sku: "FIN-BRV-SOF-72X34-PARENT", type: "variable", price: "4015",
      short_description: "", description: "", meta: {},
    },
    {
      id: 505, slug: "ripple", name: "Ripple", sku: "FIN-TJM-TAB", type: "simple", price: "1500",
      short_description: "", description: "", meta: {},
    },
  ];
  const productsPath = join(dir, "products.json");
  writeFileSync(productsPath, JSON.stringify({ products }), "utf8");
  const harness = (mode: string, extra: string[] = [], file = productsPath) => {
    const out = join(dir, `out-${mode}-${Math.random().toString(36).slice(2)}.json`);
    execFileSync(PHP_BIN!, [HARNESS, `--plugin=${pluginPath}`, `--products=${file}`, `--out=${out}`, `--mode=${mode}`, ...extra], {
      encoding: "utf8",
      timeout: 60_000,
    });
    return JSON.parse(readFileSync(out, "utf8"));
  };
  const hookHtml = (p: { before_atc: Array<{ fn: string; html: string }>; wp_footer: Array<{ fn: string; html: string }> }, fn: string) =>
    [...p.before_atc, ...p.wp_footer].filter((c) => c.fn === fn).map((c) => c.html).join("");

  it("php -l: generated plugin has no syntax errors", () => {
    const lint = execFileSync(PHP_BIN!, ["-l", pluginPath], { encoding: "utf8" });
    expect(lint).toMatch(/No syntax errors detected/);
  });

  it("renders the add-on tray per the operator rules", () => {
    const r = harness("render", ["--ids=501,502,9449,504"]);
    expect(r.errors).toEqual([]);
    const byId = Object.fromEntries(r.products.map((p: { id: number }) => [p.id, p]));
    const armless = hookHtml(byId[501], "ccpatio_hub_render_storefront_addons");
    expect(armless).toContain('class="ccpatio-storefront-addons"');
    expect(armless).toContain('data-sku="FIN-OCN-TAB-34X12"');
    expect(armless).not.toContain("Additional Throw Pillows");
    expect(hookHtml(byId[502], "ccpatio_hub_render_storefront_addons")).toBe("");
    const club = hookHtml(byId[9449], "ccpatio_hub_render_storefront_addons");
    expect(club).toMatch(/data-sku="ADDON-DEKTON-SIDEARM"[^>]*data-requires-dekton="1"/);
    expect(club).toContain('class="ccpatio-addon-dekton" data-addon-sku="ADDON-DEKTON-SIDEARM"');
    expect(club).toContain("Additional Throw Pillows");
    expect(club).toContain('id="ccpatio-hub-dup-addon-guard"');
    expect(hookHtml(byId[504], "ccpatio_hub_render_storefront_addons")).toBe("");
  });

  it("UX polish prints on every swatch-guard pass (no PHP one-shot a discarded wp_footer pass could trip)", () => {
    const r = harness("render", ["--ids=504,504"]);
    expect(r.errors).toEqual([]);
    const passes = r.products.map((p: { before_atc: Array<{ fn: string; html: string }>; wp_footer: Array<{ fn: string; html: string }> }) =>
      hookHtml(p, "ccpatio_hub_legacy_w3d_swatch_guard"),
    );
    expect(passes).toHaveLength(2);
    for (const html of passes) {
      expect(html).toContain('id="ccpatio-legacy-w3d-swatch-guard"');
      expect(html).toContain('id="ccpatio-v1816-ux-polish-css"');
      expect(html).toContain('id="ccpatio-v1816-ux-polish"');
    }
  });

  it("bridge payload: house warranty fallback for FIN-*, none for FIN-TJM-*, single-escaped Hub copy", () => {
    const r = harness("render", ["--ids=501,503"]);
    const byId = Object.fromEntries(r.products.map((p: { id: number }) => [p.id, p]));
    const payload = (id: number) => {
      const html = hookHtml(byId[id], "ccpatio_hub_elementor_details_materials_warranty_bridge");
      return JSON.parse(html.match(/var data=(\{.*?\});function txt/)![1]!);
    };
    const a = payload(501);
    expect(a.warrantyHtml).toContain("5-Year Structural Powder-Coated Aluminum Frame Warranty &amp; 5-Year Sunbrella® Cushion / 25-Year Dekton® Surface Limited Warranty.");
    expect(a.materialsHtml).toContain("<p>Handcrafted in Phoenix");
    expect(a.materialsHtml).not.toContain("&lt;p&gt;");
    expect(a.detailsHtml).toContain("Handcrafted in Phoenix from marine-grade powder-coated aluminum");
    expect(a.detailsHtml).not.toContain("Rinse frames");
    const tjm = payload(503);
    expect(tjm.warrantyHtml).toBe("");
    expect(tjm.materialsHtml).toContain("steel or aluminum pole");
  });

  it("server-side filter: rewrites only text, hides emptied coastal elements, skips third-party pages", () => {
    const html = (body: string) =>
      `<html><head><title>x</title></head><body><div class="elementor elementor-28728 elementor-location-single">${body}</div><div class="elementor elementor-location-footer"><p>Footer 10-year warranty</p></div></body></html>`;
    const body = `<div class="elementor-widget elementor-widget-heading"><p class="elementor-heading-title elementor-size-default">Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.</p></div>
<div class="elementor-widget elementor-widget-heading"><p class="elementor-heading-title elementor-size-default">Steel | Aluminum</p></div>
<div class="elementor-widget elementor-widget-heading"><p class="elementor-heading-title elementor-size-default">Every CC Patio frame is built from steel or aluminum and finished with a weather-resistant powder coat designed to withstand seasons of sun, heat, and heavy use. For properties within fifteen miles of the ocean, we recommend upgrading to aluminum frames for added corrosion resistance. Backed by a 10-year structural warranty and a 5-year finish warranty.</p></div>
<div class="elementor-widget elementor-widget-text-editor"><p>Built for lasting durability in Phoenix, Arizona, the frame is constructed from American steel or aluminum, treated with a zinc-gel epoxy primer.</p></div>
<div class="elementor-widget elementor-widget-heading"><p class="elementor-heading-title">Our tabletops are crafted from Dekton, backed by a 25-year warranty.</p></div>
<div class="wapf-field-description">Aluminum frame recommended for humid climates, or properties situated within 15 miles of the Coast.</div>
<script>var x={"d":"steel or aluminum within 15 miles of the Coast."};</script>
<div data-note="steel or aluminum"><p>Stainless steel and aluminum hardware.</p></div>`;
    writeFileSync(join(dir, "504.html"), html(body), "utf8");
    writeFileSync(join(dir, "505.html"), html(body), "utf8");
    const r = harness("filter", [`--html-dir=${dir}`, "--ids=504,505"]);
    expect(r.errors).toEqual([]);
    const out = readFileSync(join(dir, "504.filtered.html"), "utf8");
    expect(out).toContain('<p class="elementor-heading-title elementor-size-default" hidden data-ccpatio-stale-stripped="1"></p>');
    expect(out).toContain(">Marine-Grade Powder-Coated Aluminum<");
    expect(out).toContain(
      "Every CC Patio frame is built from marine-grade powder-coated aluminum and finished with a weather-resistant powder coat designed to withstand seasons of sun, heat, and heavy use. Backed by a 5-Year structural warranty and a 5-year finish warranty.",
    );
    expect(out).toContain("the frame is constructed from marine-grade powder-coated aluminum, treated with a zinc-gel epoxy primer.");
    expect(out).toContain("Our tabletops are crafted from Dekton, backed by a 25-year warranty.");
    expect(out).toContain('<div class="wapf-field-description" hidden data-ccpatio-stale-stripped="1"></div>');
    expect(out).toContain('<script>var x={"d":"steel or aluminum within 15 miles of the Coast."};</script>');
    expect(out).toContain('<div data-note="steel or aluminum"><p>Stainless steel and aluminum hardware.</p></div>');
    expect(out).toContain("<p>Footer 10-year warranty</p>");
    expect(out).not.toMatch(/fifteen miles|American steel/);
    const tp = readFileSync(join(dir, "505.filtered.html"), "utf8");
    expect(tp).toBe(html(body));
  });

  it("self-heal: backup before writes, _w3d_* only, idempotent, SKU-guarded", () => {
    const heal = [
      { id: 30777, slug: "dining-bench", name: "Dining Bench", sku: "FIN-WFT-DIN-BCH-72X22-PARENT", type: "variable", price: "1", meta: { _w3d_enabled: "no", _w3d_model_url: "", _w3d_top_material: "", _w3d_camera_position: "-1.4604,0.4722,2.0573", _stock_status: "instock" } },
      { id: 27660, slug: "bravada-armless-sofa", name: "Armless", sku: "FIN-BRV-ARM-SOF-34X34-PARENT", type: "variable", price: "1", meta: { _w3d_enabled: "no", _w3d_model_url: "https://www.ccpatio.com/wp-content/uploads/2026/05/5-BRAVADA-armless-sofa-72-1.obj", _w3d_base_materials: '{\n    "_Color_M06_4": {"color": "#545557"}, "_Color_M06_5": {"color": "#000"}, "Frame": {"color": "#545557"}, "Cushion": {"color": "#8F8E85"}, "Pillow": {"color": "#545557"}, "Clip": {"color": "#545557"}\n}' } },
      { id: 30852, slug: "bravada-coffee-table", name: "Coffee", sku: "FIN-BRV-COF-TAB-28X42-PARENT", type: "variable", price: "1", meta: { _w3d_enabled: "no", _w3d_top_material: "_Carrera_Marble_14", _w3d_frame_material: "_Color_M06_4" } },
    ];
    const healPath = join(dir, "heal.json");
    writeFileSync(healPath, JSON.stringify({ products: heal }), "utf8");
    const r = harness("selfheal", [], healPath);
    expect(r.errors).toEqual([]);
    const writes: Array<{ id: number; key: string; value: string }> = r.first.writes;
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((w) => w.key.startsWith("_w3d_"))).toBe(true);
    expect(writes.some((w) => w.id === 27660 && w.key === "_w3d_base_materials")).toBe(false);
    expect(r.meta["30777"]._w3d_model_url).toBe("https://www.ccpatio.com/wp-content/uploads/2026/05/43-Dining-bench-w-no-arms-72-x-22-1.obj");
    expect(r.meta["30777"]._w3d_enabled).toBe("yes");
    expect(r.meta["27660"]._w3d_enabled).toBe("yes");
    expect(r.meta["30852"]._w3d_swatch_material).toBe("_Carrera_Marble_14");
    expect(r.meta["30852"]._w3d_top_material).toBe("");
    const backup = JSON.parse(r.first.options.ccpatio_v1818_w3d_restore_backup_v1);
    expect(backup.products["30777"].w3d._w3d_camera_position).toEqual(["-1.4604,0.4722,2.0573"]);
    expect(r.first.options.ccpatio_v1818_w3d_restore_v1.applied["27660"]).toEqual(
      expect.arrayContaining(["_w3d_enabled"]),
    );
    expect(r.second.writes).toEqual([]);

    const mismatch = heal.map((p) => (p.id === 30852 ? { ...p, sku: "FIN-SOMETHING-ELSE" } : p));
    const mismatchPath = join(dir, "heal-mismatch.json");
    writeFileSync(mismatchPath, JSON.stringify({ products: mismatch }), "utf8");
    const r2 = harness("selfheal", [], mismatchPath);
    expect(r2.first.options.ccpatio_v1818_w3d_restore_v1.skipped["30852"]).toBe("sku_mismatch:FIN-SOMETHING-ELSE");
    expect(r2.first.writes.some((w: { id: number }) => w.id === 30852)).toBe(false);
  });
});
