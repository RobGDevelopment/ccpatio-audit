/**
 * v1.8.18 UX polish — real JSDOM behavioral execution + PHP render-path proof.
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { execSync } from "node:child_process";
import { writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION, EXPECTED_BUILD } from "./helpers/expected-hub-version";

function unquotePhpSingle(lit: string): string {
  const inner = lit.slice(1, -1);
  return inner.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

/**
 * `w3dMetaOn` (v1.8.19-rc2): emulate the `var CC_W3D_META_ON=<0|1>;` statement PHP prints right after PID from
 * the raw `_w3d_enabled` postmeta. Omitted = the statement is absent, as in the bare PHP string literals.
 */
function extractUxJs(php: string, pid: number, w3dMetaOn?: boolean): string {
  const startNeedle =
    `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
  const i = php.indexOf(startNeedle);
  if (i < 0) throw new Error("missing ux polish script echo");
  const endNeedle = "})();</script>";
  const end = php.indexOf(endNeedle, i);
  if (end < 0) throw new Error("missing ux polish script end");
  let endAt = end + endNeedle.length;
  if (php[endAt] === "'") endAt += 1;
  const chunk = php.slice(i, endAt);
  const parts: string[] = [];
  const re = /'(?:\\.|[^'\\])*'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk))) {
    parts.push(unquotePhpSingle(m[0]));
  }
  let raw = parts.join("");
  raw = raw.replace(/var PID=;/, `var PID=${pid};`);
  raw = raw.replace(/var PID=\d+;/, `var PID=${pid};`);
  if (w3dMetaOn !== undefined) {
    raw = raw.replace(/var PID=\d+;/, (m) => `${m}var CC_W3D_META_ON=${w3dMetaOn ? 1 : 0};`);
  }
  const body = raw
    .replace(/^<script[^>]*>/i, "")
    .replace(/<\/script>[\s\S]*$/i, "")
    .trim();
  if (!/^\(function\(\)\{/.test(body) && !/^window\.__ccpatioUxPolish/.test(body)) {
    throw new Error("UX JS missing IIFE/boot wrapper: " + body.slice(0, 80));
  }
  return body;
}

function mountAndRun(html: string, pid: number, php: string) {
  const dom = new JSDOM(html, {
    url: `https://www.ccpatio.com/product/test/?p=${pid}`,
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  // JSDOM default rects are 0×0 — stub visible layout for gallery survival tests.
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const hidden =
      this.style?.display === "none" ||
      this.getAttribute?.("data-cc-v1815-hidden-dup") === "1";
    if (hidden) return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, toJSON() {} };
    if (this.classList?.contains("woocommerce-product-gallery")) {
      return { x: 0, y: 0, width: 360, height: 420, top: 0, left: 0, bottom: 420, right: 360, toJSON() {} };
    }
    if (this.classList?.contains("w3d-gallery-thumb") || this.tagName === "IMG") {
      return { x: 0, y: 0, width: 104, height: 104, top: 0, left: 0, bottom: 104, right: 104, toJSON() {} };
    }
    if (this.classList?.contains("cc-v1816-view-3d-btn")) {
      return { x: 200, y: 300, width: 120, height: 40, top: 300, left: 200, bottom: 340, right: 320, toJSON() {} };
    }
    return { x: 0, y: 0, width: 120, height: 40, top: 0, left: 0, bottom: 40, right: 120, toJSON() {} };
  };
  const js = extractUxJs(php, pid);
  window.eval(js);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  window.dispatchEvent(new window.Event("load"));
  return { window, document: window.document };
}

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "verify-secret",
});

describe("plugin v1.8.18 UX polish — behavioral JSDOM", () => {
  it("syntax-checks extracted UX IIFE via new Function", () => {
    const js = extractUxJs(php, 27650);
    expect(js).toContain(`window.__ccpatioUxPolish="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`);
    expect(js).toContain("isVisibleBox");
    expect(js).toContain("ensureView3dPill");
    expect(js).not.toContain("dedupeExtraGalleries");
    expect(js).toContain("cleanVariationLabel");
    expect(js).toContain("killMediaMo");
    expect(js).not.toContain("observe(document.body");
    // eslint-disable-next-line no-new-func
    expect(() => new Function(js)).not.toThrow();
  });

  it("#27650: Starting at $4,015.00 — select Configuration (never $0.00 / select Select)", () => {
    const html = `<!doctype html><html><body class="postid-27650">
      <header class="elementor-location-header"><div class="widget_shopping_cart"><span class="amount">$0.00</span></div></header>
      <div class="elementor-widget-woocommerce-product-price"><p class="price"><span class="woocommerce-Price-amount">$4,015.00</span> – <span class="woocommerce-Price-amount">$4,715.00</span></p></div>
      <form class="cart variations_form" data-product_variations='[{"display_price":4015,"display_regular_price":4015},{"display_price":4715,"display_regular_price":4715}]'>
        <table class="variations"><tr><td class="label"><label>Select Configuration</label></td>
        <td class="value"><select name="attribute_configuration"><option value="">Choose an option</option><option value="std">Standard</option></select></td></tr></table>
        <input type="hidden" class="variation_id" value="0" />
        <div class="wapf-product-totals"><span>$0.00</span></div>
      </form>
    </body></html>`;
    const { document } = mountAndRun(html, 27650, php);
    const callout = document.querySelector(".cc-v1815-totals-callout")?.textContent || "";
    expect(callout).toBe(
      "Starting at $4,015.00 — select Configuration above to calculate your exact total",
    );
    expect(/\$0\.00/.test(callout)).toBe(false);
    expect(/select\s+select/i.test(callout)).toBe(false);
  });

  it("#27687: Facing & Configuration; Facing alone leaves Configuration", () => {
    const html = `<!doctype html><html><body class="postid-27687">
      <div class="elementor-widget-woocommerce-product-price"><p class="price"><ins><span class="amount">$4,160.00</span></ins></p></div>
      <form class="cart variations_form" data-product_variations='[{"display_price":4160,"display_regular_price":4160}]'>
        <table class="variations">
          <tr><td class="label"><label>Select Facing</label></td>
          <td class="value"><select id="facing" name="attribute_facing"><option value="">Choose an option</option><option value="left">Left-Side Facing</option></select></td></tr>
          <tr><td class="label"><label>Select Configuration</label></td>
          <td class="value"><select id="cfg" name="attribute_configuration"><option value="">Choose an option</option><option value="std">Standard</option></select></td></tr>
        </table>
        <input type="hidden" class="variation_id" value="0" />
        <div class="wapf-product-totals"><span>$0.00</span></div>
      </form>
    </body></html>`;
    const { document, window } = mountAndRun(html, 27687, php);
    const callout = () => document.querySelector(".cc-v1815-totals-callout")?.textContent || "";
    expect(callout()).toBe(
      "Starting at $4,160.00 — select Facing & Configuration above to calculate your exact total",
    );
    const facing = document.getElementById("facing") as HTMLSelectElement;
    facing.value = "left";
    facing.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(callout()).toBe(
      "Starting at $4,160.00 — select Configuration above to calculate your exact total",
    );
  });

  it("#30812: keeps lifestyle thumbs scrollable; never hides mobile gallery widget", () => {
    const html = `<!doctype html><html><body class="postid-30812">
      <div class="elementor-widget-woocommerce-product-images" id="w1">
        <div class="woocommerce-product-gallery" style="height:1290px">
          <div class="flex-viewport" style="height:1290px"></div>
          <ol class="flex-control-nav flex-control-thumbs" style="height:1290px"><li></li><li></li><li></li><li></li><li></li><li></li><li></li><li></li><li></li><li></li><li></li></ol>
          <div class="w3d-material-selector">
            <button data-w3d-material-target="cushion">Cushion</button>
            <button data-w3d-material-target="frame">Frame</button>
            <button data-w3d-material-target="pillows">Pillows</button>
          </div>
          <div class="w3d-viewer w3d-viewer--product-gallery"><canvas width="10" height="10"></canvas></div>
        </div>
      </div>
      <div class="elementor-widget-woocommerce-product-images" id="w2">
        <div class="woocommerce-product-gallery" id="gallery-b">
          <div class="w3d-material-selector">
            <button data-w3d-material-target="cushion">Cushion</button>
            <button data-w3d-material-target="frame">Frame</button>
            <button data-w3d-material-target="pillows">Pillows</button>
          </div>
        </div>
      </div>
      <form class="cart"></form>
    </body></html>`;
    const { document } = mountAndRun(html, 30812, php);
    const w2 = document.getElementById("w2")!;
    expect(w2.getAttribute("data-cc-v1815-hidden-dup")).not.toBe("1");
    expect(w2.style.display).not.toContain("none");
    const galleryB = document.getElementById("gallery-b")!;
    expect(galleryB.getAttribute("data-cc-v1815-hidden-dup")).not.toBe("1");
    const thumbs = document.querySelector(".flex-control-nav.flex-control-thumbs") as HTMLElement;
    expect(thumbs.getAttribute("data-cc-v1815-hidden-dup")).not.toBe("1");
    expect(thumbs.style.display).not.toContain("none");
    expect(thumbs.style.maxHeight).toContain("666");
    expect(thumbs.style.overflowY).toContain("auto");
  });

  it("desktop sticky pins outer left column (not inner gallery) so description cannot overlap pills", () => {
    const html = `<!doctype html><html><body class="postid-27650">
      <div class="elementor-section" id="row">
        <div class="elementor-column" id="left">
          <div class="elementor-widget-woocommerce-product-images" id="gallery-widget">
            <div class="woocommerce-product-gallery w3d-viewer-active" id="gallery">
              <div class="w3d-viewer-container"><canvas width="10" height="10"></canvas></div>
              <div class="w3d-material-selector">
                <button data-w3d-material-target="cushion">Cushion</button>
                <button data-w3d-material-target="frame">Frame</button>
                <button data-w3d-material-target="pillows">Pillows</button>
              </div>
            </div>
          </div>
          <div class="elementor-widget-text-editor" id="desc"><p>Bravada Sofa is a masterpiece of outdoor luxury seating for the patio.</p></div>
        </div>
        <div class="elementor-column" id="right"><form class="cart"></form></div>
      </div>
    </body></html>`;
    const dom = new JSDOM(html, {
      url: "https://www.ccpatio.com/product/bravada-sofa/?p=27650",
      pretendToBeVisual: true,
      runScripts: "outside-only",
    });
    const { window } = dom;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (q: string) => ({
        matches: String(q).includes("min-width:1025"),
        media: q,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      }),
    });
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains("woocommerce-product-gallery")) {
        return { x: 0, y: 0, width: 480, height: 520, top: 0, left: 0, bottom: 520, right: 480, toJSON() {} };
      }
      return { x: 0, y: 0, width: 200, height: 40, top: 0, left: 0, bottom: 40, right: 200, toJSON() {} };
    };
    const js = extractUxJs(php, 27650);
    window.eval(js);
    window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
    window.dispatchEvent(new window.Event("load"));
    const document = window.document;
    const left = document.getElementById("left") as HTMLElement;
    const gallery = document.getElementById("gallery") as HTMLElement;
    const widget = document.getElementById("gallery-widget") as HTMLElement;
    expect(left.classList.contains("cc-v1815-sticky-left")).toBe(true);
    expect(left.style.position).toContain("sticky");
    expect(gallery.style.position).toContain("relative");
    expect(widget.style.position).toContain("relative");
    expect(gallery.classList.contains("cc-v1815-sticky-left")).toBe(false);
  });

  /**
   * v1.8.19-rc2 declared contract change (T1-4): dedupeDesktopGalleries is hard-gated off on PrimeView 3D
   * PDPs (`_w3d_enabled=yes`, `[data-w3d-config]`, `.w3d-viewer--product-gallery`, `.w3d-viewer-container`).
   * The positive case therefore runs on a non-3D PDP; the 3D fixture this test used through rc1 is now the
   * negative case below and must end with zero galleries parked.
   */
  const dedupeSelector = `<div class="w3d-material-selector">
      <button data-w3d-material-target="cushion">Cushion</button>
      <button data-w3d-material-target="pillows">Pillows</button>
    </div>`;
  function mountDesktopDedupe(html: string, pid: number, w3dMetaOn?: boolean) {
    const dom = new JSDOM(html, {
      url: `https://www.ccpatio.com/product/test/?p=${pid}`,
      pretendToBeVisual: true,
      runScripts: "outside-only",
    });
    const { window } = dom;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (q: string) => ({
        matches: String(q).includes("min-width:1025"),
        media: q,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      }),
    });
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains("woocommerce-product-gallery") || this.tagName === "CANVAS") {
        return { x: 0, y: 0, width: 480, height: 520, top: 0, left: 0, bottom: 520, right: 480, toJSON() {} };
      }
      return { x: 0, y: 0, width: 200, height: 40, top: 0, left: 0, bottom: 40, right: 200, toJSON() {} };
    };
    window.eval(extractUxJs(php, pid, w3dMetaOn));
    window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
    window.dispatchEvent(new window.Event("load"));
    window.dispatchEvent(new window.Event("resize"));
    return window.document;
  }

  it("desktop dedupe on a non-3D PDP (_w3d_enabled=no, no data-w3d-config) hides Elementor sticky-spacer clone selectors without parking the spacer gallery", () => {
    const selector = dedupeSelector;
    // #28191 Taylor Chair shape: _w3d_enabled=no, plain photo galleries, no PrimeView viewer markup at all.
    const html = `<!doctype html><html><body class="postid-28191">
      <div class="elementor-section" id="row">
        <div class="elementor-column">
          <div class="e-con elementor-sticky" id="sticky">
            <div class="elementor-widget-woocommerce-product-images">
              <div class="woocommerce-product-gallery" id="primary">
                <div class="flex-viewport"><canvas width="10" height="10"></canvas>${selector}</div>
              </div>
            </div>
          </div>
          <div class="e-con elementor-sticky elementor-sticky__spacer" id="spacer">
            <div class="elementor-widget-woocommerce-product-images">
              <div class="woocommerce-product-gallery" id="spacer-gallery" data-cc-v1816-primary="1">
                <div class="flex-viewport"><canvas width="10" height="10"></canvas>${selector}</div>
              </div>
            </div>
          </div>
          <div class="woocommerce-product-gallery" id="dup">${selector}${selector}</div>
        </div>
        <div class="elementor-column"><form class="cart"></form></div>
      </div>
    </body></html>`;
    expect(html).not.toMatch(/data-w3d-config|w3d-viewer--product-gallery|w3d-viewer-container/);
    const document = mountDesktopDedupe(html, 28191, false);

    const primary = document.getElementById("primary") as HTMLElement;
    expect(primary.getAttribute("data-cc-v1816-primary")).toBe("1");
    expect(primary.getAttribute("data-cc-v1816-soft-dup")).toBeNull();
    const primarySel = primary.querySelector(".w3d-material-selector") as HTMLElement;
    expect(primarySel.style.display).not.toContain("none");
    expect(primarySel.style.visibility).not.toContain("hidden");

    const spacerGallery = document.getElementById("spacer-gallery") as HTMLElement;
    expect(spacerGallery.getAttribute("data-cc-v1816-primary")).toBeNull();
    expect(spacerGallery.getAttribute("data-cc-v1816-soft-dup")).toBeNull();
    expect(spacerGallery.getAttribute("data-cc-v1816-spacer-dup")).toBe("1");
    expect(spacerGallery.style.position).not.toContain("fixed");
    const spacerSel = spacerGallery.querySelector(".w3d-material-selector") as HTMLElement;
    expect(spacerSel.style.visibility).toContain("hidden");
    expect(spacerSel.getAttribute("data-cc-v1816-sel-dup")).toBe("1");

    const dup = document.getElementById("dup") as HTMLElement;
    expect(dup.getAttribute("data-cc-v1816-soft-dup")).toBe("1");
    const dupSels = Array.from(dup.querySelectorAll(".w3d-material-selector")) as HTMLElement[];
    expect(dupSels).toHaveLength(2);
    for (const s of dupSels) {
      expect(s.style.display).toContain("none");
      expect(s.getAttribute("data-cc-v1816-sel-dup")).toBe("1");
    }

    expect(php).toContain(
      ".elementor-sticky__spacer .w3d-material-selector,.elementor-sticky__spacer .cc-v1816-view-3d-btn{visibility:hidden!important;pointer-events:none!important;}",
    );
  });

  it("desktop dedupe on a 3D PDP (data-w3d-config) parks zero galleries and leaves every gallery untouched", () => {
    const selector = dedupeSelector;
    // The PrimeView fixture this test used through rc1, plus the data-w3d-config every live 3D PDP carries.
    const html = `<!doctype html><html><body class="postid-27650">
      <div class="elementor-section" id="row">
        <div class="elementor-column">
          <div class="e-con elementor-sticky" id="sticky">
            <div class="elementor-widget-woocommerce-product-images">
              <div class="woocommerce-product-gallery w3d-viewer-active" id="primary">
                <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-config="{}"><canvas width="10" height="10"></canvas>${selector}</div>
              </div>
            </div>
          </div>
          <div class="e-con elementor-sticky elementor-sticky__spacer" id="spacer">
            <div class="elementor-widget-woocommerce-product-images">
              <div class="woocommerce-product-gallery w3d-viewer-active" id="spacer-gallery" data-cc-v1816-primary="1">
                <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-config="{}"><canvas width="10" height="10"></canvas>${selector}</div>
              </div>
            </div>
          </div>
          <div class="woocommerce-product-gallery" id="dup">${selector}${selector}</div>
        </div>
        <div class="elementor-column"><form class="cart"></form></div>
      </div>
    </body></html>`;
    // Once with only the DOM markers, once with the PHP-emitted _w3d_enabled=yes flag as well.
    for (const w3dMetaOn of [undefined, true] as const) {
      const document = mountDesktopDedupe(html, 27650, w3dMetaOn);
      expect(document.querySelectorAll("[data-cc-v1816-soft-dup]")).toHaveLength(0);
      expect(document.querySelectorAll("[data-cc-v1816-spacer-dup]")).toHaveLength(0);
      expect(document.querySelectorAll("[data-cc-v1816-sel-dup]")).toHaveLength(0);
      const primary = document.getElementById("primary") as HTMLElement;
      const spacerGallery = document.getElementById("spacer-gallery") as HTMLElement;
      const dup = document.getElementById("dup") as HTMLElement;
      // Untouched: no primary lock is written, and the attribute the page arrived with is not removed.
      expect(primary.hasAttribute("data-cc-v1816-primary")).toBe(false);
      expect(spacerGallery.getAttribute("data-cc-v1816-primary")).toBe("1");
      for (const g of [primary, spacerGallery, dup]) {
        expect(g.style.position).not.toBe("fixed");
        expect(g.style.left).toBe("");
        expect(g.style.opacity).toBe("");
        expect(g.hasAttribute("aria-hidden")).toBe(false);
      }
      const selectors = Array.from(document.querySelectorAll(".w3d-material-selector")) as HTMLElement[];
      expect(selectors).toHaveLength(4);
      for (const s of selectors) {
        expect(s.style.display).toBe("");
        expect(s.style.visibility).toBe("");
        expect(s.hasAttribute("aria-hidden")).toBe(false);
      }
    }
  });

  it("extracted UX JS has zero empty querySelector() calls", () => {
    const js = extractUxJs(php, 27650);
    expect(/querySelector(All)?\(\s*\)/.test(js)).toBe(false);
    expect(js).not.toContain("activePill");
    expect(js).toContain("tagPillowTargets");
    expect(js).toContain("isolatePillowMaterials");
    // fieldIsPillowish must not treat Headrest as pillowish (still OK to exclude Headrest from cushion URL capture).
    const pillowFn = js.slice(
      js.indexOf("function fieldIsPillowish"),
      js.indexOf("function tagPillowTargets"),
    );
    expect(pillowFn).toContain("^pillow\\b");
    expect(pillowFn).not.toContain("^headrest\\b");
  });

  it("fieldIsPillowish true for Pillow→Sunbrella/Ultraleather, false for Fabric siblings + Headrest Fabric", () => {
    const html = `<!doctype html><html><body class="postid-27687">
      <div class="woocommerce-product-gallery w3d-viewer-active">
        <div class="w3d-viewer--product-gallery" data-w3d-config="{}"></div>
        <div class="w3d-material-selector">
          <button data-w3d-material-target="pillows" class="is-active" aria-pressed="true">Pillows</button>
        </div>
      </div>
      <form class="cart">
        <div class="wapf-field-container" id="fabric"><div class="wapf-field-label">Fabric *</div>
          <label class="wapf-swatch"><input type="radio" name="fabric" value="sun" data-wapf-label="Premium Sunbrella" checked /></label>
        </div>
        <div class="wapf-field-container" id="fabric-sun">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          <div class="wapf-swatch wapf-swatch--image"><img alt="Canvas White" /><input type="radio" name="fab1" /></div>
        </div>
        <div class="wapf-field-container" id="headrest"><div class="wapf-field-label">Headrest Fabric *</div>
          <label class="wapf-swatch"><input type="radio" name="head" value="sun" data-wapf-label="Premium Sunbrella" checked /></label>
        </div>
        <div class="wapf-field-container" id="headrest-sun">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          <div class="wapf-swatch wapf-swatch--image"><img alt="Canvas Navy" /><input type="radio" name="h1" /></div>
        </div>
        <div class="wapf-field-container" id="pillow"><div class="wapf-field-label">Pillow *</div>
          <label class="wapf-swatch"><input type="radio" name="pillow" value="sun" data-wapf-label="Premium Sunbrella" checked /></label>
        </div>
        <div class="wapf-field-container" id="pillow-sun">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          <div class="wapf-swatch wapf-swatch--image"><img alt="Canvas Henna" /><input type="radio" name="p1" /></div>
        </div>
        <div class="wapf-field-container" id="pillow-ult">
          <div class="wapf-field-label">Premium Ultraleather® Fabrics *</div>
          <div class="wapf-swatch wapf-swatch--image"><img alt="Savanna" /><input type="radio" name="p2" /></div>
        </div>
      </form>
    </body></html>`;
    const { document } = mountAndRun(html, 27687, php);
    expect(document.getElementById("pillow-sun")?.classList.contains("w3d-target-pillows")).toBe(true);
    expect(document.getElementById("pillow-ult")?.classList.contains("w3d-target-pillows")).toBe(true);
    expect(document.getElementById("pillow")?.classList.contains("w3d-target-pillows")).toBe(true);
    expect(document.getElementById("fabric-sun")?.classList.contains("w3d-target-pillows")).toBe(false);
    expect(document.getElementById("fabric")?.classList.contains("w3d-target-pillows")).toBe(false);
    expect(document.getElementById("headrest")?.classList.contains("w3d-target-pillows")).toBe(false);
    expect(document.getElementById("headrest-sun")?.classList.contains("w3d-target-pillows")).toBe(false);
  });

  it("Pillow * sibling swatch click bridges data-w3d-hires to pillows material", () => {
    const calls: Array<{ url: string; target: string }> = [];
    const html = `<!doctype html><html><body class="postid-27650">
      <div class="woocommerce-product-gallery w3d-viewer-active">
        <div class="w3d-viewer--product-gallery" data-w3d-config="{}"></div>
        <div class="w3d-material-selector">
          <button data-w3d-material-target="pillows" class="is-active">Pillows</button>
        </div>
      </div>
      <form class="cart">
        <div class="wapf-field-container"><div class="wapf-field-label">Pillow *</div>
          <label class="wapf-swatch"><input type="radio" name="pillow" value="sun" data-wapf-label="Premium Sunbrella" checked /></label>
        </div>
        <div class="wapf-field-container" id="sunbrella">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          <div class="wapf-swatch wapf-swatch--image" data-w3d-hires="https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-2.jpg">
            <img alt="Canvas Henna" />
            <input type="radio" name="fab" value="henna" data-wapf-label="Canvas Henna" data-w3d-hires="https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-2.jpg" />
          </div>
        </div>
      </form>
    </body></html>`;
    const { document, window } = mountAndRun(html, 27650, php);
    (window as unknown as {
      W3DViewer: { applySwatchTexture: (viewer: unknown, url: string, target: string) => void };
    }).W3DViewer = {
      applySwatchTexture: (_viewer: unknown, url: string, target: string) => {
        calls.push({ url, target });
      },
    };
    const sw = document.querySelector("#sunbrella .wapf-swatch") as HTMLElement;
    sw.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.some((c) => c.target === "pillows" && /texture-2048-2/.test(c.url))).toBe(true);
        resolve();
      }, 320);
    });
  });

  it("injects View in 3D pill on visible 2D gallery with w3d-gallery-thumb", () => {
    const html = `<!doctype html><html><body class="postid-27650">
      <div class="woocommerce-product-gallery" id="g">
        <div class="flex-viewport"></div>
        <ol class="flex-control-nav flex-control-thumbs">
          <li><img alt="hero" /></li>
          <li class="w3d-gallery-thumb"><img class="w3d-gallery-thumb" alt="3d" /></li>
        </ol>
      </div>
      <form class="cart"></form>
    </body></html>`;
    const { document, window } = mountAndRun(html, 27650, php);
    const btn = document.querySelector(".cc-v1816-view-3d-btn") as HTMLButtonElement | null;
    expect(btn).toBeTruthy();
    expect(btn?.textContent).toBe("View in 3D");
    let clicked = false;
    const thumb = document.querySelector(".w3d-gallery-thumb img, .w3d-gallery-thumb") as HTMLElement;
    thumb.addEventListener("click", () => {
      clicked = true;
    });
    btn?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(clicked).toBe(true);
    document.getElementById("g")!.classList.add("w3d-viewer-active");
    // re-run ensure via resize path
    window.dispatchEvent(new window.Event("resize"));
  });

  it("mobile CSS unstacks AccessiBe left from back-to-top right", () => {
    const phpSrc = buildCcpatioHubShippingPhp({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "verify-secret",
    });
    const cssStart = phpSrc.indexOf(
      `echo '<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>'`,
    );
    const jsStart = phpSrc.indexOf(
      `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`,
    );
    const cssChunk = phpSrc.slice(cssStart, jsStart);
    const css = [...cssChunk.matchAll(/'(?:\\.|[^'\\])*'/g)]
      .map((m) => unquotePhpSingle(m[0]!))
      .join("");
    expect(css).toMatch(
      /#acsb-trigger[\s\S]*left:8px!important[\s\S]*#to_top[\s\S]*right:8px!important/,
    );
    expect(css).toContain(
      ".acsb-trigger-wrapper{top:auto!important;bottom:14px!important;left:8px!important;right:auto!important;transform:none!important;}",
    );
    expect(css).not.toContain("scale(.76)");
    expect(css).toContain("max-height:666px!important");
    expect(css).toContain(".cc-v1816-view-3d-btn");
    expect(css).not.toMatch(
      /body\.postid-30812[\s\S]*flex-control-thumbs\{display:none!important/,
    );
  });

  it("pinAccessiBe pins mobile trigger bottom 14px / left 8px with transform none", () => {
    const html = `<!doctype html><html><body class="postid-27650">
      <div id="acsb-trigger" style="transform:scale(0.76) translateY(-50%);top:50%"></div>
      <form class="cart"></form>
    </body></html>`;
    const dom = new JSDOM(html, {
      url: "https://www.ccpatio.com/product/bravada-sofa/?p=27650",
      pretendToBeVisual: true,
      runScripts: "outside-only",
    });
    const { window } = dom;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (q: string) => ({
        matches: String(q).includes("max-width:767"),
        media: q,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      }),
    });
    const js = extractUxJs(php, 27650);
    expect(js).not.toContain("scale(0.76)");
    window.eval(js);
    window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
    const trig = window.document.getElementById("acsb-trigger") as HTMLElement;
    expect(trig.style.getPropertyValue("bottom")).toBe("14px");
    expect(trig.style.getPropertyValue("left")).toBe("8px");
    expect(trig.style.getPropertyValue("top")).toBe("auto");
    expect(trig.style.getPropertyValue("transform")).toBe("none");
    expect(trig.style.getPropertyPriority("transform")).toBe("important");
  });

  it("PHP render path: hub-build once + UX polish on same swatch-guard path", () => {
    expect(php).toContain("function ccpatio_hub_echo_build_meta_once");
    expect(php).toContain("static $printed = false");
    expect(php).toContain("function ccpatio_hub_v1816_ux_polish");
    // v1.8.18: no PHP one-shot (an earlier discarded wp_footer pass tripped it on PrimeView 3D PDPs);
    // the script boots once in the browser instead.
    expect(php).not.toContain("static $ux_printed");
    expect(php).toContain(`if(window.__ccpatioUxPolish)return;window.__ccpatioUxPolish="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}";`);
    expect(php).toContain("get_queried_object_id");
    expect(php).toContain("ccpatio_hub_v1816_ux_polish();");
    expect(php).toContain("ccpatio_hub_legacy_w3d_swatch_guard");
    // No separate priority-100 UX footer registration (the v1.8.15 no-op path).
    expect(php).not.toMatch(
      /add_action\(\s*'wp_footer',\s*function\(\)\{\s*ccpatio_hub_try_action\(\s*'ccpatio_hub_v1815_ux_polish'/,
    );
    expect(php).not.toMatch(
      /add_action\(\s*'wp_footer',\s*function\(\)\{\s*ccpatio_hub_try_action\(\s*'ccpatio_hub_v1816_ux_polish'/,
    );
    const guardFn = php.slice(
      php.indexOf("function ccpatio_hub_legacy_w3d_swatch_guard"),
      php.indexOf("function ccpatio_hub_v1815_upload_url_normalizer_boot"),
    );
    expect(guardFn).toContain('id="ccpatio-legacy-w3d-swatch-guard"');
    expect(guardFn).toContain("ccpatio_hub_v1816_ux_polish()");
    expect(guardFn).toMatch(
      /try\s*\{[\s\S]*ccpatio_hub_v1816_ux_polish\(\);[\s\S]*\}\s*catch\s*\(\s*\\?Throwable\s*\$e\s*\)/,
    );
    expect(guardFn.indexOf('id="ccpatio-legacy-w3d-swatch-guard"')).toBeLessThan(
      guardFn.indexOf("ccpatio_hub_v1816_ux_polish()"),
    );
    const uxFn = php.slice(
      php.indexOf("function ccpatio_hub_v1816_ux_polish"),
      php.indexOf("export const CCPATIO_HUB_SHIPPING_README"),
    );
    // After the is_product gate, both style+script markers must echo with no intervening return.
    const gateEnd = uxFn.indexOf("}", uxFn.indexOf("! is_product()"));
    expect(gateEnd).toBeGreaterThan(0);
    const afterGates = uxFn.slice(gateEnd + 1);
    expect(afterGates).toContain('id="ccpatio-v1816-ux-polish-css"');
    expect(afterGates).toContain('id="ccpatio-v1816-ux-polish"');
    const between = afterGates.slice(
      0,
      afterGates.indexOf('id="ccpatio-v1816-ux-polish-css"'),
    );
    expect(between).not.toMatch(/\breturn\b/);
  });

  it("optional php -l + WP-stub execution echoes swatch-guard + UX polish", () => {
    let phpBin: string | null = null;
    // v1.8.19-rc2: CCPATIO_PHP_BIN (the binary the other plugin suites use) is tried first, so this case
    // really executes whenever a PHP CLI is configured instead of quietly returning on machines without
    // `php` on PATH.
    const envBin = process.env.CCPATIO_PHP_BIN;
    for (const cand of [...(envBin && existsSync(envBin) ? [`"${envBin}"`] : []), "php", "wsl php"]) {
      try {
        execSync(`${cand} -v`, { stdio: "pipe", timeout: 8000 });
        phpBin = cand;
        break;
      } catch {
        /* try next */
      }
    }
    if (!phpBin) {
      console.warn("SKIP php lint/stub: php/wsl php not found");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "ccpatio-v1816-"));
    const pluginPath = join(dir, "ccpatio-hub-shipping.php");
    writeFileSync(pluginPath, php, "utf8");
    const lint = execSync(`${phpBin} -l "${pluginPath}"`, {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(lint).toMatch(/No syntax errors/i);

    const stub = `<?php
define('ABSPATH', __DIR__ . '/');
function add_action($a=null,$b=null,$c=null,$d=null){return true;}
function add_filter($a=null,$b=null,$c=null,$d=null){return true;}
function register_activation_hook($f=null,$cb=null){return true;}
function add_shortcode($tag=null,$cb=null){return true;}
function is_product(){return true;}
function get_queried_object_id(){return 27650;}
function get_the_ID(){return 27650;}
function esc_attr($s){return $s;}
function plugins_url($r='',$f=''){return 'https://example.com/'.$r;}
function trailingslashit($s){return rtrim($s,'/').'/';}
function untrailingslashit($s){return rtrim($s,'/');}
function wp_json_encode($v){return json_encode($v);}
function get_post_meta($id,$k,$single=false){return '';}
function get_the_title($id=0){return 'Bravada Sofa';}
function get_permalink($id=0){return 'https://www.ccpatio.com/product/bravada-sofa/';}
include '${pluginPath.replace(/\\/g, "/")}';
ob_start();
ccpatio_hub_legacy_w3d_swatch_guard();
$out = ob_get_clean();
echo (strpos($out, 'ccpatio-legacy-w3d-swatch-guard') !== false ? 'GUARD_OK' : 'GUARD_MISS') . "\\n";
echo (strpos($out, 'ccpatio-v1816-ux-polish') !== false ? 'UX_OK' : 'UX_MISS') . "\\n";
echo (strpos($out, 'ccpatio-v1816-ux-polish-css') !== false ? 'CSS_OK' : 'CSS_MISS') . "\\n";
`;
    const stubPath = join(dir, "stub-run.php");
    writeFileSync(stubPath, stub, "utf8");
    const out = execSync(`${phpBin} "${stubPath}"`, {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, CCPATIO_SKIP_PLUGIN_BOOT: "1" },
    });
    expect(out).toContain("GUARD_OK");
    expect(out).toContain("UX_OK");
    expect(out).toContain("CSS_OK");
  });

  it("ZIP remains 6 POSIX entries under ccpatio-hub-shipping/", () => {
    const zip = buildCcpatioHubShippingZip();
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 < zip.length) {
      if (zip.readUInt32LE(offset) !== 0x04034b50) break;
      const nameLen = zip.readUInt16LE(offset + 26);
      const extraLen = zip.readUInt16LE(offset + 28);
      const compSize = zip.readUInt32LE(offset + 18);
      names.push(zip.slice(offset + 30, offset + 30 + nameLen).toString("utf8"));
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(names.length).toBe(6);
    expect(names.every((n) => n.startsWith("ccpatio-hub-shipping/"))).toBe(true);
    expect(names.some((n) => n.includes("\\"))).toBe(false);
  });
});
