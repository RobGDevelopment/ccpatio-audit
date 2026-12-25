/**
 * v1.8.19 storefront polish — unit, JSDOM, and real PHP 8.2 regression tests.
 *
 * rc1: the 5 video defect fixes + 52-PDP audit findings inside the two surviving live tags.
 * rc2 (Tier 1 + T1-6): native `change` on main pillow swatches, bounded pillow texture applies, accent
 *      re-click, cushion-after-pillow isolation, hard 3D gate, cross-tag flags, Ripple Table
 *      base-required unblock, and tag-signature / cover-CSS / forbidden-token guardrails pinned to rc1.
 *
 * The JSDOM cases run the exact script text the plugin prints. PrimeView's viewer and WAPF are modelled
 * from the live v1.8.18 measurements (one texture load per mesh entry, last request per material wins,
 * one vendor apply on the label-forwarded input click and one on `change`, `wapf-checked` follows `change`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- JSDOM windows and the PrimeView viewer are untyped here */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
} from "../src/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION, EXPECTED_ASSET_VER, EXPECTED_BUILD } from "./helpers/expected-hub-version";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "verify-secret",
});
const GUARD_ECHO =
  `echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
const UX_ECHO =
  `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
const GUARD_OPEN =
  `<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`;
const UX_CSS_OPEN =
  `<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`;
const UX_JS_OPEN =
  `<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`;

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
  return stripScriptTag(
    literalsBetween(GUARD_ECHO, `'})();</script>'`),
  ).replace("var MAP=;", `var MAP=${map};`);
})();

/** ux-polish as the PHP prints it, minus the two server-computed statements (PID and CC_W3D_META_ON). */
const UX_JS_RAW = stripScriptTag(
  literalsBetween(UX_ECHO, `'})();</script>'`),
);
/**
 * Fills in what PHP computes per request: `var PID=<id>;` and, when `w3dMetaOn` is given, the
 * `var CC_W3D_META_ON=<0|1>;` statement PHP emits right after it from the raw `_w3d_enabled` postmeta.
 */
function uxJs(pid: number, w3dMetaOn?: boolean): string {
  const meta = w3dMetaOn === undefined ? "" : `var CC_W3D_META_ON=${w3dMetaOn ? 1 : 0};`;
  return UX_JS_RAW.replace(/var PID=;/, `var PID=${pid};${meta}`);
}
const UX_JS = uxJs(30749);

const COVER_CSS = php.slice(
  php.indexOf("function ccpatio_hub_wapf_swatch_cover_css"),
  php.indexOf("function ccpatio_hub_3d_v2_storefront_enabled"),
);

const TRAY_JS = stripScriptTag(
  literalsBetween(
    `echo '<script>(function(){var wrap=document.currentScript&&document.currentScript.previousElementSibling;if(!wrap)return;var form=`,
    `})();</script>';`,
  ),
);
const DEKTON_JS = stripScriptTag(
  literalsBetween(
    `echo '<script>(function(){var marker=document.currentScript&&document.currentScript.previousElementSibling;if(!marker)return;var base=`,
    `})();</script>';`,
  ),
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TEX = (sku: string) => V1818_FAB_ASSETS[sku]!.texture;
const THUMB = (sku: string) => V1818_FAB_ASSETS[sku]!.thumb;
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/* ------------------------------------------------------------------ */
/* PrimeView viewer + WAPF models for JSDOM                            */
/* ------------------------------------------------------------------ */

type SetRec = {
  by: "hub" | "vendor";
  via: "applyMaterial" | "applySwatchTexture";
  material: string;
  target: string;
  url: string;
  atMs: number;
};
type Entry = {
  mesh: { name: string; isMesh: true; material: Material };
  material: Material;
};
type Material = { uuid: string; name: string; map: null | { image: { src: string } } };

/**
 * Round-daybed shaped PrimeView instance: Frame ×14, Cushion ×5, Pillow ×5 mesh entries, each group
 * sharing one material (as `9-BRAVADA-round-daybed-84-diameter-V6.obj` does). Every material set costs one
 * texture load per mesh entry; a newer request for the same material drops the older one when it lands.
 * Like PrimeView's `setRuntimeMaterial`, every set is also recorded in `runtimeMaterialOverrides[name]`
 * (the texture the viewer is currently asked to show); `noOverrides` models a viewer without that record.
 */
function makeFakeViewer(w: any, opts: { loadDelayMs?: number; pillowAccentMaterial?: boolean; noOverrides?: boolean } = {}) {
  const loadDelayMs = opts.loadDelayMs ?? 25;
  const overrides: Record<string, { texture: string }> = {};
  const group = (name: string, n: number): Entry[] => {
    const material: Material = { uuid: `uuid-${name}`, name, map: null };
    return Array.from({ length: n }, (_, i) => ({
      mesh: { name: `${name}_${String(i + 1).padStart(2, "0")}`, isMesh: true as const, material },
      material,
    }));
  };
  const index = new Map<string, Entry[]>([
    ["Frame", group("Frame", 14)],
    ["Cushion", group("Cushion", 5)],
    ["Pillow", group("Pillow", 5)],
  ]);
  if (opts.pillowAccentMaterial) index.set("Pillow_Accent", group("Pillow_Accent", 2));
  const sets: SetRec[] = [];
  const requestIds = new Map<string, number>();
  let loads = 0;
  let vendorDepth = 0;
  const t0 = Date.now();
  const setRuntimeMaterial = (material: string, url: string, via: SetRec["via"], target: string): boolean => {
    const entries = index.get(material);
    if (!entries || !entries.length || !url) return false;
    sets.push({ by: vendorDepth > 0 ? "vendor" : "hub", via, material, target, url, atMs: Date.now() - t0 });
    overrides[material] = { ...(overrides[material] ?? {}), texture: url };
    loads += entries.length;
    const id = (requestIds.get(material) ?? 0) + 1;
    requestIds.set(material, id);
    w.setTimeout(() => {
      if (requestIds.get(material) !== id) return;
      for (const e of entries) e.material.map = { image: { src: url } };
    }, loadDelayMs);
    return true;
  };
  const inst = {
    materialTargets: { cushion: "Cushion", pillows: "Pillow", frame: "Frame" } as Record<string, string>,
    materialIndex: index,
    runtimeMaterialOverrides: opts.noOverrides ? undefined : overrides,
    model: {
      traverse(fn: (o: unknown) => void) {
        for (const entries of index.values()) for (const e of entries) fn(e.mesh);
      },
    },
  };
  w.W3DViewer = {
    boot: () => inst,
    applySwatchTexture: (_v: unknown, url: string, target: string) =>
      setRuntimeMaterial(
        inst.materialTargets[String(target || "cushion")] ?? "",
        String(url || ""),
        "applySwatchTexture",
        String(target || ""),
      ),
    applyMaterial: (_v: unknown, name: string, settings: { texture?: string }) =>
      setRuntimeMaterial(String(name), String(settings?.texture || ""), "applyMaterial", ""),
  };
  return {
    inst,
    sets,
    maps: (material: string) => (index.get(material) ?? []).map((e) => e.material.map?.image.src ?? ""),
    loads: () => loads,
    reset() {
      sets.length = 0;
      loads = 0;
    },
    asVendor<T>(fn: () => T): T {
      vendorDepth++;
      try {
        return fn();
      } finally {
        vendorDepth--;
      }
    },
  };
}
type FakeViewer = ReturnType<typeof makeFakeViewer>;

/**
 * PrimeView frontend.js + WAPF, bubble phase like the live scripts: one `applySwatchTexture` on the
 * label-forwarded input click, one on `change`; WAPF moves `wapf-checked` on `change` only.
 */
function installVendorFrontend(w: any, fv: FakeViewer, opts: { misTargetPillowsAsCushion?: boolean } = {}) {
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
    let target = targetOf(inp);
    if (opts.misTargetPillowsAsCushion && target === "pillows") target = "cushion";
    fv.asVendor(() => w.W3DViewer.applySwatchTexture(viewer, hiresOf(inp), target));
  };
  const isSwatchInput = (t: EventTarget | null): t is HTMLInputElement =>
    t instanceof w.HTMLInputElement && !!(t as HTMLInputElement).closest(".wapf-swatch--image");
  d.addEventListener("click", (e) => {
    if (isSwatchInput(e.target)) apply(e.target);
  });
  d.addEventListener("change", (e) => {
    if (isSwatchInput(e.target)) apply(e.target);
  });
  d.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    const sw = t.closest?.(".wapf-swatch");
    const box = sw?.closest(".wapf-field-container");
    if (!sw || !box) return;
    box.querySelectorAll(".wapf-swatch.wapf-checked").forEach((x) => x.classList.remove("wapf-checked"));
    if (t.checked) sw.classList.add("wapf-checked");
  });
}

/** Live WAPF image-swatch markup: the radio sits inside a <label>, so a click on the chip forwards to it. */
function wapfSwatch(id: string, group: string, label: string, checked = false): string {
  return `<div class="wapf-swatch wapf-swatch--image wapf-single-select${checked ? " wapf-checked" : ""}" id="${id}"><label aria-label="${label}"><input type="radio" name="wapf[${group}]" value="${id}" data-wapf-label="${label}"${checked ? " checked" : ""} /><div class="apf-pick-box"><img alt="${label}" src="https://www.ccpatio.com/wp-content/uploads/2026/12/${id}-512.jpg" /></div></label><div class="wapf-swatch-label">${label}</div></div>`;
}

const TRAY_HTML = `<div class="ccpatio-storefront-addons" data-arm-count="0">
  <div class="ccpatio-addon-row"><label><input type="checkbox" class="ccpatio-addon-cb" id="throw-cb" data-sku="FIN-SQB-MIS-23X23" data-throw-pillow="1" data-price="95" data-pricing-mode="flat" data-single-qty="0" /></label></div>
  <div class="ccpatio-pillow-fabric" id="ccpatio-pillow-fabric" hidden>
    <button type="button" class="ccpatio-pillow-mode-btn is-active" data-mode="match" id="mode-match">Match Cushion Fabric (Included)</button>
    <button type="button" class="ccpatio-pillow-mode-btn" data-mode="accent" id="mode-accent">Choose Accent Fabric</button>
    <input type="hidden" class="ccpatio-pillow-fabric-mode" value="match" /><input type="hidden" class="ccpatio-pillow-fabric-sku" value="" />
    <input type="hidden" class="ccpatio-pillow-fabric-label" value="" /><input type="hidden" class="ccpatio-pillow-fabric-tier" value="" />
    <div class="ccpatio-pillow-fabric-grids" hidden>
      <button type="button" class="ccpatio-pillow-swatch" id="acc-nav" data-sku="FAB-CAN-NAV" data-label="Canvas Navy" data-tier="Sunbrella" data-swatch-url="${THUMB("FAB-CAN-NAV")}" data-texture-url="${TEX("FAB-CAN-NAV")}"><img src="${THUMB("FAB-CAN-NAV")}" /></button>
      <button type="button" class="ccpatio-pillow-swatch" id="acc-hen" data-sku="FAB-CAN-HEN" data-label="Canvas Henna" data-tier="Sunbrella" data-swatch-url="${THUMB("FAB-CAN-HEN")}" data-texture-url="${TEX("FAB-CAN-HEN")}"><img src="${THUMB("FAB-CAN-HEN")}" /></button>
    </div>
    <p class="ccpatio-pillow-fabric-selected"></p><p class="ccpatio-pillow-fabric-error" hidden></p>
  </div><p class="ccpatio-addons-subtotal" data-base="8415"></p></div>`;

type DaybedOpts = {
  tray?: boolean;
  loadDelayMs?: number;
  misTargetPillowsAsCushion?: boolean;
  pillowAccentMaterial?: boolean;
  noOverrides?: boolean;
  checkedPillow?: "pil-cab" | "pil-pap";
};

/**
 * #30749-shaped PDP: Frame / Fabric→Sunbrella (cushion) / Pillow→Sunbrella (pillows) WAPF fields with the
 * classes the live fields carry, a booted viewer, and optionally the Optional Add-Ons pillow tray.
 */
function mountDaybed(opts: DaybedOpts = {}) {
  const html = `<!doctype html><html><body class="postid-30749">
    <div class="woocommerce-product-gallery w3d-viewer-active">
      <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div>
    </div>
    <form class="cart"><div class="wapf-wrapper">
      <div class="wapf-field-container w3d-target-cushion" id="f-fabric"><div class="wapf-field-label">Fabric *</div>
        <div class="wapf-swatch"><label><input type="radio" name="wapf[fece4fa]" value="an5p1" data-wapf-label="Premium Sunbrella®" checked /></label></div></div>
      <div class="wapf-field-container w3d-target-cushion" id="f-cushion"><div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
        ${wapfSwatch("cush-nav", "293c0e6", "Canvas Navy")}${wapfSwatch("cush-bla", "293c0e6", "Canvas Black")}${wapfSwatch("cush-whi", "293c0e6", "Canvas White")}</div>
      <div class="wapf-field-container w3d-target-pillows" id="f-pillow"><div class="wapf-field-label">Pillow *</div>
        <div class="wapf-swatch"><label><input type="radio" name="wapf[f52c2bf]" value="bcp7s" data-wapf-label="Premium Sunbrella®" checked /></label></div></div>
      <div class="wapf-field-container w3d-target-pillows" id="f-pillow-sun"><div class="wapf-field-label">Premium Sunbrella® Fabrics *</div>
        ${wapfSwatch("pil-cab", "e2cb2e0", "Cabana Classic", opts.checkedPillow === "pil-cab")}${wapfSwatch("pil-pap", "e2cb2e0", "Heritage Papyrus", opts.checkedPillow === "pil-pap")}</div>
    </div>${opts.tray ? `${TRAY_HTML}<script>${TRAY_JS}</script>` : ""}</form>
  </body></html>`;
  const dom = new JSDOM(html, {
    runScripts: opts.tray ? "dangerously" : "outside-only",
    pretendToBeVisual: true,
    url: "https://www.ccpatio.com/product/bravada-round-daybed/",
  });
  const w = dom.window as any;
  const d: Document = w.document;
  const fv = makeFakeViewer(w, { loadDelayMs: opts.loadDelayMs, pillowAccentMaterial: opts.pillowAccentMaterial, noOverrides: opts.noOverrides });
  const changes: Array<{ id: string; trusted: boolean; checked: boolean }> = [];
  d.addEventListener(
    "change",
    (e) => {
      const t = e.target as HTMLInputElement;
      const sw = t.closest?.(".wapf-swatch--image");
      if (sw) changes.push({ id: sw.id, trusted: e.isTrusted, checked: t.checked });
    },
    true,
  );
  w.eval(GUARD_JS);
  installVendorFrontend(w, fv, { misTargetPillowsAsCushion: opts.misTargetPillowsAsCushion });
  /** A real pointer gesture on the swatch chip: pointerdown, mousedown, mouseup, then the click. */
  const click = (id: string) => {
    const el = d.getElementById(id)!;
    const chip = (el.querySelector("img") as HTMLElement | null) ?? el;
    const init = { bubbles: true, cancelable: true, composed: true };
    chip.dispatchEvent(new w.MouseEvent("pointerdown", init));
    chip.dispatchEvent(new w.MouseEvent("mousedown", init));
    chip.dispatchEvent(new w.MouseEvent("mouseup", init));
    chip.click();
  };
  return { dom, w, d, fv, changes, click, close: () => dom.window.close() };
}

const all5 = (url: string) => [url, url, url, url, url];

describe("v1.8.19-rc1 — version, air-gap, surviving-tag contracts", () => {
  it("bumps version cleanly while preserving vendor & v2 boundaries", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(php).toContain(`content="${EXPECTED_HUB_VERSION}-${HUB_SHIPPING_PLUGIN_BUILD}"`);
    expect(php).toContain("define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );");
    expect(php).toContain("define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );");
    expect(php).toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );");
    expect(php).toContain('ccpatio-viewer-3d');
    expect(php).toContain('ccpatio-3d-bridge');
  });

  it("compiles extracted legacy swatch guard JS cleanly", () => {
    // eslint-disable-next-line no-new-func
    expect(() => new Function(GUARD_JS)).not.toThrow();
    // eslint-disable-next-line no-new-func
    expect(() => new Function(UX_JS)).not.toThrow();
    // eslint-disable-next-line no-new-func
    expect(() => new Function(uxJs(30749, true))).not.toThrow();
  });

  it("suppresses WAPF black hover popup in CSS while preserving 72x72 pillow preview classes", () => {
    expect(COVER_CSS).toContain(".wttw");
    expect(COVER_CSS).toContain(".tt-img");
    expect(COVER_CSS).toContain(".wapf-ttp");
    expect(COVER_CSS).toContain("display:none!important");
    expect(COVER_CSS).not.toContain("ccpatio-pillow-fabric-preview-card");
    expect(COVER_CSS).not.toContain("ccpatio-pillow-fabric-preview-loupe");
  });

  it("updates FAB-PRE-FAW physical repeat to 23 inches for 8in horizontal motif", () => {
    expect(GUARD_JS).toContain('"FAB-PRE-FAW":23');
  });
});

describe("v1.8.19-rc1 — JSDOM behavioral verification (inside #ccpatio-legacy-w3d-swatch-guard alone)", () => {
  it("resolves Cast Ash -> FAB-CRU-ASH (JS + PHP finish resolver) and binds Tenjam Finishes", () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="w3d-material-selector"><button type="button" data-w3d-material-target="cushion">Cushion</button></div>
        <div class="wapf-field-container"><label class="wapf-field-label">Sunbrella Fabrics *</label>
          <div class="wapf-swatch wapf-swatch--image" id="cast-ash">
            <img src="https://www.ccpatio.com/wp-content/uploads/2026/12/unknown-512.jpg" />
            <input type="radio" data-wapf-label="Cast Ash" value="cast-ash" />
          </div>
        </div>
        <div class="wapf-field-container"><label class="wapf-field-label">Available Finishes &amp; Colors *</label>
          <div class="wapf-swatch wapf-swatch--image" id="tenjam" data-zoom-url="https://www.ccpatio.com/wp-content/uploads/2026/12/tenjam-bone.jpg">
            <img src="https://www.ccpatio.com/wp-content/uploads/2026/12/tenjam-bone-150.jpg" />
            <input type="radio" data-wapf-label="Bone" value="bone" />
          </div>
        </div>
      </body></html>`,
      { runScripts: "outside-only", url: "https://www.ccpatio.com/product/ripple-table/" },
    );
    const w = dom.window as unknown as Window & { eval: (s: string) => void };
    w.eval(GUARD_JS);

    const castSw = w.document.getElementById("cast-ash")!;
    const castInp = castSw.querySelector("input")!;
    expect(castInp.getAttribute("data-w3d-hires")).toBe(
      "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg",
    );
    expect(castSw.querySelector("img")!.getAttribute("src")).toContain("FAB-CRU-ASH/swatch-512-");

    const tjmBox = w.document.getElementById("tenjam")!.closest(".wapf-field-container")!;
    expect(tjmBox.classList.contains("w3d-target-cushion")).toBe(true);
    expect(w.document.getElementById("tenjam")!.getAttribute("data-w3d-hires")).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/12/tenjam-bone.jpg",
    );
    expect(w.document.querySelector(".main-header")).not.toBeNull();
    expect(w.document.querySelector('[data-w3d-material-target="cushion"]')!.textContent).toBe("Molded Finish");
    dom.window.close();
  });

  it("relabels [Cushion] pill to [Tabletop] on table PDPs without upholstery", () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="w3d-material-selector"><button type="button" data-w3d-material-target="cushion">Cushion</button></div>
        <div class="wapf-field-container"><label class="wapf-field-label">Dekton® Tabletop *</label></div>
        <div class="wapf-field-container"><label class="wapf-field-label">Powder-Coated Frames *</label></div>
      </body></html>`,
      { runScripts: "outside-only", url: "https://www.ccpatio.com/product/bravada-coffee-table/" },
    );
    const w = dom.window as unknown as Window & { eval: (s: string) => void };
    w.eval(GUARD_JS);
    const btn = w.document.querySelector('[data-w3d-material-target="cushion"]')!;
    expect(btn.textContent).toBe("Tabletop");
    expect(btn.getAttribute("data-w3d-material-target")).toBe("cushion");
    dom.window.close();
  });

  it("recolors all pillow material groups on main Pillow pick, splits accent-only when present, and restores on match", async () => {
    // Live WAPF markup: the radio is inside a <label>, so the chip click reaches it and fires `change`.
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="woocommerce-product-gallery w3d-viewer-active">
          <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div>
        </div>
        <div class="wapf-field-container"><label class="wapf-field-label">Pillow Fabric *</label>
          ${wapfSwatch("pil-cab", "pillow", "Cabana Classic")}
        </div>
      </body></html>`,
      { runScripts: "outside-only", pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-round-daybed/" },
    );
    const w = dom.window as any;
    const applied: Array<{ mat?: string; target?: string; url: string; textureScale?: number; color?: string }> = [];
    const mats = new Map<string, unknown>([
      ["Cushion", [{ mesh: {}, material: { uuid: "u-c", name: "Cushion" } }]],
      ["Pillow", [{ mesh: {}, material: { uuid: "u-p1", name: "Pillow" } }]],
      ["Pillow_Accent", [{ mesh: {}, material: { uuid: "u-p2", name: "Pillow_Accent" } }]],
    ]);
    const inst = {
      materialTargets: { cushion: "Cushion", pillows: "Pillow", frame: "Frame" },
      materialIndex: mats,
      model: { traverse() {} },
    };
    w.W3DViewer = {
      boot: () => inst,
      applySwatchTexture: (_v: unknown, url: string, target: string) => {
        applied.push({ target, url });
        return true;
      },
      applyMaterial: (_v: unknown, mat: string, settings: { color?: string; texture?: string; textureScale?: number }) => {
        expect(typeof settings).toBe("object");
        expect(settings).not.toBeNull();
        expect(settings.color).toBe("#ffffff");
        expect(typeof settings.texture).toBe("string");
        expect(typeof settings.textureScale).toBe("number");
        applied.push({ mat, url: String(settings.texture || ""), textureScale: settings.textureScale, color: settings.color });
        return true;
      },
    };
    w.eval(GUARD_JS);

    (w.document.querySelector("#pil-cab img") as HTMLElement).click();
    await sleep(160);
    expect(applied.some((a) => a.mat === "Pillow" && a.url.includes("FAB-CAB-CLA") && a.textureScale === 6.81)).toBe(true);
    expect(applied.some((a) => a.mat === "Pillow_Accent" && a.url.includes("FAB-CAB-CLA") && a.textureScale === 6.81)).toBe(true);

    applied.length = 0;
    w.document.dispatchEvent(
      new w.CustomEvent("ccpatio:pillow-fabric", {
        bubbles: true,
        detail: { mode: "accent", sku: "FAB-CAN-NAV", textureUrl: "https://example.com/FAB-CAN-NAV.jpg" },
      }),
    );
    await sleep(160);
    // Dedicated Pillow_Accent material gets accent without clobbering outer Pillow
    expect(applied.some((a) => a.mat === "Pillow_Accent" && a.url.includes("FAB-CAN-NAV"))).toBe(true);
    expect(applied.some((a) => a.mat === "Pillow" && a.url.includes("FAB-CAN-NAV"))).toBe(false);

    applied.length = 0;
    w.document.dispatchEvent(
      new w.CustomEvent("ccpatio:pillow-fabric", {
        bubbles: true,
        detail: { mode: "match", cleared: true },
      }),
    );
    await sleep(160);
    expect(applied.some((a) => a.mat === "Pillow" && a.url.includes("FAB-CAB-CLA"))).toBe(true);
    expect(applied.some((a) => a.mat === "Pillow_Accent" && a.url.includes("FAB-CAB-CLA"))).toBe(true);
    dom.window.close();
  });

  it("enforces Cauchy-Schwarz rTarget camera clamp & safe camera.near without mutating touchAction or OrbitControls enable flags", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="woocommerce-product-gallery w3d-viewer-active">
          <div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}">
            <canvas style="touch-action: none;"></canvas>
          </div>
        </div>
      </body></html>`,
      { runScripts: "outside-only", pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-coffee-table/" },
    );
    const w = dom.window as any;
    type V = { x: number; y: number; z: number };
    const box = (min: V, max: V) => ({
      min: { ...min },
      max: { ...max },
      clone() { return box(this.min, this.max); },
      applyMatrix4() { return this; },
      union(b: { min: V; max: V }) {
        this.min = { x: Math.min(this.min.x, b.min.x), y: Math.min(this.min.y, b.min.y), z: Math.min(this.min.z, b.min.z) };
        this.max = { x: Math.max(this.max.x, b.max.x), y: Math.max(this.max.y, b.max.y), z: Math.max(this.max.z, b.max.z) };
        return this;
      },
    });
    const meshes = [
      { isMesh: true, matrixWorld: {}, geometry: { boundingBox: box({ x: -24, y: 0, z: -24 }, { x: 24, y: 18, z: 24 }) } },
    ];
    const controls = {
      minDistance: 20,
      maxDistance: 500,
      enableZoom: true,
      enableRotate: true,
      enablePan: false,
      target: { x: 0, y: 9, z: 0 },
      addEventListener() {},
      update() {},
    };
    const camera = {
      near: 1.5,
      projUpdates: 0,
      updateProjectionMatrix() { this.projUpdates++; },
      position: { x: 0, y: 9, z: 12, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
    };
    let bootCalls = 0;
    let renderCalls = 0;
    const inst = {
      model: { updateMatrixWorld() {}, traverse(fn: (o: unknown) => void) { meshes.forEach(fn); } },
      controls,
      camera,
      scene: {},
      renderer: { render() { renderCalls++; } },
    };
    w.W3DViewer = { boot: () => { bootCalls++; return inst; }, applySwatchTexture: () => true };
    w.eval(GUARD_JS);
    w.document.querySelector(".w3d-viewer")!.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(160);

    const rTarget = Math.hypot(24, 9, 24);
    expect(camera.near).toBeCloseTo(Math.max(rTarget * 0.0025, 0.005), 4);
    expect(camera.projUpdates).toBeGreaterThan(0);
    expect(controls.minDistance).toBeGreaterThanOrEqual(1.18 * rTarget + 2 * camera.near - 1e-4);
    expect(controls.enableZoom).toBe(true);
    expect(controls.enableRotate).toBe(true);
    expect(controls.enablePan).toBe(false);
    expect((w.document.querySelector("canvas") as HTMLElement).style.touchAction).toBe("none");
    // Ensure non-reentrant boot/clamp (no infinite setTimeout/render loop)
    expect(bootCalls).toBeLessThanOrEqual(3);
    expect(renderCalls).toBeLessThanOrEqual(2);
    dom.window.close();
  });
});

/* ------------------------------------------------------------------ */
/* rc2 — T1-1 / T1-2 / T1-3: main pillow swatch controller             */
/* ------------------------------------------------------------------ */

describe("v1.8.19-rc2 — T1-1 main pillow swatch keeps the native change", () => {
  it("a main pillow swatch click fires exactly one trusted change and wapf-checked moves to it", async () => {
    const m = mountDaybed({ checkedPillow: "pil-pap" });
    const pap = m.d.querySelector("#pil-pap input") as HTMLInputElement;
    const cab = m.d.querySelector("#pil-cab input") as HTMLInputElement;
    expect(pap.checked).toBe(true);
    expect(m.d.getElementById("pil-pap")!.classList.contains("wapf-checked")).toBe(true);

    m.click("pil-cab");
    await sleep(60);

    const cabChanges = m.changes.filter((c) => c.id === "pil-cab");
    expect(cabChanges).toEqual([{ id: "pil-cab", trusted: true, checked: true }]);
    expect(m.changes.filter((c) => !c.trusted)).toEqual([]);
    expect(cab.checked).toBe(true);
    expect(pap.checked).toBe(false);
    expect(m.d.getElementById("pil-cab")!.classList.contains("wapf-checked")).toBe(true);
    expect(m.d.getElementById("pil-pap")!.classList.contains("wapf-checked")).toBe(false);
    expect(m.d.querySelectorAll("#f-pillow-sun .wapf-checked")).toHaveLength(1);
    m.close();
  });

  it("the guard never writes input.checked itself", () => {
    expect(GUARD_JS).not.toMatch(/\.checked\s*=[^=]/);
  });

  it("re-clicking the already selected main pillow swatch re-applies it once (no change event exists to act on)", async () => {
    const m = mountDaybed();
    m.click("pil-cab");
    await sleep(500);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    m.changes.length = 0;
    m.fv.reset();
    await sleep(350); // past the 600 ms same-action window
    m.click("pil-cab");
    await sleep(500);
    expect(m.changes).toEqual([]);
    const hub = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow");
    expect(hub).toHaveLength(1);
    expect(hub[0]!.url).toBe(TEX("FAB-CAB-CLA"));
    m.close();
  });
});

describe("v1.8.19-rc2 — T1-2 one main pillow click stays inside the texture budget", () => {
  it("fast texture loads: 1 Hub pillow apply, no re-apply, at most 1 cushion restore, ≤ 25 loads (live v1.8.18: 60)", async () => {
    const m = mountDaybed();
    m.click("cush-nav");
    await sleep(500);
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.fv.reset();

    m.click("pil-cab");
    await sleep(1300);

    const hubPillow = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow");
    const hubCushion = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Cushion");
    const vendor = m.fv.sets.filter((s) => s.by === "vendor");
    // v1.8.20: wrapApplyCors coalesces PrimeView click+change into one apply within 400 ms.
    expect(vendor.map((s) => `${s.material}<-${s.url}`)).toEqual([`Pillow<-${TEX("FAB-CAB-CLA")}`]);
    expect(hubPillow.map((s) => s.url)).toEqual([TEX("FAB-CAB-CLA")]);
    expect(hubCushion.length).toBeLessThanOrEqual(1);
    expect(hubCushion.every((s) => s.url === TEX("FAB-CAN-NAV"))).toBe(true);
    // No generic forceApply for pillow events: the only applySwatchTexture calls are the vendor's
    // coalesced apply plus the single cushion restore.
    expect(m.fv.sets.filter((s) => s.by === "hub" && s.via === "applySwatchTexture" && s.target === "pillows")).toEqual([]);
    expect(m.fv.sets.length).toBeLessThanOrEqual(4);
    expect(m.fv.loads()).toBeLessThanOrEqual(25);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    expect(m.fv.maps("Frame").every((src) => src === "")).toBe(true);
    m.close();
  });

  it("slow texture loads: a pick that is still loading at 300 ms is not re-applied (the pending request is already it)", async () => {
    const m = mountDaybed({ loadDelayMs: 500 });
    m.click("cush-nav");
    await sleep(900);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(450);
    // 300 ms after the Hub apply the texture has not landed yet …
    expect(m.fv.maps("Pillow").every((src) => src === "")).toBe(true);
    await sleep(1250);

    // … and the Hub did not restart the load: one apply, 20 loads (2 vendor + 1 Hub + 1 cushion restore).
    const hubPillow = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow");
    expect(hubPillow.map((s) => s.url)).toEqual([TEX("FAB-CAB-CLA")]);
    expect(m.fv.sets.filter((s) => s.by === "hub" && s.material === "Cushion").length).toBeLessThanOrEqual(1);
    expect(m.fv.loads()).toBeLessThanOrEqual(20);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.close();
  });

  it("pillow material overwritten by another texture: exactly 1 conditional re-apply at ~300 ms, never more", async () => {
    const m = mountDaybed({ loadDelayMs: 60 });
    m.click("cush-nav");
    await sleep(500);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(150);
    // Something else paints the pillows after the Hub apply (a stale vendor apply, another script).
    const viewer = m.d.querySelector("[data-w3d-config]");
    m.fv.asVendor(() => m.w.W3DViewer.applyMaterial(viewer, "Pillow", { texture: TEX("FAB-CAN-BLA") }));
    await sleep(1500);

    const hubPillow = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow");
    expect(hubPillow.map((s) => s.url)).toEqual([TEX("FAB-CAB-CLA"), TEX("FAB-CAB-CLA")]);
    expect(hubPillow[1]!.atMs - hubPillow[0]!.atMs).toBeGreaterThanOrEqual(250);
    expect(hubPillow[1]!.atMs - hubPillow[0]!.atMs).toBeLessThanOrEqual(450);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.close();
  });

  it("viewer that does not expose its pending material (no runtimeMaterialOverrides): falls back to 1 re-apply when the maps lag", async () => {
    const m = mountDaybed({ loadDelayMs: 500, noOverrides: true });
    m.click("cush-nav");
    await sleep(900);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(1700);

    const hubPillow = m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow");
    expect(hubPillow.map((s) => s.url)).toEqual([TEX("FAB-CAB-CLA"), TEX("FAB-CAB-CLA")]);
    expect(hubPillow[1]!.atMs - hubPillow[0]!.atMs).toBeGreaterThanOrEqual(250);
    expect(hubPillow[1]!.atMs - hubPillow[0]!.atMs).toBeLessThanOrEqual(450);
    expect(m.fv.sets.filter((s) => s.by === "hub" && s.material === "Cushion").length).toBeLessThanOrEqual(1);
    expect(m.fv.loads()).toBeLessThanOrEqual(25);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.close();
  });

  it("a busy main thread (timers ~900 ms late, e.g. texture uploads) still restores the cushion once per pick", async () => {
    const m = mountDaybed();
    m.click("cush-nav");
    await sleep(500);
    m.fv.reset();

    m.click("pil-cab");
    // The main thread stalls right after the click, so the 40/50/90 ms timers all fire late.
    const until = Date.now() + 900;
    while (Date.now() < until) {
      /* busy */
    }
    await sleep(1500);

    const cushionSets = m.fv.sets.filter((s) => s.material === "Cushion");
    expect(cushionSets.map((s) => `${s.by}:${s.url}`)).toEqual([`hub:${TEX("FAB-CAN-NAV")}`]);
    expect(m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow")).toHaveLength(1);
    expect(m.fv.loads()).toBeLessThanOrEqual(20);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.close();
  });

  it("a vendor apply aimed at the cushion during a pillow pick lands on the pillows, with one cushion restore", async () => {
    const m = mountDaybed({ misTargetPillowsAsCushion: true });
    m.click("cush-nav");
    await sleep(500);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(1300);

    expect(m.fv.sets.filter((s) => s.material === "Cushion" && s.url === TEX("FAB-CAB-CLA"))).toEqual([]);
    const cushionSets = m.fv.sets.filter((s) => s.material === "Cushion");
    expect(cushionSets.length).toBeLessThanOrEqual(1);
    expect(cushionSets.every((s) => s.by === "hub" && s.url === TEX("FAB-CAN-NAV"))).toBe(true);
    expect(m.fv.loads()).toBeLessThanOrEqual(25);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    m.close();
  });

  it("a press on a cushion swatch that never becomes a click (touch scroll) is not what the cushion is restored to", async () => {
    const m = mountDaybed();
    m.click("cush-nav");
    await sleep(500);
    // A finger lands on another cushion chip while scrolling: pointerdown only — no click, no change.
    m.d.querySelector("#cush-whi img")!.dispatchEvent(new m.w.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    expect((m.d.querySelector("#cush-nav input") as HTMLInputElement).checked).toBe(true);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(1300);

    expect(m.fv.sets.filter((s) => s.material === "Cushion" && s.url !== TEX("FAB-CAN-NAV"))).toEqual([]);
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-NAV")));
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    m.close();
  });

  it("a late viewer boot re-applies the pending pillow pick once, not once per load event and timer", async () => {
    const m = mountDaybed();
    const viewer = m.d.querySelector("[data-w3d-config]") as HTMLElement;
    // The shopper picks a pillow fabric before the 3D view is opened.
    viewer.removeAttribute("data-w3d-booted");
    viewer.classList.remove("is-loaded");
    m.click("pil-cab");
    await sleep(500);
    expect(m.fv.sets.filter((s) => s.by === "hub")).toEqual([]);
    m.fv.reset();

    viewer.setAttribute("data-w3d-booted", "yes");
    viewer.classList.add("is-loaded");
    viewer.dispatchEvent(new m.w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    viewer.dispatchEvent(new m.w.CustomEvent("w3d-viewer-ready", { bubbles: true }));
    await sleep(1300);

    expect(m.fv.sets.filter((s) => s.by === "hub" && s.material === "Pillow").map((s) => s.url)).toEqual([
      TEX("FAB-CAB-CLA"),
    ]);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    m.close();
  });

  it("a cushion swatch clicked right after a pillow swatch (<800 ms) recolors the cushion and never the pillows", async () => {
    const m = mountDaybed();
    m.click("cush-bla");
    await sleep(500);
    m.fv.reset();

    m.click("pil-cab");
    await sleep(120);
    m.click("cush-whi");
    await sleep(1400);

    expect(m.fv.sets.filter((s) => s.material === "Pillow" && s.url !== TEX("FAB-CAB-CLA"))).toEqual([]);
    expect(m.fv.sets.filter((s) => s.material === "Cushion" && s.url === TEX("FAB-CAB-CLA"))).toEqual([]);
    expect(m.fv.maps("Pillow")).toEqual(all5(TEX("FAB-CAB-CLA")));
    expect(m.fv.maps("Cushion")).toEqual(all5(TEX("FAB-CAN-WHI")));
    expect((m.d.querySelector("#cush-whi input") as HTMLInputElement).checked).toBe(true);
    expect((m.d.querySelector("#pil-cab input") as HTMLInputElement).checked).toBe(true);
    m.close();
  });
});

describe("v1.8.19-rc2 — T1-3 pillow preview state machine (last explicit click wins)", () => {
  it("Accent X -> Main -> same Accent X re-applies; other Accent, Match and cleared all restore correctly", async () => {
    const m = mountDaybed({ tray: true });
    const { d, fv } = m;
    const tray = () => ({
      mode: (d.querySelector(".ccpatio-pillow-fabric-mode") as HTMLInputElement).value,
      sku: (d.querySelector(".ccpatio-pillow-fabric-sku") as HTMLInputElement).value,
    });
    const NAV = TEX("FAB-CAN-NAV");
    const HEN = TEX("FAB-CAN-HEN");
    const CAB = TEX("FAB-CAB-CLA");
    const PAP = TEX("FAB-HER-PAP");
    const BLA = TEX("FAB-CAN-BLA");
    const step = async (ms = 450) => {
      await sleep(ms);
    };

    m.click("cush-bla");
    await step();
    m.click("pil-pap");
    await step();
    expect(fv.maps("Pillow")).toEqual(all5(PAP));

    (d.getElementById("throw-cb") as HTMLInputElement).click();
    await step(250);
    expect(tray()).toEqual({ mode: "match", sku: "" });
    expect(fv.maps("Pillow")).toEqual(all5(PAP));

    (d.getElementById("mode-accent") as HTMLElement).click();
    (d.getElementById("acc-nav") as HTMLElement).click();
    await step();
    expect(tray()).toEqual({ mode: "accent", sku: "FAB-CAN-NAV" });
    expect(fv.maps("Pillow")).toEqual(all5(NAV)); // Accent X

    m.click("pil-cab");
    await step(700); // includes the tray's own re-dispatch of the unchanged accent at +120 / +400 ms
    expect(tray()).toEqual({ mode: "accent", sku: "FAB-CAN-NAV" });
    expect(fv.maps("Pillow")).toEqual(all5(CAB)); // Main wins; the automatic re-dispatch stays deduped

    (d.getElementById("acc-nav") as HTMLElement).click();
    await step();
    expect(fv.maps("Pillow")).toEqual(all5(NAV)); // same Accent X, explicit re-click

    (d.getElementById("acc-hen") as HTMLElement).click();
    await step();
    expect(tray()).toEqual({ mode: "accent", sku: "FAB-CAN-HEN" });
    expect(fv.maps("Pillow")).toEqual(all5(HEN)); // other Accent

    (d.getElementById("mode-match") as HTMLElement).click();
    await step();
    expect(tray()).toEqual({ mode: "match", sku: "" });
    expect(fv.maps("Pillow")).toEqual(all5(CAB)); // Match -> last main pillow fabric

    (d.getElementById("mode-accent") as HTMLElement).click();
    (d.getElementById("acc-nav") as HTMLElement).click();
    await step();
    expect(fv.maps("Pillow")).toEqual(all5(NAV));
    (d.getElementById("throw-cb") as HTMLInputElement).click();
    await step();
    expect(tray()).toEqual({ mode: "match", sku: "" });
    expect(fv.maps("Pillow")).toEqual(all5(CAB)); // cleared -> last main pillow fabric

    expect(fv.maps("Cushion")).toEqual(all5(BLA));
    expect(fv.sets.filter((s) => s.material === "Cushion" && s.url !== BLA)).toEqual([]);
    expect(fv.maps("Frame").every((src) => src === "")).toBe(true);
    m.close();
  });

  it("the tray's automatic re-dispatches are still deduped (one apply per explicit accent click)", async () => {
    const m = mountDaybed({ tray: true });
    const { d, fv } = m;
    (d.getElementById("throw-cb") as HTMLInputElement).click();
    (d.getElementById("mode-accent") as HTMLElement).click();
    await sleep(200);
    fv.reset();
    (d.getElementById("acc-nav") as HTMLElement).click();
    await sleep(450);
    // An unrelated form change makes the tray re-dispatch the same accent twice (+120 ms, +400 ms).
    (d.querySelector('#f-fabric input[type="radio"]') as HTMLInputElement).dispatchEvent(
      new m.w.Event("change", { bubbles: true }),
    );
    await sleep(700);
    expect(fv.sets.filter((s) => s.material === "Pillow").map((s) => s.url)).toEqual([TEX("FAB-CAN-NAV")]);
    m.close();
  });
});

/* ------------------------------------------------------------------ */
/* rc2 — T1-4 / T1-5: ux-polish 3D gate and cross-tag flags            */
/* ------------------------------------------------------------------ */

type V3 = { x: number; y: number; z: number };
function clampFixture() {
  const box = (min: V3, max: V3) => ({
    min: { ...min },
    max: { ...max },
    clone() {
      return box(this.min, this.max);
    },
    applyMatrix4() {
      return this;
    },
    union(b: { min: V3; max: V3 }) {
      this.min = { x: Math.min(this.min.x, b.min.x), y: Math.min(this.min.y, b.min.y), z: Math.min(this.min.z, b.min.z) };
      this.max = { x: Math.max(this.max.x, b.max.x), y: Math.max(this.max.y, b.max.y), z: Math.max(this.max.z, b.max.z) };
      return this;
    },
  });
  const meshes = [
    { isMesh: true, matrixWorld: {}, geometry: { boundingBox: box({ x: -42, y: 0, z: -17 }, { x: 42, y: 31, z: 17 }) } },
  ];
  const controls = { minDistance: 26.2, maxDistance: 900, target: { x: 0, y: 15.5, z: 0 }, updates: 0, update() { this.updates++; } };
  const camera = { position: { x: 0, y: 15.5, z: 20, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } } };
  const inst = { model: { updateMatrixWorld() {}, traverse(fn: (o: unknown) => void) { meshes.forEach(fn); } }, controls, camera };
  return { inst, controls };
}
const VIEWER_PDP = `<!doctype html><html><body class="postid-27687"><div class="woocommerce-product-gallery w3d-viewer-active"><div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-booted="yes" data-w3d-config="{}"></div></div><form class="cart"></form></body></html>`;
const jsdomOpts = { runScripts: "outside-only" as const, pretendToBeVisual: true, url: "https://www.ccpatio.com/product/bravada-corner-chaise/" };

describe("v1.8.19-rc2 — T1-5 ux-polish honors the guard's cross-tag flags", () => {
  it("__ccpatioCamClampV1819 set: ux-polish binds no camera clamp (no listener, no interval, no clamp)", async () => {
    const dom = new JSDOM(VIEWER_PDP, jsdomOpts);
    const w = dom.window as any;
    const { inst, controls } = clampFixture();
    w.__ccpatioCamClampV1819 = 1;
    w.W3DViewer = { boot: () => inst, applySwatchTexture: () => true };
    let modelLoadedListeners = 0;
    const add = w.document.addEventListener.bind(w.document);
    w.document.addEventListener = (type: string, ...rest: unknown[]) => {
      if (type === "w3d-model-loaded") modelLoadedListeners++;
      return add(type, ...rest);
    };
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    const viewer = w.document.querySelector(".w3d-viewer--product-gallery")!;
    viewer.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(700); // one full tick of the 500 ms clamp interval ux-polish would otherwise run
    expect(modelLoadedListeners).toBe(0);
    expect(controls.minDistance).toBe(26.2);
    expect(controls.updates).toBe(0);
    expect(viewer.hasAttribute("data-cc-min-distance")).toBe(false);
    dom.window.close();
  });

  it("__ccpatioPillowCtrlV1819 set: ux-polish never wraps applySwatchTexture (boot and window load)", () => {
    const dom = new JSDOM(VIEWER_PDP, jsdomOpts);
    const w = dom.window as any;
    const apply = () => true;
    w.__ccpatioPillowCtrlV1819 = 1;
    w.W3DViewer = { boot: () => null, applySwatchTexture: apply };
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    w.dispatchEvent(new w.Event("load"));
    expect(w.W3DViewer.__ccPillowIsoGuard).toBeUndefined();
    expect(w.W3DViewer.applySwatchTexture).toBe(apply);
    dom.window.close();
  });

  it("flags unset (guard tag absent): ux-polish still clamps and still arms its own isolation wrapper", async () => {
    const dom = new JSDOM(VIEWER_PDP, jsdomOpts);
    const w = dom.window as any;
    const { inst, controls } = clampFixture();
    const apply = () => true;
    w.W3DViewer = { boot: () => inst, applySwatchTexture: apply };
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    const viewer = w.document.querySelector(".w3d-viewer--product-gallery")!;
    viewer.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(60);
    expect(controls.minDistance).toBeGreaterThan(26.2);
    expect(viewer.hasAttribute("data-cc-min-distance")).toBe(true);
    expect(w.W3DViewer.__ccPillowIsoGuard).toBe(true);
    expect(w.W3DViewer.applySwatchTexture).not.toBe(apply);
    dom.window.close();
  });

  it("ux-polish clampCameraFor boots through __ccOrigBoot, never re-entering a wrapped W3DViewer.boot", async () => {
    const dom = new JSDOM(VIEWER_PDP, jsdomOpts);
    const w = dom.window as any;
    const { inst, controls } = clampFixture();
    let wrappedBootCalls = 0;
    let origBootCalls = 0;
    w.W3DViewer = {
      boot: () => {
        wrappedBootCalls++;
        return inst;
      },
      __ccOrigBoot: () => {
        origBootCalls++;
        return inst;
      },
      applySwatchTexture: () => true,
    };
    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    const viewer = w.document.querySelector(".w3d-viewer--product-gallery")!;
    viewer.dispatchEvent(new w.CustomEvent("w3d-model-loaded", { bubbles: true }));
    await sleep(60);
    expect(origBootCalls).toBeGreaterThan(0);
    expect(wrappedBootCalls).toBe(0);
    expect(controls.minDistance).toBeGreaterThan(26.2);
    dom.window.close();
  });

  it("guard + ux-polish on one page: one model-loaded binding, one isolation wrapper, one clamp owner", async () => {
    const dom = new JSDOM(VIEWER_PDP, jsdomOpts);
    const w = dom.window as any;
    const fv = makeFakeViewer(w);
    const listeners: Record<string, number> = {};
    const add = w.document.addEventListener.bind(w.document);
    w.document.addEventListener = (type: string, ...rest: unknown[]) => {
      listeners[type] = (listeners[type] ?? 0) + 1;
      return add(type, ...rest);
    };
    w.eval(GUARD_JS);
    expect(w.__ccpatioCamClampV1819).toBe(1);
    expect(w.__ccpatioPillowCtrlV1819).toBe(1);
    const guardModelLoaded = listeners["w3d-model-loaded"] ?? 0;
    const guardPillowFabric = listeners["ccpatio:pillow-fabric"] ?? 0;
    expect(guardModelLoaded).toBe(1);
    expect(guardPillowFabric).toBe(1);
    w.dispatchEvent(new w.Event("load"));
    const wrappedByGuard = w.W3DViewer.applySwatchTexture;
    expect(w.W3DViewer.__ccPillowIsoGuard).toBe(true);

    w.eval(UX_JS);
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    w.dispatchEvent(new w.Event("load"));
    await sleep(50);
    expect(listeners["w3d-model-loaded"]).toBe(guardModelLoaded); // ux-polish added none
    expect(w.W3DViewer.applySwatchTexture).toBe(wrappedByGuard); // ux-polish did not re-wrap
    expect(fv.sets).toEqual([]);
    dom.window.close();
  });
});

function matchMediaStub(w: any, needle: string) {
  Object.defineProperty(w, "matchMedia", {
    configurable: true,
    value: (q: string) => ({
      matches: String(q).includes(needle),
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
}
function visibleRects(w: any) {
  w.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList?.contains("woocommerce-product-gallery") || this.tagName === "CANVAS") {
      return { x: 0, y: 0, width: 480, height: 520, top: 0, left: 0, bottom: 520, right: 480, toJSON() {} };
    }
    return { x: 0, y: 0, width: 200, height: 40, top: 0, left: 0, bottom: 40, right: 200, toJSON() {} };
  };
}
const GALLERY_ARTIFACTS =
  "[data-cc-v1816-soft-dup],[data-cc-v1816-spacer-dup],[data-cc-v1816-sel-dup],[data-cc-v1816-primary],[data-cc-v1815-scroll-trap],.cc-mobile-3d-scroll-guard,.cc-mobile-3d-orbit-toggle";

describe("v1.8.19-rc2 — T1-4 hard 3D gate on dedupeDesktopGalleries and mobileScrollTrap", () => {
  const dupGalleries = (viewerAttrs: string) => `<!doctype html><html><body class="postid-30749">
    <div class="elementor-section"><div class="elementor-column">
      <div class="elementor-widget-woocommerce-product-images"><div class="woocommerce-product-gallery" id="primary"><div ${viewerAttrs}><canvas width="10" height="10"></canvas></div></div></div>
      <div class="woocommerce-product-gallery" id="dup"><div class="flex-viewport"></div></div>
    </div><div class="elementor-column"><form class="cart"></form></div></div>
  </body></html>`;
  const boot = (html: string, media: string, w3dMetaOn?: boolean) => {
    const dom = new JSDOM(html, jsdomOpts);
    const w = dom.window as any;
    matchMediaStub(w, media);
    visibleRects(w);
    w.eval(uxJs(30749, w3dMetaOn));
    w.document.dispatchEvent(new w.Event("DOMContentLoaded", { bubbles: true }));
    w.dispatchEvent(new w.Event("load"));
    w.dispatchEvent(new w.Event("resize"));
    return { dom, d: w.document as Document, w };
  };

  it("PHP emits CC_W3D_META_ON from the raw _w3d_enabled postmeta, right after PID, and both functions gate first", () => {
    expect(php).toMatch(/\$w3d_meta_js = 'var CC_W3D_META_ON=' \. \( ccpatio_hub_w3d_enabled_raw\( \$pid \) \? '1' : '0' \) \. ';';/);
    expect(php).toMatch(/\. 'var PID=' \. \(string\) \$pid \. ';'\s*\n\s*\. \$w3d_meta_js\s*\n/);
    expect(UX_JS_RAW).toContain("function dedupeDesktopGalleries(){if(isPvW3dPdp())return;");
    expect(UX_JS_RAW).toContain("function mobileScrollTrap(){if(isPvW3dPdp())return;");
    expect(UX_JS_RAW).toContain(
      'function isPvW3dPdp(){try{if(typeof CC_W3D_META_ON!=="undefined"&&CC_W3D_META_ON)return true;return !!document.querySelector("[data-w3d-config],."+WV+"--product-gallery,."+WV+"-container");}catch(e){return true;}}',
    );
    expect(UX_JS_RAW).toContain('var WV="w3d"+"-vi"+"ewer"');
    expect(UX_JS_RAW).not.toMatch(/w3d-viewer/i);
    const raw = php.slice(php.indexOf("function ccpatio_hub_w3d_enabled_raw("), php.indexOf("function ccpatio_hub_v1816_ux_polish("));
    expect(raw).toContain("get_post_meta( $pid, '_w3d_enabled', true )");
    expect(raw).toContain("remove_filter( 'get_post_metadata', 'ccpatio_hub_filter_w3d_enabled_meta', 5 )");
    expect(raw).toContain("add_filter( 'get_post_metadata', 'ccpatio_hub_filter_w3d_enabled_meta', 5, 4 )");
  });

  for (const [name, attrs] of [
    ["[data-w3d-config]", 'data-w3d-config="{}"'],
    [".w3d-viewer--product-gallery", 'class="w3d-viewer--product-gallery"'],
    [".w3d-viewer-container", 'class="w3d-viewer-container"'],
  ] as const) {
    it(`desktop: ${name} in the DOM -> zero galleries parked, zero dedupe attributes`, () => {
      const { dom, d } = boot(dupGalleries(attrs), "min-width:1025");
      expect(d.querySelectorAll(GALLERY_ARTIFACTS)).toHaveLength(0);
      expect((d.getElementById("dup") as HTMLElement).style.left).toBe("");
      expect((d.getElementById("dup") as HTMLElement).hasAttribute("aria-hidden")).toBe(false);
      dom.window.close();
    });
  }

  it("desktop: _w3d_enabled=yes (CC_W3D_META_ON=1) gates even before the viewer markup exists", () => {
    const { dom, d } = boot(dupGalleries('class="plain-stage"'), "min-width:1025", true);
    expect(d.querySelectorAll(GALLERY_ARTIFACTS)).toHaveLength(0);
    dom.window.close();
  });

  it("desktop: non-3D PDP (CC_W3D_META_ON=0, no viewer markup) still parks the duplicate gallery", () => {
    const { dom, d } = boot(dupGalleries('class="plain-stage"'), "min-width:1025", false);
    expect(d.getElementById("primary")!.getAttribute("data-cc-v1816-primary")).toBe("1");
    expect(d.getElementById("dup")!.getAttribute("data-cc-v1816-soft-dup")).toBe("1");
    expect((d.getElementById("dup") as HTMLElement).style.left).toBe("-12000px");
    expect(d.getElementById("dup")!.getAttribute("aria-hidden")).toBe("true");
    dom.window.close();
  });

  it("mobile: a 3D PDP never gets the scroll trap (no guard layer, no orbit toggle, no trap attribute)", async () => {
    const html = `<!doctype html><html><body class="postid-30749">
      <div class="woocommerce-product-gallery w3d-viewer-active" id="g"><div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-config="{}"><canvas width="10" height="10"></canvas></div></div>
      <form class="cart"></form></body></html>`;
    const { dom, d } = boot(html, "max-width:767");
    await sleep(350); // one tick of the trap's 300 ms mount interval
    expect(d.querySelectorAll(GALLERY_ARTIFACTS)).toHaveLength(0);
    dom.window.close();
  });

  it("isPvW3dPdp fails closed: an exception while probing the DOM counts as a 3D PDP", () => {
    const dom = new JSDOM(dupGalleries('class="plain-stage"'), jsdomOpts);
    const w = dom.window as any;
    matchMediaStub(w, "min-width:1025");
    visibleRects(w);
    const realQs = w.document.querySelector.bind(w.document);
    w.document.querySelector = (sel: string) => {
      if (String(sel).includes("data-w3d-config")) throw new Error("probe failed");
      return realQs(sel);
    };
    w.eval(uxJs(30749, false));
    w.document.dispatchEvent(new w.Event("DOMContentLoaded", { bubbles: true }));
    w.dispatchEvent(new w.Event("load"));
    expect(w.document.querySelectorAll(GALLERY_ARTIFACTS)).toHaveLength(0);
    dom.window.close();
  });
});

/* ------------------------------------------------------------------ */
/* rc2 — T1-6: #28335 Ripple Table base-required unblock               */
/* ------------------------------------------------------------------ */

describe("v1.8.19-rc2 — T1-6 base Dekton is only required when a base Dekton choice exists", () => {
  const phpFn = (name: string) => {
    const start = php.indexOf(`\nfunction ${name}(`);
    expect(start, `missing PHP function ${name}`).toBeGreaterThanOrEqual(0);
    return php.slice(start, php.indexOf("\n}\n", start + 1) + 3);
  };

  it("stamp and validator both go through ccpatio_hub_product_has_base_dekton_choice", () => {
    const ui = phpFn("ccpatio_hub_conditional_dekton_storefront_ui");
    const validate = phpFn("ccpatio_hub_validate_conditional_dekton");
    const helper = phpFn("ccpatio_hub_product_has_base_dekton_choice");
    expect(ui).toContain("ccpatio_hub_product_has_base_dekton_choice( $product_id )");
    expect(validate).toContain(
      "if ( ccpatio_hub_product_dekton_required( $product_id ) && ccpatio_hub_product_has_base_dekton_choice( $product_id ) ) {",
    );
    expect(helper).toContain("ccpatio_hub_product_has_wapf_dekton_fields( $pid )");
    // Untouched: the Hub flag reader and the v1.8.3 resolver contract inside the validator.
    expect(phpFn("ccpatio_hub_product_dekton_required")).not.toContain("has_base_dekton_choice");
    expect(validate).toContain("ccpatio_hub_posted_base_dekton_sku( $product_id )");
    expect(validate).toContain("ccpatio_hub_product_has_wapf_dekton_fields( $product_id )");
    expect(validate).toContain("ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id )");
    expect(validate).toContain("Select a Dekton finish before adding this table to cart.");
  });

  const dektonDom = (markerAttrs: string, extra = "") => {
    const dom = new JSDOM(
      `<!doctype html><html><body><form class="cart">
        <div class="wapf-wrapper"><div class="wapf-field-container" id="wapf"><div class="wapf-field-label">Available Finishes &amp; Colors *</div><div class="wapf-swatch"><input type="radio" required /></div></div></div>
        ${extra}
        <div class="ccpatio-conditional-dekton" ${markerAttrs}></div><script>${DEKTON_JS}</script>
        <button type="submit" class="single_add_to_cart_button">Add to cart</button>
      </form></body></html>`,
      { runScripts: "dangerously" },
    );
    return dom;
  };
  const THEME_DEKTON = `<div class="acf-field" id="theme"><label>Dekton *</label><select name="dekton"><option value="">-</option><option value="DKT-AURA">Aura</option></select></div>`;

  it("no base Dekton field in the form: the marker stays 0 and nothing is hidden or made required", () => {
    const dom = dektonDom('data-base-required="0" data-base-meta="1"');
    const d = dom.window.document;
    expect(d.querySelector(".ccpatio-conditional-dekton")!.getAttribute("data-base-required")).toBe("0");
    expect((d.getElementById("wapf") as HTMLElement).style.display).toBe("");
    expect((d.querySelector("#wapf input") as HTMLInputElement).required).toBe(true);
    expect(d.querySelector("[aria-required]")).toBeNull();
    dom.window.close();
  });

  it("Hub flag set and a theme Dekton field is in the form: it stays visible, required, and the marker reads 1", () => {
    const dom = dektonDom('data-base-required="0" data-base-meta="1"', THEME_DEKTON);
    const d = dom.window.document;
    expect(d.querySelector(".ccpatio-conditional-dekton")!.getAttribute("data-base-required")).toBe("1");
    expect((d.getElementById("theme") as HTMLElement).style.display).toBe("");
    expect((d.querySelector("#theme select") as HTMLSelectElement).required).toBe(true);
    dom.window.close();
  });

  it("Hub flag not set: a theme Dekton field is hidden and optional, exactly as in v1.8.18", () => {
    const dom = dektonDom('data-base-required="0"', THEME_DEKTON);
    const d = dom.window.document;
    expect(d.querySelector(".ccpatio-conditional-dekton")!.getAttribute("data-base-required")).toBe("0");
    expect((d.getElementById("theme") as HTMLElement).style.display).toBe("none");
    expect((d.querySelector("#theme select") as HTMLSelectElement).required).toBe(false);
    dom.window.close();
  });
});

/* ------------------------------------------------------------------ */
/* rc2 — guardrails pinned to rc1                                      */
/* ------------------------------------------------------------------ */

/** Every <script …> / <style …> opening tag the v1.8.20 plugin PHP contains, in source order. */
const V1820_OPENING_TAGS = [
  '<style id="ccpatio-hub-zero-trust-atc">',
  "<script>",
  '<script id=\\"ccpatio-hub-dynamic-size-subheader\\">',
  '<script id="ccpatio-hub-subheader-price-line">',
  "<script>",
  "<style>",
  '<script id="ccpatio-hub-materials-warranty-bridge">',
  '<style id="ccpatio-hub-hide-legacy-top-addons">',
  "<script>",
  '<script id="ccpatio-pillow-fabric-preview-js">',
  '<script id="ccpatio-hub-dup-addon-guard">',
  '<style id="ccpatio-mobile-3d-bridge-css">',
  '<script id="ccpatio-mobile-3d-bridge-js">',
  '<style id="ccpatio-hub-showroom-hide-atc">',
  "<script>",
  "<script>",
  '<script id="ccpatio-fin-accordion-sanitizer">',
  "<script>",
  "<script>",
  '<style id="ccpatio-coastal-suppress">',
  '<script id="ccpatio-coastal-suppress-js">',
  '<style id="ccpatio-hub-wapf-swatch-cover">',
  GUARD_OPEN,
  UX_CSS_OPEN,
  UX_JS_OPEN,
] as const;
/**
 * v1.8.23 (Phase 7) appends exactly two tags after the frozen v1.8.20 set: the single-apply texture
 * guard and the default-OFF Hub JSON-LD block. Nothing in the v1.8.20 set was added, removed or changed.
 */
const V1823_OPENING_TAGS = [
  ...V1820_OPENING_TAGS,
  `<script id="ccpatio-w3d-apply-texture-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
  '<script type="application/ld+json" id="ccpatio-hub-jsonld">',
  `<script id="ccpatio-hub-lead-time-mount"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
] as const;
const HUB_SIX_TAGS = [
  '<style id="ccpatio-hub-wapf-swatch-cover">',
  GUARD_OPEN,
  UX_CSS_OPEN,
  UX_JS_OPEN,
  '<style id="ccpatio-mobile-3d-bridge-css">',
  '<script id="ccpatio-mobile-3d-bridge-js">',
] as const;
/** rc1 baseline opening tags (pre no-optimize attrs) — sacred comparison only. */
const RC1_OPENING_TAGS = [
  '<style id="ccpatio-hub-zero-trust-atc">',
  "<script>",
  '<script id=\\"ccpatio-hub-dynamic-size-subheader\\">',
  '<script id="ccpatio-hub-subheader-price-line">',
  "<script>",
  "<style>",
  '<script id="ccpatio-hub-materials-warranty-bridge">',
  '<style id="ccpatio-hub-hide-legacy-top-addons">',
  "<script>",
  '<script id="ccpatio-pillow-fabric-preview-js">',
  '<script id="ccpatio-hub-dup-addon-guard">',
  '<style id="ccpatio-mobile-3d-bridge-css">',
  '<script id="ccpatio-mobile-3d-bridge-js">',
  '<style id="ccpatio-hub-showroom-hide-atc">',
  "<script>",
  "<script>",
  '<script id="ccpatio-fin-accordion-sanitizer">',
  "<script>",
  "<script>",
  '<style id="ccpatio-coastal-suppress">',
  '<script id="ccpatio-coastal-suppress-js">',
  '<style id="ccpatio-hub-wapf-swatch-cover">',
  '<script id="ccpatio-legacy-w3d-swatch-guard">',
  '<style id="ccpatio-v1816-ux-polish-css">',
  '<script id="ccpatio-v1816-ux-polish">',
] as const;
const RC1_COVER_CSS_LENGTH = 438;
const RC1_COVER_CSS_SHA256 = "30f2e893e14d6b73aca8d45f6e2391f002235918632777a75e1f60325e0fe7ba";
const FORBIDDEN_IN_SURVIVING_TAGS = [
  "dedupeDesktopGalleries",
  "mobileScrollTrap",
  "softParkDupGallery",
  "removeChild",
  ".remove()",
  "touch-action",
  "overflow",
  "enableZoom",
  "enableRotate",
  "enablePan",
] as const;
const RC1_ZIP = path.join(process.cwd(), "reports", "hub-shipping-v1819", "ccpatio-hub-shipping-v1.8.19-rc1.zip");
const RC1_ZIP_SHA256 = "73379adc6d9190300afb226308b95b2b26edecf7a5ec0f5e94b56bb449f820a1";

const openingTags = (src: string) => [...src.matchAll(/<(?:script|style)(?:\s[^<>\n]*)?>/g)].map((m) => m[0]);
const coverCssOf = (src: string) => src.match(/<style id="ccpatio-hub-wapf-swatch-cover">([\s\S]*?)<\/style>/)![1]!;

/** First entry of a PKZIP (the plugin PHP) without unpacking anything to disk. */
function firstZipEntry(zip: Buffer): { name: string; data: Buffer } {
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  const compSize = zip.readUInt32LE(18);
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  return { name: zip.subarray(30, 30 + nameLen).toString("utf8"), data: inflateRawSync(zip.subarray(start, start + compSize)) };
}

describe("v1.8.20 — guardrails (opening tags + surviving-tag contracts)", () => {
  it("every <script>/<style> opening tag matches V1820 (+ the three v1.8.23 tags) and none was added or removed", () => {
    expect(openingTags(php)).toEqual([...V1823_OPENING_TAGS]);
    for (const tag of HUB_SIX_TAGS) expect(php.split(tag).length - 1, tag).toBe(1);
    // Negative control: the comparison sees a one-attribute change and an added tag.
    expect(openingTags(php.replace(GUARD_OPEN, `${GUARD_OPEN.slice(0, -1)} defer>`))).not.toEqual([
      ...V1823_OPENING_TAGS,
    ]);
    expect(openingTags(`${php}<script>`)).not.toEqual([...V1823_OPENING_TAGS]);
  });

  it("#ccpatio-hub-wapf-swatch-cover CSS is byte-identical to rc1 (438 chars)", () => {
    const css = coverCssOf(php);
    expect(css.length).toBe(RC1_COVER_CSS_LENGTH);
    expect(sha256(css)).toBe(RC1_COVER_CSS_SHA256);
    expect(sha256(`${css} `)).not.toBe(RC1_COVER_CSS_SHA256);
  });

  it("the two surviving tags carry none of the gallery / scroll-trap / removal / control tokens", () => {
    const guardEcho = php.slice(
      php.indexOf(GUARD_ECHO),
      php.indexOf("// v1.8.16: emit UX polish on the SAME proven wp_footer/99 PDP path"),
    );
    expect(guardEcho.length).toBeGreaterThan(30_000);
    const cover = coverCssOf(php);
    for (const token of FORBIDDEN_IN_SURVIVING_TAGS) {
      expect(GUARD_JS.includes(token), `guard JS contains ${token}`).toBe(false);
      expect(guardEcho.includes(token), `guard echo contains ${token}`).toBe(false);
      expect(cover.includes(token), `cover CSS contains ${token}`).toBe(false);
    }
    // Negative control: the same scan does find these tokens where they are allowed to live.
    expect(UX_JS_RAW).toContain("dedupeDesktopGalleries");
    expect(UX_JS_RAW).toContain("mobileScrollTrap");
  });

  it("rc1 ZIP on disk remains intact (sacred baseline; opening tags diverge by design in v1.8.20)", () => {
    if (!existsSync(RC1_ZIP)) {
      expect(RC1_OPENING_TAGS).toHaveLength(25);
      return;
    }
    const zip = readFileSync(RC1_ZIP);
    expect(sha256(zip)).toBe(RC1_ZIP_SHA256);
    const entry = firstZipEntry(zip);
    expect(entry.name).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    const rc1Php = entry.data.toString("utf8");
    expect(openingTags(rc1Php)).toEqual([...RC1_OPENING_TAGS]);
    expect(coverCssOf(rc1Php)).toBe(coverCssOf(php));
    expect(V1820_OPENING_TAGS).toHaveLength(25);
  });

  it("version constants are 1.8.20", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${EXPECTED_HUB_VERSION}' );`);
    expect(php).toContain(`<meta name="x-ccpatio-hub-build" content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}" />`);
  });
});

/* ------------------------------------------------------------------ */
/* v1.8.22 — cache purge contracts (Cloudflare APO + NitroPack)       */
/* ------------------------------------------------------------------ */

function phpFunctionBody(name: string): string {
  const start = php.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`Missing PHP function: ${name}`);
  const end = php.indexOf("\n}\n", start);
  if (end === -1) throw new Error(`Unterminated PHP function: ${name}`);
  return php.slice(start, end + 3);
}

describe("v1.8.22 — cache purge contracts", () => {
  it("registers the Cloudflare APO purge action at plugin load", () => {
    expect(php).toContain("add_filter( 'cloudflare_purge_url_actions', 'ccpatio_hub_w3d_cf_purge_actions' );");
    const fn = phpFunctionBody("ccpatio_hub_w3d_cf_purge_actions");
    expect(fn).toContain("$actions[] = 'ccpatio_hub_w3d_cf_purge';");
    expect(fn).toContain("in_array( 'ccpatio_hub_w3d_cf_purge', $actions, true )");
    expect(fn).toMatch(/return \$actions;/);
  });

  it("phase-1 purge fires the Cloudflare action exactly once, after the per-ID loop, with the whole ID batch", () => {
    const fn = phpFunctionBody("ccpatio_hub_purge_phase1_pdp_caches");
    const fires = fn.match(/do_action\(\s*'ccpatio_hub_w3d_cf_purge'/g) ?? [];
    expect(fires).toHaveLength(1);
    expect(fn).toContain("do_action( 'ccpatio_hub_w3d_cf_purge', $purged );");
    // The foreach is the only loop; its closing brace sits at 8-space indent.
    const loopStart = fn.indexOf("foreach ( $ids as $id ) {");
    const loopEnd = fn.indexOf("\n        }\n", loopStart);
    expect(loopStart).toBeGreaterThan(-1);
    expect(loopEnd).toBeGreaterThan(loopStart);
    expect(fn.indexOf("do_action( 'ccpatio_hub_w3d_cf_purge'")).toBeGreaterThan(loopEnd);
    expect(fn.slice(loopStart, loopEnd)).toContain("$purged[] = $id;");
  });

  it("no single-product NitroPack purge passes null as the URL (which would wipe the whole site)", () => {
    expect(php).not.toMatch(/nitropack_sdk_purge\(\s*null/);
    const meta = phpFunctionBody("ccpatio_hub_purge_nitro_on_3d_engine_meta");
    expect(meta).toContain("nitropack_sdk_purge( $url, null, 'ccpatio-w3d-meta' );");
    const heal = phpFunctionBody("ccpatio_hub_v1818_w3d_self_heal");
    expect(heal).toContain("nitropack_sdk_purge( $permalink, null, 'ccpatio-w3d-self-heal' );");
    const phase1 = phpFunctionBody("ccpatio_hub_purge_phase1_pdp_caches");
    expect(phase1).toContain("nitropack_sdk_purge( $permalink, null, 'ccpatio-w3d-sync' );");
  });
});

/* ------------------------------------------------------------------ */
/* Real PHP (CCPATIO_PHP_BIN)                                          */
/* ------------------------------------------------------------------ */

const PHP_BIN = process.env.CCPATIO_PHP_BIN ?? "";
const HAS_PHP = Boolean(PHP_BIN && existsSync(PHP_BIN));
const phpDescribe = HAS_PHP ? describe : describe.skip;
const HARNESS = path.join(process.cwd(), "scripts", "ops", "plugin-php-harness-v1818.php");

phpDescribe("v1.8.19-rc1 — real PHP 8.2 syntax & Cast Ash finish resolver", () => {
  let tmpDir = "";
  const bakedPath = () => path.join(tmpDir, "ccpatio-hub-shipping.php");

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("passes php -l and resolves Cast Ash -> FAB-CRU-ASH", () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "ccpatio-v1819-php-"));
    writeFileSync(bakedPath(), php, "utf8");
    const lint = execFileSync(PHP_BIN, ["-l", bakedPath()], { encoding: "utf8" });
    expect(lint).toContain("No syntax errors detected");
    const fnStart = php.indexOf("function ccpatio_hub_resolve_finish_sku(");
    const fnEnd = php.indexOf("\n}\n", fnStart) + 3;
    const fnCode = php.slice(fnStart, fnEnd);
    const runnerPath = path.join(tmpDir, "run-resolver.php");
    // Signature is ( $raw, $map, $slot_hint ): an empty finish map and the cushion slot.
    writeFileSync(
      runnerPath,
      `<?php\n${fnCode}\necho ccpatio_hub_resolve_finish_sku( 'Cast Ash', array(), 'cushion' ), '|', ccpatio_hub_resolve_finish_sku( 'Cast Ash', array(), 'frame' );\n`,
      "utf8",
    );
    const resolved = execFileSync(PHP_BIN, [runnerPath], { encoding: "utf8" });
    expect(resolved.trim()).toBe("FAB-CRU-ASH|");
  });
});

phpDescribe("v1.8.19-rc2 — real PHP runtime (plugin-php-harness-v1818)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ccpatio-v1819-rc2-php-"));
  const pluginPath = path.join(dir, "ccpatio-hub-shipping.php");
  writeFileSync(pluginPath, php, "utf8");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const wapf = (fields: Array<Record<string, unknown>>) => ({ id: "p", type: "wapf_product", fields });
  const finishes = {
    id: "fcs01c1",
    label: "Available Finishes &amp; Colors",
    type: "image-swatch",
    required: true,
    options: { choices: [{ slug: "anthr", label: "Anthracite Gray" }, { slug: "dkblu", label: "Dark Blue" }] },
  };
  const frames = {
    id: "2051cee",
    label: "Powder-Coated Frames",
    type: "image-swatch",
    required: true,
    options: { choices: [{ slug: "black", label: "Black" }] },
  };
  const dekton = {
    id: "bcf02d2",
    label: "Dekton",
    type: "image-swatch",
    required: true,
    options: { choices: [{ slug: "edora", label: "Aldem" }, { slug: "aura1", label: "Aura" }] },
  };
  const tabletopMeta = { _ccpatio_dekton_required: "1", _ccpatio_surface_profile: "Dekton Tabletop + Frame", _ccpatio_commerce_mode: "ecommerce" };
  const products = [
    // #28335 as live: Hub says "Dekton Tabletop + Frame", but the only field is the Tenjam finish grid.
    { id: 28335, slug: "ripple-table", name: "Ripple Table", sku: "FIN-TJM-TAB", type: "simple", price: "464.99", short_description: "", description: "", meta: { ...tabletopMeta, _w3d_enabled: "no", _wapf_fieldgroup: wapf([finishes]) } },
    // #27948 as live: a real Dekton tabletop with a WAPF Dekton field.
    { id: 27948, slug: "t-table", name: "T Table", sku: "FIN-OCN-TAB-13X30", type: "simple", price: "550", short_description: "", description: "", meta: { ...tabletopMeta, _w3d_enabled: "yes", _wapf_fieldgroup: wapf([dekton, frames]) } },
    // Hub flag set, no WAPF Dekton field: only a theme / attribute field could carry the choice.
    { id: 9001, slug: "theme-dekton-table", name: "Theme Table", sku: "FIN-TST-TAB", type: "simple", price: "900", short_description: "", description: "", meta: { ...tabletopMeta, _w3d_enabled: "no", _wapf_fieldgroup: wapf([frames]) } },
    { id: 9002, slug: "attr-dekton-table", name: "Attribute Table", sku: "FIN-TST-TAB-2", type: "variable", price: "900", short_description: "", description: "", attributes: { pa_dekton: ["aura"] }, meta: { ...tabletopMeta, _w3d_enabled: "no", _wapf_fieldgroup: wapf([frames]) } },
    // Seating: base Dekton never required.
    { id: 30749, slug: "bravada-round-daybed", name: "Round Daybed", sku: "FIN-BRV-DYB-84X84-RND", type: "simple", price: "8415", short_description: "", description: "", meta: { _ccpatio_dekton_required: "0", _ccpatio_surface_profile: "Cushion + Frame", _ccpatio_commerce_mode: "ecommerce", _w3d_enabled: "yes" } },
  ];
  const productsPath = path.join(dir, "products.json");
  writeFileSync(productsPath, JSON.stringify({ products }), "utf8");

  const harness = (mode: string, extra: string[] = []) => {
    const out = path.join(dir, `out-${mode}-${Math.random().toString(36).slice(2)}.json`);
    const stdout = execFileSync(PHP_BIN, [HARNESS, `--plugin=${pluginPath}`, `--products=${productsPath}`, `--out=${out}`, `--mode=${mode}`, ...extra], {
      encoding: "utf8",
      timeout: 120_000,
    });
    return { stdout, doc: JSON.parse(readFileSync(out, "utf8")) };
  };
  type Rendered = { id: number; wp_head: Array<{ html: string }>; before_atc: Array<{ html: string }>; wp_footer: Array<{ html: string }> };
  const htmlOf = (p: Rendered) => [...p.wp_head, ...p.before_atc, ...p.wp_footer].map((c) => c.html).join("\n");
  const markerOf = (p: Rendered) => htmlOf(p).match(/<div class="ccpatio-conditional-dekton"[^>]*>/)![0];
  const uxScriptOf = (p: Rendered) =>
    htmlOf(p).match(/<script id="ccpatio-v1816-ux-polish"[^>]*>([\s\S]*?)<\/script>/)![1]!;

  it("php -l: generated plugin has no syntax errors", () => {
    expect(execFileSync(PHP_BIN, ["-l", pluginPath], { encoding: "utf8" })).toMatch(/No syntax errors detected/);
  });

  it("render: data-base-required is 1 only where a base Dekton choice exists (#28335 Ripple Table reads 0)", () => {
    const { doc } = harness("render");
    expect(doc.errors).toEqual([]);
    const byId = Object.fromEntries((doc.products as Rendered[]).map((p) => [p.id, p]));
    expect(markerOf(byId[28335])).toBe(
      '<div class="ccpatio-conditional-dekton" data-base-required="0" data-base-meta="1" style="display:none;" aria-hidden="true">',
    );
    expect(markerOf(byId[27948])).toBe(
      '<div class="ccpatio-conditional-dekton" data-base-required="1" style="display:none;" aria-hidden="true">',
    );
    expect(markerOf(byId[9001])).toContain('data-base-required="0" data-base-meta="1"');
    expect(markerOf(byId[9002])).toBe(
      '<div class="ccpatio-conditional-dekton" data-base-required="1" style="display:none;" aria-hidden="true">',
    );
    expect(markerOf(byId[30749])).toBe(
      '<div class="ccpatio-conditional-dekton" data-base-required="0" style="display:none;" aria-hidden="true">',
    );
  });

  it("add-to-cart validation: Ripple Table passes; real Dekton tables still need a pick", () => {
    const cases = [
      { id: 28335, name: "ripple finish picked", post: { "add-to-cart": "28335", quantity: "1", wapf: { field_fcs01c1: "anthr" } } },
      { id: 28335, name: "ripple bare post", post: { "add-to-cart": "28335", quantity: "1" } },
      { id: 27948, name: "t-table no dekton", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_2051cee: "black" } } },
      { id: 27948, name: "t-table dekton empty", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_bcf02d2: "", field_2051cee: "black" } } },
      { id: 27948, name: "t-table dekton picked", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_bcf02d2: "edora", field_2051cee: "black" } } },
      { id: 9001, name: "theme table, form has no dekton key", post: { "add-to-cart": "9001", quantity: "1", wapf: { field_2051cee: "black" } } },
      { id: 9001, name: "theme table, dekton select posted empty", post: { "add-to-cart": "9001", quantity: "1", dekton: "" } },
      { id: 9001, name: "theme table, dekton select picked", post: { "add-to-cart": "9001", quantity: "1", dekton: "DKT-AURA" } },
      { id: 9002, name: "attribute table, nothing picked", post: { "add-to-cart": "9002", quantity: "1" } },
      { id: 9002, name: "attribute table, picked", post: { "add-to-cart": "9002", quantity: "1", attribute_pa_dekton: "aura" } },
      { id: 30749, name: "daybed", post: { "add-to-cart": "30749", quantity: "1" } },
    ];
    const casesPath = path.join(dir, "cases.json");
    writeFileSync(casesPath, JSON.stringify({ cases }), "utf8");
    const { doc, stdout } = harness("atc", [`--cases=${casesPath}`]);
    expect(stdout).toContain("HARNESS_OK mode=atc products=11 errors=0");
    expect(doc.errors).toEqual([]);
    const NOTICE = "Select a Dekton finish before adding this table to cart.";
    const got = (doc.products as Array<{ case: string; dektonValidatorPassed: boolean; chainPassed: boolean; chainNotices: Array<{ text: string }> }>).map(
      (c) => [c.case, c.dektonValidatorPassed, c.chainPassed, c.chainNotices.map((n) => n.text)],
    );
    expect(got).toEqual([
      ["ripple finish picked", true, true, []],
      ["ripple bare post", true, true, []],
      ["t-table no dekton", false, false, [NOTICE]],
      ["t-table dekton empty", false, false, [NOTICE]],
      ["t-table dekton picked", true, true, []],
      ["theme table, form has no dekton key", true, true, []],
      ["theme table, dekton select posted empty", false, false, [NOTICE]],
      ["theme table, dekton select picked", true, true, []],
      ["attribute table, nothing picked", false, false, [NOTICE]],
      ["attribute table, picked", true, true, []],
      ["daybed", true, true, []],
    ]);
  });

  it("render: CC_W3D_META_ON follows the raw _w3d_enabled postmeta and gates the real printed script", () => {
    const { doc } = harness("render", ["--ids=27948,28335"]);
    expect(doc.errors).toEqual([]);
    const [on, off] = doc.products as Rendered[];
    const jsOn = uxScriptOf(on!);
    const jsOff = uxScriptOf(off!);
    expect(jsOn).toContain("var PID=27948;var CC_W3D_META_ON=1;function ready(fn)");
    expect(jsOff).toContain("var PID=28335;var CC_W3D_META_ON=0;function ready(fn)");
    // The same non-3D duplicate-gallery DOM, run through the script exactly as PHP printed it.
    const run = (js: string) => {
      const dom = new JSDOM(
        `<!doctype html><html><body><div class="woocommerce-product-gallery" id="primary"><canvas width="10" height="10"></canvas></div><div class="woocommerce-product-gallery" id="dup"></div><form class="cart"></form></body></html>`,
        jsdomOpts,
      );
      const w = dom.window as any;
      matchMediaStub(w, "min-width:1025");
      visibleRects(w);
      w.eval(js);
      w.document.dispatchEvent(new w.Event("DOMContentLoaded", { bubbles: true }));
      w.dispatchEvent(new w.Event("load"));
      const parked = w.document.querySelectorAll("[data-cc-v1816-soft-dup]").length;
      dom.window.close();
      return parked;
    };
    expect(run(jsOn)).toBe(0);
    expect(run(jsOff)).toBe(1);
  });

  it("--isolate=1 renders one process per product, so the build stamp prints for every product", () => {
    const plain = harness("render");
    const isolated = harness("render", ["--isolate=1"]);
    expect(isolated.stdout).toContain(`HARNESS_OK mode=render isolated=1 processes=${products.length} products=${products.length} errors=0`);
    const stamp = `<meta name="x-ccpatio-hub-build" content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}" />`;
    const stamped = (doc: { products: Rendered[] }) => doc.products.filter((p) => htmlOf(p).includes(stamp)).length;
    expect(stamped(plain.doc)).toBe(1);
    expect(stamped(isolated.doc)).toBe(products.length);
    const strip = (p: Rendered) => htmlOf(p).replace(/<meta name="x-ccpatio-hub-build"[^>]*>\s*/g, "");
    expect((isolated.doc.products as Rendered[]).map(strip)).toEqual((plain.doc.products as Rendered[]).map(strip));
  });
});
