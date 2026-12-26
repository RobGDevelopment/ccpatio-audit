/**
 * v1.8.18 — Hub-32 deterministic Swatch Guard (content-addressed Supabase FAB-* textures + 512px chips + CORS)
 * + preserved v1.8.13 air-gap / poison stripper (Option A2 add-ons hide lifted in v1.8.18).
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  HUB_SHIPPING_ASSET_VER as CLIENT_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION,
} from "@/server/shipping/hub-shipping-plugin-version";
import { EXPECTED_HUB_VERSION, EXPECTED_ASSET_VER, EXPECTED_BUILD } from "./helpers/expected-hub-version";
import { powderFinishesFromPhp, runHighlightContract, w3dFooterScripts } from "./helpers/w3d-highlight-harness";

const SUPA = "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes";
/** v1.8.18 content-addressed object path: a new URL per byte change, so the CDN can never serve stale bytes. */
const fab = (sku: string, sha8: string) => `${SUPA}/${sku}/texture-2048-${sha8}.jpg`;
/** staged texture sha8 for all 20 FAB-* (reports/hub32-seamless/supabase-fab-urls-v1818.json, 40/40 byte-verified) */
const SHA = {
  "FAB-CAN-NAV": "730e2c74",
  "FAB-CAB-CLA": "9ed4df5d",
  "FAB-PRE-FAW": "9743e5c9",
  "FAB-POS-SAP": "0d441220",
  "FAB-CAN-BLA": "b477daca",
  "FAB-RUE-COS": "a9db9b71",
  "FAB-CAN-HEN": "80c6e763",
  "FAB-SAV-ULT": "4cf43f5a",
  "FAB-BLA-MOO": "43d0f439",
  "FAB-BEA-ULT": "d517d1b1",
  "FAB-SNO-CAP": "d306cee6",
  "FAB-KIN-SIL": "7c920cac",
  "FAB-RIT-NEC": "616d5968",
  "FAB-RIT-ROS": "06640259",
  "FAB-CRU-ASH": "cb719229",
  "FAB-DUM-STU": "933bdd50",
  "FAB-HER-PAP": "b6fe647e",
  "FAB-MET-CLO": "f412d041",
  "FAB-SHE-LIN": "b34dd563",
  "FAB-CAN-WHI": "7bbb57d3",
} as const;
const TILE_INCHES =
  'FAB_TILE_INCHES={"FAB-CAB-CLA":6.81,"FAB-RUE-COS":5.75,"FAB-PRE-FAW":23,"FAB-POS-SAP":6.5,"FAB-SHE-LIN":8.571,"FAB-CAN-HEN":12,"FAB-KIN-SIL":8,"FAB-BEA-ULT":12,"FAB-BLA-MOO":12,"FAB-SAV-ULT":12,"FAB-SNO-CAP":12}';
/** run4b sha8 of the 11 tiles run5 replaced: must not survive anywhere in the plugin PHP */
const RUN4B_REPLACED = [
  "99f92572",
  "1bca7844",
  "74f7a60f",
  "c5f5cb9f",
  "c6d24f01",
  "11ec291d",
  "7002039d",
  "5faa0df6",
  "8fb3b4f5",
  "03c25258",
  "ccaf4e74",
] as const;
/** legacy labels -> run4b sha8 (live v1.8.16 pass-through, KIN-SIL live-color re-lock) */
const LEGACY_LABELS = {
  "canvas henna": "FAB-CAN-HEN",
  savanna: "FAB-SAV-ULT",
  "black moor": "FAB-BLA-MOO",
  beacon: "FAB-BEA-ULT",
  snowcap: "FAB-SNO-CAP",
  "kindle silk": "FAB-KIN-SIL",
} as const;
const WP = "https://www.ccpatio.com/wp-content/uploads/2026/12";
const FROZEN: Record<string, string> = {
  aldem: `${WP}/texture-2048-16.jpg`,
  aura: `${WP}/texture-2048-17.jpg`,
  nilium: `${WP}/texture-2048-18.jpg`,
  lumina: `${WP}/texture-2048-19.jpg`,
  edora: `${WP}/texture-2048-20.jpg`,
  strato: `${WP}/texture-2048-21.jpg`,
  black: `${WP}/PWD-BLACK-black-45b5e83b-2048.jpg`,
  bone: `${WP}/PWD-BONE-bone-6d70fc92-2048.jpg`,
  gray: `${WP}/PWD-FANUC-GRAY-gray-7c321dd9-2048.jpg`,
  beige: `${WP}/PWD-LITE-BEIGE-beige-ca0a4071-2048.jpg`,
  bronze: `${WP}/PWD-OIL-RUB-BRONZE-bronze-bef1a018-2048.jpg`,
  white: `${WP}/PWD-WHITE-white-8e4cc459-2048.jpg`,
};

type HubMap = {
  byLabel: Record<string, string>;
  by512Id: Record<string, string>;
  byHash8: Record<string, string>;
};

function extractMap(php: string): HubMap {
  const m = php.match(/\$map_json = '(\{.*?\})';/);
  if (!m) throw new Error("map_json missing");
  return JSON.parse(m[1]!) as HubMap;
}

function unquotePhpSingle(lit: string): string {
  return lit.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

function extractGuardJs(php: string): string {
  const startNeedle =
    `echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`;
  const start = php.indexOf(startNeedle);
  if (start < 0) throw new Error("swatch guard echo missing");
  const endNeedle = "})();</script>'";
  const end = php.indexOf(endNeedle, start);
  if (end < 0) throw new Error("swatch guard end missing");
  const chunk = php.slice(start, end + endNeedle.length);
  const parts = [...chunk.matchAll(/'(?:\\.|[^'\\])*'/g)].map((m) => unquotePhpSingle(m[0]!));
  const raw = parts.join("").replace("var MAP=;", `var MAP=${JSON.stringify(extractMap(php))};`);
  return raw.replace(/^<script[^>]*>/i, "").replace(/<\/script>[\s\S]*$/i, "").trim();
}

describe("plugin v1.8.18 — hub32 swatch guard + air-gap", () => {
  const php = buildCcpatioHubShippingPhp({
    hubUrl: "https://hub.ccpatio.com",
    sharedSecret: "verify-secret",
  });

  it("ships Version 1.8.20 / airgap-a2-ux-polish", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(CLIENT_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CLIENT_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${EXPECTED_HUB_VERSION}' );`);
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' );");
    expect(php).toContain(`content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
  });

  it("FAB-* resolve to content-addressed Supabase texture-2048-{sha8}.jpg; DKT-* and PWD-* stay frozen", () => {
    expect(php).not.toMatch(/texture-2048\.jpg\?v=/);
    for (const [sku, sha8] of Object.entries(SHA)) {
      expect(V1818_FAB_ASSETS[sku]?.texture, sku).toBe(fab(sku, sha8));
    }
    const map = extractMap(php);
    expect(map.byLabel["canvas navy"]).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(map.byLabel["cabana classic"]).toBe(fab("FAB-CAB-CLA", SHA["FAB-CAB-CLA"]));
    expect(map.byLabel["precise fawn"]).toBe(fab("FAB-PRE-FAW", SHA["FAB-PRE-FAW"]));
    expect(map.byLabel["snow cap"]).toBe(map.byLabel["snowcap"]);
    expect(map.byLabel["posh sapphire (p)"]).toBe(fab("FAB-POS-SAP", SHA["FAB-POS-SAP"]));
    for (const [label, sku] of Object.entries(LEGACY_LABELS)) {
      expect(map.byLabel[label]).toBe(fab(sku, SHA[sku]));
      expect(map.byHash8[SHA[sku]]).toBe(fab(sku, SHA[sku]));
    }
    for (const stale of ["08e8330a", "ec5935fe", "e9fb1229", "b442ac10", "cad555a9", "ef7c381c", ...RUN4B_REPLACED]) {
      expect(php).not.toContain(stale);
    }
    for (const [label, url] of Object.entries(FROZEN)) {
      expect(map.byLabel[label]).toBe(url);
    }
    expect(map.byHash8["c7d8776b"]).toBe(fab("FAB-PRE-FAW", SHA["FAB-PRE-FAW"]));
    expect(map.byHash8[SHA["FAB-PRE-FAW"]]).toBe(fab("FAB-PRE-FAW", SHA["FAB-PRE-FAW"]));
    expect(map.byHash8["0d5c3864"]).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(map.byHash8[SHA["FAB-CAN-NAV"]]).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(map.byHash8[SHA["FAB-POS-SAP"]]).toBe(fab("FAB-POS-SAP", SHA["FAB-POS-SAP"]));
    expect(map.byHash8["91875623"]).toBe(FROZEN.aura);
    expect(map.byHash8["45b5e83b"]).toBe(FROZEN.black);
    expect(map.by512Id["31088"]).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(map.by512Id["31154"]).toBe(FROZEN.aldem);
    expect(map.by512Id["31059"]).toBe(FROZEN.black);
    expect(php).not.toContain("87726c29");
    expect(php).toContain(TILE_INCHES);
    const all = [...Object.values(map.byLabel), ...Object.values(map.by512Id), ...Object.values(map.byHash8)];
    const supa = all.filter((u) => u.startsWith(SUPA));
    expect(supa.every((u) => /\/finishes\/FAB-[A-Z]{3}-[A-Z]{3}\/texture-2048-[0-9a-f]{8}\.jpg$/.test(u))).toBe(true);
    expect(supa.every((u) => u === fab(u.split("/finishes/")[1]!.split("/")[0]!, SHA[u.split("/finishes/")[1]!.split("/")[0]! as keyof typeof SHA]))).toBe(true);
    expect(new Set(supa).size).toBe(20);
    expect(all.filter((u) => !u.startsWith(SUPA)).every((u) => Object.values(FROZEN).includes(u))).toBe(true);
  });

  it("guard JS binds Supabase URLs, forces crossOrigin=anonymous, wraps applySwatchTexture, FAB_TILE_INCHES repeats", async () => {
    const js = extractGuardJs(php);
    // eslint-disable-next-line no-new-func
    expect(() => new Function(js)).not.toThrow();
    const dom = new JSDOM(
      `<!doctype html><html><body class="postid-27650">
        <div data-w3d-config="{}"></div>
        <form class="cart">
          <div class="wapf-swatch wapf-swatch--image" id="navy"><img src="${WP}/texture-2048-3-512x512.jpg" /><input type="radio" data-wapf-label="Canvas Navy" /></div>
          <div class="wapf-swatch wapf-swatch--image" id="byhash"><img src="${WP}/FAB-PRE-FAW-precise-fawn-c7d8776b-512.jpg" /><input type="radio" /></div>
          <div class="wapf-swatch wapf-swatch--image" id="aldem"><img src="${WP}/x.jpg" /><input type="radio" data-wapf-label="Aldem" /></div>
          <div class="wapf-swatch wapf-swatch--image" id="bone"><img src="${WP}/y.jpg" /><input type="radio" data-wapf-label="Bone" /></div>
        </form>
      </body></html>`,
      { url: "https://www.ccpatio.com/product/bravada-sofa/", pretendToBeVisual: true, runScripts: "outside-only" },
    );
    const { window } = dom;
    const loads: Array<{ url: string; crossOrigin: unknown }> = [];
    function TextureLoader(this: { crossOrigin?: string }) {}
    TextureLoader.prototype.setCrossOrigin = function (v: string) {
      this.crossOrigin = v;
      return this;
    };
    TextureLoader.prototype.load = function (url: string) {
      loads.push({ url, crossOrigin: this.crossOrigin });
    };
    function ImageLoader() {}
    ImageLoader.prototype.load = function () {};
    const repeatCalls: Array<{ sku: string; xy: number[] }> = [];
    const cabUrl = fab("FAB-CAB-CLA", SHA["FAB-CAB-CLA"]);
    const navyUrl = fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]);
    const rueUrl = fab("FAB-RUE-COS", SHA["FAB-RUE-COS"]);
    const cabMap = {
      image: { src: cabUrl },
      wrapS: 1001,
      wrapT: 1001,
      needsUpdate: false,
      repeat: { set: (x: number, y: number) => repeatCalls.push({ sku: "CAB", xy: [x, y] }) },
    };
    const otherMap = {
      image: { src: navyUrl },
      wrapS: 1001,
      wrapT: 1001,
      needsUpdate: false,
      repeat: { set: (x: number, y: number) => repeatCalls.push({ sku: "NAV", xy: [x, y] }) },
    };
    const rueMap = {
      image: { src: rueUrl },
      wrapS: 1001,
      wrapT: 1001,
      needsUpdate: false,
      repeat: { set: (x: number, y: number) => repeatCalls.push({ sku: "RUE", xy: [x, y] }) },
    };
    const applyCalls: Array<{ url: string; target: string }> = [];
    const w = window as unknown as Record<string, unknown>;
    w.THREE = { TextureLoader, ImageLoader };
    w.W3DViewer = {
      applySwatchTexture: (_v: unknown, url: string, target: string) => {
        applyCalls.push({ url, target });
        return true;
      },
      boot: () => ({
        scene: {
          traverse: (fn: (o: unknown) => void) => {
            fn({ material: { map: cabMap } });
            fn({ material: [{ map: otherMap }] });
            fn({ material: { map: rueMap } });
          },
        },
      }),
    };
    window.eval(js);
    expect(js).toContain(TILE_INCHES);
    expect(js).toContain("FAB_TILE_DEFAULT=12");
    const doc = window.document;
    const hires = (id: string) => doc.querySelector(`#${id} input`)!.getAttribute("data-w3d-hires");
    expect(hires("navy")).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    // FAB chip <img> swapped to the content-addressed 512px thumb; PWD chip untouched.
    expect(doc.querySelector("#navy img")!.getAttribute("src")).toBe(V1818_FAB_ASSETS["FAB-CAN-NAV"]!.thumb);
    expect(doc.querySelector("#bone img")!.getAttribute("src")).toBe(`${WP}/y.jpg`);
    expect(hires("byhash")).toBe(fab("FAB-PRE-FAW", SHA["FAB-PRE-FAW"]));
    expect(hires("aldem")).toBe(FROZEN.aldem);
    expect(hires("bone")).toBe(FROZEN.bone);

    expect(TextureLoader.prototype.crossOrigin).toBe("anonymous");
    expect(ImageLoader.prototype.crossOrigin).toBe("anonymous");
    const tl = new (TextureLoader as unknown as new () => { crossOrigin?: string; load: (u: string) => void })();
    tl.crossOrigin = undefined;
    tl.load(cabUrl);
    expect(loads.at(-1)).toEqual({ url: cabUrl, crossOrigin: "anonymous" });

    const supaImg = doc.createElement("img");
    supaImg.src = cabUrl;
    expect(supaImg.crossOrigin).toBe("anonymous");
    const wpImg = doc.createElement("img");
    wpImg.src = FROZEN.aldem;
    expect(wpImg.crossOrigin).toBeNull();

    const W = w.W3DViewer as {
      applySwatchTexture: (viewer: unknown, url: string, target: string) => unknown;
      __ccHubCorsWrap?: boolean;
    };
    expect(W.__ccHubCorsWrap).toBe(true);
    W.applySwatchTexture(doc.querySelector("[data-w3d-config]"), cabUrl, "cushion");
    expect(applyCalls.at(-1)).toEqual({ url: cabUrl, target: "cushion" });
    await new Promise((r) => setTimeout(r, 600));
    expect(repeatCalls.length).toBeGreaterThan(0);
    const cab = repeatCalls.find((c) => c.sku === "CAB");
    const nav = repeatCalls.find((c) => c.sku === "NAV");
    const rue = repeatCalls.find((c) => c.sku === "RUE");
    expect(cab?.xy[0]).toBeCloseTo(1 / 6.81, 5);
    expect(cab?.xy[1]).toBeCloseTo(1 / 6.81, 5);
    expect(nav?.xy[0]).toBeCloseTo(1 / 12, 5);
    expect(rue?.xy[0]).toBeCloseTo(1 / 5.75, 5);
    expect(cabMap.wrapS).toBe(1000);
    expect(cabMap.wrapT).toBe(1000);
    expect(cabMap.needsUpdate).toBe(true);
    window.close();
  });

  it("norm() mirrors the PHP fabric-label normalizer (Ritzy, ®, price and (c)/(p) suffixes, Snow Cap)", () => {
    const js = extractGuardJs(php);
    const src = js.match(/function norm\(s\)\{.*?return s;\}/)?.[0];
    expect(src).toBeTruthy();
    const norm = new Function(`${src};return norm;`)() as (s: unknown) => string;
    const cases: Array<[string, string]> = [
      ["Ritzy Nectar", "ritsy nectar"],
      ["Ritzy Rosemary", "ritsy rosemary"],
      ["Ritsy Nectar", "ritsy nectar"],
      ["Canvas Navy (+$0.00)", "canvas navy"],
      ["Canvas Navy (-$5)", "canvas navy"],
      ["Rue Coastal (+$1,250.50) ", "rue coastal"],
      ["Crush Ash (C)", "crush ash"],
      ["Posh Sapphire (p) (+$12.00)", "posh sapphire"],
      ["  Canvas\u00ae   White ", "canvas white"],
      ["Snow Cap", "snowcap"],
      ["SnowCap (+$0.00)", "snowcap"],
      ["Entzo", "entzo"],
      ["Britzy Nectar", "britzy nectar"],
    ];
    for (const [input, expected] of cases) {
      expect(norm(input), input).toBe(expected);
    }
    expect(norm(null)).toBe("");

    // Same rewrites must stay in the PHP allowlist normalizer, or cart validation and the 3D guard disagree.
    const start = php.indexOf("function ccpatio_hub_normalize_fabric_choice_label(");
    expect(start).toBeGreaterThan(-1);
    const phpNorm = php.slice(start, php.indexOf("\nfunction ", start + 1));
    expect(phpNorm).toContain("preg_replace( '/\\britzy\\b/', 'ritsy', $s )");
    expect(phpNorm).toContain("preg_replace( '/\\bsnow\\s*cap\\b/', 'snowcap', $s )");
    expect(phpNorm).toContain("preg_replace( '/\\s*\\([+-]?\\$[0-9,.]+\\)\\s*$/', '', $s )");
    expect(phpNorm).toContain("preg_replace( '/\\s*\\([cp]\\)\\s*$/i', '', $s )");
  });

  it("binds live alias labels (Ritzy, Entzo, price suffix) and the trailing by512Id filename fallback", async () => {
    const js = extractGuardJs(php);
    const map = extractMap(php);
    expect(map.byLabel["entzo"]).toBe(FROZEN.edora);
    expect(map.byLabel["entzo"]).toBe(map.byLabel["edora"]);
    expect(php).toContain("'DKT-EDORA'  => 'Entzo',");
    expect(js).toContain("if(am&&MAP.by512Id&&MAP.by512Id[am[1]])return MAP.by512Id[am[1]];return null;");

    const sw = (id: string, img: string, label?: string) =>
      `<div class="wapf-swatch wapf-swatch--image" id="${id}"><img src="${WP}/${img}" /><input type="radio"${label === undefined ? "" : ` data-wapf-label="${label}"`} /></div>`;
    const dom = new JSDOM(
      `<!doctype html><html><body class="postid-28220">
        <div data-w3d-config="{}"></div>
        <form class="cart">
          ${sw("ritzyNectar", "a.jpg", "Ritzy Nectar")}
          ${sw("ritzyRosemary", "b.jpg", "Ritzy Rosemary")}
          ${sw("entzo", "c.jpg", "Entzo")}
          ${sw("navyPrice", "d.jpg", "Canvas Navy (+$0.00)")}
          ${sw("crushC", "e.jpg", "Crush Ash (C)")}
          ${sw("snowCapPrice", "f.jpg", "Snow Cap (+$12.00)")}
          ${sw("byTrailingId", "swatch-31088.jpg")}
          ${sw("byTrailingIdDekton", "thumb-31170.webp")}
          ${sw("unknownTrailingId", "swatch-99999.jpg")}
          ${sw("unknownLabel", "texture-2048.jpg", "Mystery Fabric")}
        </form>
      </body></html>`,
      { url: "https://www.ccpatio.com/product/bravada-round-daybed/", pretendToBeVisual: true, runScripts: "outside-only" },
    );
    const { window } = dom;
    window.eval(js);
    const doc = window.document;
    const hires = (id: string) => doc.querySelector(`#${id} input`)!.getAttribute("data-w3d-hires");
    const zoom = (id: string) => doc.querySelector(`#${id}`)!.getAttribute("data-zoom-url");

    expect(hires("ritzyNectar")).toBe(fab("FAB-RIT-NEC", SHA["FAB-RIT-NEC"]));
    expect(hires("ritzyRosemary")).toBe(fab("FAB-RIT-ROS", SHA["FAB-RIT-ROS"]));
    expect(hires("entzo")).toBe(FROZEN.edora);
    expect(hires("navyPrice")).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(hires("crushC")).toBe(fab("FAB-CRU-ASH", SHA["FAB-CRU-ASH"]));
    expect(hires("snowCapPrice")).toBe(fab("FAB-SNO-CAP", SHA["FAB-SNO-CAP"]));
    expect(zoom("ritzyNectar")).toBe(fab("FAB-RIT-NEC", SHA["FAB-RIT-NEC"]));
    expect(doc.querySelector("#ritzyNectar input")!.getAttribute("data-ccpatio-hub2048")).toBe("1");

    // Trailing "-{attachmentId}.ext" fallback: only ids present in by512Id bind.
    expect(hires("byTrailingId")).toBe(map.by512Id["31088"]);
    expect(hires("byTrailingId")).toBe(fab("FAB-CAN-NAV", SHA["FAB-CAN-NAV"]));
    expect(hires("byTrailingIdDekton")).toBe(FROZEN.edora);
    expect(hires("unknownTrailingId")).toBeNull();
    expect(hires("unknownLabel")).toBeNull();
    expect(zoom("unknownLabel")).toBeNull();

    // Conditional WAPF fields are inserted after load: the MutationObserver pass must bind them too.
    const late = doc.createElement("div");
    late.className = "wapf-swatch wapf-swatch--image";
    late.id = "lateRitzy";
    late.innerHTML = `<img src="${WP}/g.jpg" /><input type="radio" data-wapf-label="Ritzy Rosemary (+$0.00)" />`;
    doc.querySelector("form.cart")!.appendChild(late);
    await new Promise((r) => setTimeout(r, 20));
    expect(hires("lateRitzy")).toBe(fab("FAB-RIT-ROS", SHA["FAB-RIT-ROS"]));
    window.close();
  });

  it("embeds Hub-32 label/id/hash → 2048 map and bind lifecycle hooks", () => {
    expect(php).toContain("precise fawn");
    expect(php).toContain("byLabel");
    expect(php).toContain("by512Id");
    expect(php).toContain("byHash8");
    expect(php).toContain(`/finishes/FAB-PRE-FAW/texture-2048-${SHA["FAB-PRE-FAW"]}.jpg`);
    expect(php).toContain("installHubCors();");
    expect(php).toContain('document.addEventListener("pointerdown",onPick,true)');
    expect(php).toContain('document.addEventListener("mousedown",onPick,true)');
    expect(php).toContain('document.addEventListener("click",onPick,true)');
    expect(php).toContain('document.addEventListener("change",onPick,true)');
    expect(php).toContain("MutationObserver");
    expect(php).toContain(".wapf-swatch--image");
    expect(php).toContain("data-zoom-url");
    expect(php).toContain("data-w3d-hires");
  });

  it("keeps poison stripper + air-gap; Optional Add-Ons live (A2 lifted in v1.8.18)", () => {
    expect(php).toContain("metallic_single_map");
    expect(php).toContain("bronze_v2_seamless_2048");
    expect(php).toContain("define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );");
    expect(php).toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );");
    expect(php).not.toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', false );");
    expect(php).not.toContain('if(q==="v2")return true;');
  });

  it("embeds v1.8.18 UX polish module contracts", () => {
    expect(php).toContain('id="ccpatio-v1816-ux-polish"');
    expect(php).toContain("cc-suppress-swatch-zoom");
    expect(php).toContain("zeroEmissiveScene");
    expect(php).toContain("maxPinY");
    expect(php).toContain("enableStickyDesktop");
    expect(php).toContain("pinAccessiBe");
    expect(php).toContain("cc-mobile-3d-scroll-guard");
    expect(php).toContain("Starting at ");
    expect(php).toContain("dedupe30812");
    expect(php).toContain("ccpatio_hub_v1815_normalize_upload_url");
    expect(php).toContain("Molded Finish");
    expect(php).toContain("without optional 4");
    // Hang-prevention: no continuous document.body MO; media MO auto-kills
    expect(php).toContain("scheduleUxRefresh");
    expect(php).toContain("killMediaMo");
    expect(php).toContain("armMediaMo");
    expect(php).toContain("cleanVariationLabel");
    expect(php).toContain(".wttw");
    expect(php).toContain("data-cc-v1815-totals-busy");
    expect(php).not.toContain('qsa("button,a,span")');
    expect(php).not.toContain("_uxMo.observe(document.body");
  });

  it("zeroEmissiveScene is backed by the behavioural highlight-clear contract in both W3D modes", async () => {
    // The string check above only proves the legacy emissive reset is present. This runs the real
    // native and legacy footers through PrimeView's select-then-apply picks and requires the frame
    // to end with emissive #000000 and no highlighted material after every pick.
    const finishes = powderFinishesFromPhp(php);
    expect(finishes.length).toBeGreaterThanOrEqual(6);
    for (const mode of ["native", "legacy"] as const) {
      const report = await runHighlightContract(w3dFooterScripts(php, mode), finishes, mode);
      expect(report.picks.length, mode).toBe(finishes.length * 3);
      expect(report.failures, mode).toEqual([]);
    }
  });

  it("packages POSIX zip with top-level ccpatio-hub-shipping/ prefix", () => {
    const zip = buildCcpatioHubShippingZip();
    expect(zip.length).toBeGreaterThan(10_000);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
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
    expect(names[0]).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    expect(names.every((n) => n.startsWith("ccpatio-hub-shipping/"))).toBe(true);
    expect(names.some((n) => n.includes("\\"))).toBe(false);
  });
});
