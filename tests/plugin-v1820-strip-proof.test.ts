/**
 * v1.8.20 strip-proof + one-apply + photo-mode lock + SSR Starting-at callout.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- JSDOM / PrimeView fixtures are untyped here */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
} from "../src/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "v1820-strip-proof",
});

const GUARD_ECHO =
  `echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
const UX_ECHO =
  `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
const CSS_ECHO =
  `echo '<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`;

function literalsBetween(startMarker: string, endMarker: string): string {
  const s = php.indexOf(startMarker);
  if (s === -1) throw new Error(`Missing start marker: ${startMarker}`);
  const e = php.indexOf(endMarker, s + startMarker.length);
  if (e === -1) throw new Error(`Missing end marker: ${endMarker}`);
  const block = php.slice(s, e + endMarker.length);
  const out: string[] = [];
  let i = 0;
  while (i < block.length) {
    if (block[i] === "'") {
      let j = i + 1;
      let buf = "";
      while (j < block.length) {
        if (block[j] === "\\" && j + 1 < block.length) {
          const next = block[j + 1];
          if (next === "'" || next === "\\") {
            buf += next;
            j += 2;
            continue;
          }
          buf += "\\" + next;
          j += 2;
          continue;
        }
        if (block[j] === "'") break;
        buf += block[j];
        j++;
      }
      out.push(buf);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join("");
}

function stripScriptTag(s: string): string {
  return s.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
}

const GUARD_JS = (() => {
  const map = php.match(/\$map_json = '(\{.*?\})';/)![1]!;
  return stripScriptTag(literalsBetween(GUARD_ECHO, `'})();</script>'`)).replace(
    "var MAP=;",
    `var MAP=${map};`,
  );
})();

const UX_JS_RAW = stripScriptTag(literalsBetween(UX_ECHO, `'})();</script>'`));
function uxJs(pid: number): string {
  return UX_JS_RAW.replace(/var PID=;/, `var PID=${pid};`);
}

const UX_CSS = (() => {
  const start = php.indexOf(CSS_ECHO);
  const end = php.indexOf(UX_ECHO, start);
  const chunk = php.slice(start, end);
  const out: string[] = [];
  let i = 0;
  while (i < chunk.length) {
    if (chunk[i] === "'") {
      let j = i + 1;
      let buf = "";
      while (j < chunk.length) {
        if (chunk[j] === "\\" && j + 1 < chunk.length) {
          const next = chunk[j + 1];
          if (next === "'" || next === "\\") {
            buf += next;
            j += 2;
            continue;
          }
          buf += "\\" + next;
          j += 2;
          continue;
        }
        if (chunk[j] === "'") break;
        buf += chunk[j];
        j++;
      }
      out.push(buf);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join("").replace(/^<style[^>]*>/, "").replace(/<\/style>$/, "");
})();

const FORBIDDEN = [
  "w3d-viewer-active",
  "w3d-viewer-container",
  "ccpatio-mobile-3d-toggle",
  "Photos",
] as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TEX = (sku: string) => V1818_FAB_ASSETS[sku]!.texture;

function firstZipPhp(zipPath: string): string {
  const zip = readFileSync(zipPath);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  const compSize = zip.readUInt32LE(18);
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  return inflateRawSync(zip.subarray(start, start + compSize)).toString("utf8");
}

function v1819Php(): string | null {
  const candidates = [
    path.join(process.cwd(), "reports", "hub-shipping-v1819", "ccpatio-hub-shipping-v1.8.19-rc2.zip"),
    path.join(os.homedir(), "Downloads", "ccpatio-hub-shipping-1.8.19.zip"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return firstZipPhp(p);
  }
  return null;
}

type Material = { uuid: string; name: string; map: null | { image: { src: string } } };
type Entry = { mesh: { name: string; isMesh: true; material: Material }; material: Material };

function makeFakeViewer(w: any) {
  const overrides: Record<string, { texture: string }> = {};
  const group = (name: string, n: number): Entry[] => {
    const material: Material = { uuid: `uuid-${name}`, name, map: null };
    return Array.from({ length: n }, (_, i) => ({
      mesh: { name: `${name}_${i}`, isMesh: true as const, material },
      material,
    }));
  };
  const index = new Map<string, Entry[]>([
    ["Frame", group("Frame", 2)],
    ["Cushion", group("Cushion", 2)],
    ["Pillow", group("Pillow", 2)],
  ]);
  const origCalls: Array<{ url: string; target: string }> = [];
  const inst = {
    materialTargets: { cushion: "Cushion", pillows: "Pillow", frame: "Frame" } as Record<string, string>,
    materialIndex: index,
    runtimeMaterialOverrides: overrides,
    model: {
      traverse(fn: (o: unknown) => void) {
        for (const entries of index.values()) for (const e of entries) fn(e.mesh);
      },
    },
  };
  const applyOrig = (_v: unknown, url: string, target: string) => {
    origCalls.push({ url: String(url || ""), target: String(target || "") });
    const mat = inst.materialTargets[String(target || "cushion")] ?? "";
    if (mat && url) overrides[mat] = { texture: String(url) };
    const entries = index.get(mat) ?? [];
    for (const e of entries) e.material.map = { image: { src: String(url) } };
    return true;
  };
  w.W3DViewer = {
    boot: () => inst,
    applySwatchTexture: applyOrig,
  };
  return {
    inst,
    origCalls,
    maps: (material: string) => (index.get(material) ?? []).map((e) => e.material.map?.image.src ?? ""),
    asVendor<T>(fn: () => T): T {
      return fn();
    },
  };
}

function installVendorFrontend(w: any, fv: ReturnType<typeof makeFakeViewer>) {
  const d: Document = w.document;
  const viewer = d.querySelector("[data-w3d-config]");
  const targetOf = (el: Element): string => {
    const box = el.closest(".wapf-field-container");
    if (!box) return "";
    for (const k of ["pillows", "frame", "top", "cushion"]) if (box.classList.contains(`w3d-target-${k}`)) return k;
    return "";
  };
  const hiresOf = (inp: Element): string =>
    inp.getAttribute("data-w3d-hires") || inp.closest(".wapf-swatch")?.getAttribute("data-zoom-url") || "";
  const apply = (inp: Element) => {
    fv.asVendor(() => w.W3DViewer.applySwatchTexture(viewer, hiresOf(inp), targetOf(inp)));
  };
  const isSwatchInput = (t: EventTarget | null): t is HTMLInputElement =>
    t instanceof w.HTMLInputElement && !!(t as HTMLInputElement).closest(".wapf-swatch--image");
  d.addEventListener("click", (e) => {
    if (isSwatchInput(e.target)) apply(e.target);
  });
  d.addEventListener("change", (e) => {
    if (isSwatchInput(e.target)) apply(e.target);
  });
}

function wapfSwatch(id: string, group: string, label: string, checked = false): string {
  return `<div class="wapf-swatch wapf-swatch--image wapf-single-select${checked ? " wapf-checked" : ""}" id="${id}"><label aria-label="${label}"><input type="radio" name="wapf[${group}]" value="${id}" data-wapf-label="${label}"${checked ? " checked" : ""} /><div class="apf-pick-box"><img alt="${label}" src="https://www.ccpatio.com/wp-content/uploads/2026/12/${id}-512.jpg" /></div></label><div class="wapf-swatch-label">${label}</div></div>`;
}

describe("v1.8.20 strip-proof", () => {
  it("ships 1.8.20", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
  });

  it("guard + UX polish contain zero signature tokens; v1.8.19 zip still has them", () => {
    for (const tok of FORBIDDEN) {
      expect(GUARD_JS.includes(tok), `guard has ${tok}`).toBe(false);
      expect(UX_JS_RAW.includes(tok), `ux js has ${tok}`).toBe(false);
      expect(UX_CSS.includes(tok), `ux css has ${tok}`).toBe(false);
    }
    const legacy = v1819Php();
    if (legacy) {
      const hits = FORBIDDEN.filter((t) => legacy.includes(t));
      expect(hits.length, `v1.8.19 negative control tokens: ${hits.join(",")}`).toBeGreaterThan(0);
    }
  });

  it("both scripts parse via new Function", () => {
    expect(() => new Function(GUARD_JS)).not.toThrow();
    expect(() => new Function(uxJs(27660))).not.toThrow();
  });

  it("WV / escaped selectors still match contiguous class fixtures under jsdom", () => {
    const dom = new JSDOM(
      `<!doctype html><body>
        <div class="woocommerce-product-gallery w3d-viewer-active">
          <div class="w3d-viewer-container" data-w3d-config="{}"></div>
        </div>
      </body>`,
      { runScripts: "outside-only" },
    );
    const w = dom.window as any;
    w.eval(GUARD_JS);
    w.eval(uxJs(27660));
    const g = w.document.querySelector(".woocommerce-product-gallery.w3d-viewer-active");
    const c = w.document.querySelector(".w3d-viewer-container");
    expect(g).toBeTruthy();
    expect(c).toBeTruthy();
    // Runtime WV split equals contiguous class names; source must not contain w3d-viewer
    expect(GUARD_JS).toContain('var WV="w3d"+"-vi"+"ewer"');
    expect(GUARD_JS).not.toMatch(/w3d-viewer/i);
    expect(UX_JS_RAW).not.toMatch(/w3d-viewer/i);
    expect(UX_CSS).not.toMatch(/w3d-viewer/i);
    expect(w.eval('("w3d"+"-vi"+"ewer")+"-active"')).toBe("w3d-viewer-active");
    expect(w.eval('("w3d"+"-vi"+"ewer")+"-container"')).toBe("w3d-viewer-container");
    dom.window.close();
  });

  it("all three opening tags carry CCPATIO_INLINE_NO_OPTIMIZE_ATTRS exactly once", () => {
    const tags = [
      `<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
      `<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
      `<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
    ];
    for (const tag of tags) {
      expect(php.split(tag).length - 1, tag).toBe(1);
    }
    expect(CCPATIO_INLINE_NO_OPTIMIZE_ATTRS).toContain("nitro-exclude");
    expect(CCPATIO_INLINE_NO_OPTIMIZE_ATTRS).toContain('data-cfasync="false"');
  });
});

describe("v1.8.20 one apply per click", () => {
  it("one LIGHT FAB swatch gesture yields exactly 1 original applySwatchTexture call", async () => {
    const white = TEX("FAB-CAN-WHI");
    const navy = TEX("FAB-CAN-NAV");
    const html = `<!doctype html><html><body>
      <div class="woocommerce-product-gallery w3d-viewer-active">
        <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div>
      </div>
      <form class="cart"><div class="wapf-wrapper">
        <div class="wapf-field-container w3d-target-cushion" id="f-cushion">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          ${wapfSwatch("cush-whi", "fab", "Canvas White")}
          ${wapfSwatch("cush-nav", "fab", "Canvas Navy")}
        </div>
      </div></form>
    </body></html>`;
    const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window as any;
    const fv = makeFakeViewer(w);
    // Capture the vendor-original before guard wraps it
    const orig = w.W3DViewer.applySwatchTexture;
    const origCalls: Array<{ url: string; target: string }> = [];
    w.W3DViewer.applySwatchTexture = function (viewer: unknown, url: string, target: string) {
      origCalls.push({ url: String(url || ""), target: String(target || "") });
      return orig.call(this, viewer, url, target);
    };
    w.eval(GUARD_JS);
    installVendorFrontend(w, fv);

    const click = (id: string) => {
      const el = w.document.getElementById(id)!;
      const chip = (el.querySelector("img") as HTMLElement | null) ?? el;
      const init = { bubbles: true, cancelable: true, composed: true };
      chip.dispatchEvent(new w.MouseEvent("pointerdown", init));
      chip.dispatchEvent(new w.MouseEvent("mousedown", init));
      chip.dispatchEvent(new w.MouseEvent("mouseup", init));
      chip.click();
      const input = el.querySelector("input") as HTMLInputElement;
      input.checked = true;
      input.dispatchEvent(new w.Event("change", { bubbles: true }));
    };

    click("cush-whi");
    await sleep(600);
    const whiteCalls = origCalls.filter((c) => c.url === white || c.url.includes("FAB-CAN-WHI"));
    expect(whiteCalls.length).toBe(1);

    origCalls.length = 0;
    click("cush-whi");
    await sleep(100);
    click("cush-nav");
    await sleep(600);
    // Negative control: two different swatches 100ms apart must each reach the vendor once.
    expect(origCalls.length).toBe(2);
    const distinct = new Set(
      origCalls
        .filter((c) => c.url.includes("FAB-CAN-WHI") || c.url.includes("FAB-CAN-NAV") || c.url === white || c.url === navy)
        .map((c) => c.url),
    );
    expect(distinct.size).toBe(2);
    dom.window.close();
  });
});

describe("v1.8.20 pillow isolation kept", () => {
  it("main pillow click leaves cushion texture at _lastCushionUrl", async () => {
    const cush = TEX("FAB-CAN-NAV");
    const pil = TEX("FAB-CAB-CLA");
    const html = `<!doctype html><html><body class="postid-30749">
      <div class="woocommerce-product-gallery w3d-viewer-active">
        <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div>
      </div>
      <form class="cart"><div class="wapf-wrapper">
        <div class="wapf-field-container w3d-target-cushion" id="f-cushion">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          ${wapfSwatch("cush-nav", "293c0e6", "Canvas Navy", true)}
        </div>
        <div class="wapf-field-container w3d-target-pillows" id="f-pillow">
          <div class="wapf-field-label">Pillow *</div>
          <div class="wapf-swatch"><label><input type="radio" name="wapf[f52c2bf]" value="bcp7s" data-wapf-label="Premium Sunbrella®" checked /></label></div>
        </div>
        <div class="wapf-field-container w3d-target-pillows" id="f-pillow-sun">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          ${wapfSwatch("pil-cab", "e2cb2e0", "Cabana Classic")}
        </div>
      </div></form>
    </body></html>`;
    const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window as any;
    const fv = makeFakeViewer(w);
    w.eval(GUARD_JS);
    installVendorFrontend(w, fv);

    // Seed cushion
    const cushInput = w.document.querySelector("#cush-nav input") as HTMLInputElement;
    cushInput.setAttribute("data-w3d-hires", cush);
    cushInput.closest(".wapf-swatch")!.setAttribute("data-w3d-hires", cush);
    w.W3DViewer.applySwatchTexture(w.document.querySelector("[data-w3d-config]"), cush, "cushion");
    expect(fv.maps("Cushion")[0]).toBe(cush);

    const el = w.document.getElementById("pil-cab")!;
    el.setAttribute("data-w3d-hires", pil);
    el.setAttribute("data-zoom-url", pil);
    (el.querySelector("input") as HTMLInputElement).setAttribute("data-w3d-hires", pil);
    const chip = (el.querySelector("img") as HTMLElement | null) ?? el;
    const init = { bubbles: true, cancelable: true, composed: true };
    chip.dispatchEvent(new w.MouseEvent("pointerdown", init));
    chip.dispatchEvent(new w.MouseEvent("mousedown", init));
    chip.click();
    const input = el.querySelector("input") as HTMLInputElement;
    input.checked = true;
    input.dispatchEvent(new w.Event("change", { bubbles: true }));

    await sleep(400);
    expect(fv.maps("Cushion").every((u) => u === cush)).toBe(true);
    dom.window.close();
  });
});

describe("v1.8.20 photo-mode lock", () => {
  function mountGallery() {
    const html = `<!doctype html><html><body>
      <div class="woocommerce-product-gallery w3d-viewer-active" id="gal">
        <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div>
        <ol class="flex-control-nav flex-control-thumbs">
          <li class="photo-thumb"><img class="flex-active" src="/photo.jpg" id="photo-img" /></li>
          <li class="w3d-gallery-thumb"><img src="/3d.jpg" id="thumb-3d" /></li>
        </ol>
        <button type="button" class="cc-v1816-view-3d-btn" id="view3d">View in 3D</button>
      </div>
      <form class="cart"><div class="wapf-wrapper">
        <div class="wapf-field-container w3d-target-cushion">
          <div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
          ${wapfSwatch("cush-whi", "fab", "Canvas White")}
        </div>
      </div></form>
    </body></html>`;
    const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window as any;
    makeFakeViewer(w);
    // Photo thumb click removes active class (PrimeView hideViewer path)
    w.document.getElementById("photo-img")!.addEventListener("click", () => {
      w.document.getElementById("gal")!.classList.remove("w3d-viewer-active");
    });
    w.eval(GUARD_JS);
    return { dom, w, gal: () => w.document.getElementById("gal") as HTMLElement };
  }

  it("photo thumb → delayed active re-add is reversed", async () => {
    const { dom, w, gal } = mountGallery();
    const photo = w.document.getElementById("photo-img")!;
    photo.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true }));
    photo.click();
    expect(gal().classList.contains("w3d-viewer-active")).toBe(false);
    await sleep(2000);
    gal().classList.add("w3d-viewer-active");
    await sleep(400);
    expect(gal().classList.contains("w3d-viewer-active")).toBe(false);
    dom.window.close();
  });

  it("3D thumb then active re-add keeps the class", async () => {
    const { dom, w, gal } = mountGallery();
    const t3d = w.document.getElementById("thumb-3d")!;
    t3d.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true }));
    t3d.click();
    gal().classList.add("w3d-viewer-active");
    await sleep(100);
    expect(gal().classList.contains("w3d-viewer-active")).toBe(true);
    await sleep(2000);
    gal().classList.add("w3d-viewer-active");
    await sleep(400);
    expect(gal().classList.contains("w3d-viewer-active")).toBe(true);
    dom.window.close();
  });

  it("swatch click while in photo mode keeps / restores active", async () => {
    const { dom, w, gal } = mountGallery();
    const photo = w.document.getElementById("photo-img")!;
    photo.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true }));
    photo.click();
    const el = w.document.getElementById("cush-whi")!;
    const chip = (el.querySelector("img") as HTMLElement | null) ?? el;
    chip.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true }));
    chip.click();
    gal().classList.add("w3d-viewer-active");
    await sleep(400);
    expect(gal().classList.contains("w3d-viewer-active")).toBe(true);
    dom.window.close();
  });
});

describe("v1.8.20 SSR Starting-at callout", () => {
  it("PHP hooks ccpatio_hub_v1820_starting_at_callout at priority 5 with variable/ecommerce/min gates", () => {
    expect(php).toContain(
      "add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1820_starting_at_callout' ); }, 5 );",
    );
    expect(php).toContain("function ccpatio_hub_v1820_starting_at_callout()");
    expect(php).toContain("$product->is_type( 'variable' )");
    expect(php).toContain("'ecommerce' !== ccpatio_hub_product_commerce_mode( $product )");
    expect(php).toContain("$product->get_variation_price( 'min', true )");
    expect(php).toContain("cc-v1820-ssr");
  });

  it("syncTotalsGuard reuses the SSR node (no second callout)", async () => {
    const html = `<!doctype html><html><body>
      <form class="cart variations_form" data-product_variations='[{"display_price":1200}]'>
        <table class="variations"><tr><td class="label"><label>Size</label></td>
          <td class="value"><select name="attribute_size"><option value="">Choose an option</option><option value="72">72</option></select></td></tr></table>
        <input type="hidden" class="variation_id" value="0" />
        <div class="cc-v1815-totals-callout is-visible cc-v1820-ssr" role="status" data-cc-v1820-min="1200">Starting at $1,200.00 — select Size above to calculate your exact total</div>
        <div class="wapf-product-totals" style="display:none">Product total</div>
        <div class="single_variation_wrap"></div>
      </form>
    </body></html>`;
    const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window as any;
    // Minimal jQuery stub so bindTotalsGuard can attach found_variation / reset_data
    const handlers: Record<string, Array<() => void>> = {};
    w.jQuery = (el: unknown) => ({
      on(events: string, fn: () => void) {
        for (const e of events.split(/\s+/)) {
          (handlers[e] ??= []).push(fn);
        }
        return this;
      },
      trigger(ev: string) {
        for (const fn of handlers[ev] ?? []) fn();
        return this;
      },
      _el: el,
    });
    w.eval(uxJs(27660));
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    await sleep(50);

    const form = w.document.querySelector("form.variations_form") as HTMLElement;
    expect(form.querySelectorAll(".cc-v1815-totals-callout").length).toBe(1);
    expect(form.querySelector(".cc-v1820-ssr")).toBeTruthy();

    const vid = form.querySelector("input.variation_id") as HTMLInputElement;
    const sel = form.querySelector("select") as HTMLSelectElement;
    const totals = form.querySelector(".wapf-product-totals") as HTMLElement;
    sel.value = "72";
    vid.value = "999";
    totals.textContent = "Product total: $1,200.00";
    totals.style.display = "";
    w.jQuery(form).trigger("found_variation");
    await sleep(20);
    const callout = form.querySelector(".cc-v1815-totals-callout") as HTMLElement;
    expect(callout.classList.contains("is-visible")).toBe(false);
    expect(form.querySelectorAll(".cc-v1815-totals-callout").length).toBe(1);

    vid.value = "0";
    sel.value = "";
    totals.textContent = "Product total: $0.00";
    w.jQuery(form).trigger("reset_data");
    await sleep(20);
    expect(callout.classList.contains("is-visible")).toBe(true);
    expect(form.querySelectorAll(".cc-v1815-totals-callout").length).toBe(1);
    dom.window.close();
  });
});

// silence unused import warning for createHash in some tooling
void createHash;
