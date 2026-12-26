/**
 * Behavioural harness for the W3D frame highlight contract.
 *
 * It resolves the footer <script> bodies the plugin PHP really echoes for a W3D mode (literals,
 * request variables and helper calls, the way PHP concatenates them), runs them in JSDOM against a
 * viewer stub that follows the PrimeView select-then-apply lifecycle, and reads the shared frame
 * material after each swatch pick. Time is virtual: timers, animation frames and Date.now advance
 * only when the harness says so, so a "settled" pick is exactly one second after the pick.
 */
import { JSDOM } from "jsdom";

export type W3dMode = "native" | "legacy";

export type FinishRow = { label: string; group: string; url: string; scale: number | null; sku: string };

/** The selection highlight PrimeView paints on the shared frame material. */
export const PRIMEVIEW_HIGHLIGHT_HEX = 0xd89b2b;

/* ------------------------------------------------------------------ PHP echo resolution */

function functionBody(php: string, name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  if (start < 0) throw new Error(`PHP function ${name}() not found`);
  const end = php.indexOf("\n}\n", start);
  if (end < 0) throw new Error(`PHP function ${name}() has no closing brace`);
  return php.slice(start, end + 3);
}

type Resolve = { vars: Record<string, string>; calls: Record<string, string | undefined> };

/** Evaluates a PHP string concatenation (`'a' . $b . "\n" . fn()`) up to its terminating `;`. */
function evalConcat(php: string, src: string, from: number, r: Resolve): string {
  let i = from;
  let out = "";
  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  for (;;) {
    skipWs();
    const c = src[i];
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== "'") {
        if (src[j] === "\\" && (src[j + 1] === "'" || src[j + 1] === "\\")) {
          out += src[j + 1];
          j += 2;
        } else {
          out += src[j];
          j++;
        }
      }
      i = j + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\") {
          const n = src[j + 1]!;
          out += n === "n" ? "\n" : n === "t" ? "\t" : n;
          j += 2;
        } else {
          out += src[j];
          j++;
        }
      }
      i = j + 1;
    } else if (src.startsWith("(string)", i)) {
      i += "(string)".length;
      continue;
    } else if (c === "$") {
      const m = /^\$([A-Za-z_]\w*)/.exec(src.slice(i, i + 64));
      if (!m || !(m[1]! in r.vars)) throw new Error(`unresolved PHP variable at: ${src.slice(i, i + 40)}`);
      out += r.vars[m[1]!];
      i += m[0].length;
    } else {
      const m = /^([A-Za-z_]\w*)\(\s*\)/.exec(src.slice(i, i + 96));
      if (!m) throw new Error(`unsupported PHP token at: ${src.slice(i, i + 40)}`);
      const name = m[1]!;
      if (Object.prototype.hasOwnProperty.call(r.calls, name)) out += r.calls[name] ?? "";
      else {
        const body = functionBody(php, name);
        const ret = body.indexOf("return ");
        if (ret < 0) throw new Error(`PHP function ${name}() returns nothing`);
        out += evalConcat(php, body, ret + "return ".length, r);
      }
      i += m[0].length;
    }
    skipWs();
    if (src[i] === ".") {
      i++;
      continue;
    }
    if (src[i] === ";") return out;
    throw new Error(`unexpected PHP token at: ${src.slice(i, i + 40)}`);
  }
}

/** The JS body of the inline <script> a PHP function echoes (opening and closing tag removed). */
export function echoedScript(php: string, fnName: string, r: Resolve): string {
  const body = functionBody(php, fnName);
  const at = body.search(/echo '<(?:script|' \. 'script) id="/);
  if (at < 0) throw new Error(`${fnName}() echoes no <script id>`);
  const html = evalConcat(php, body, at + "echo ".length, r);
  const m = /^<script\b[^>]*>([\s\S]*)<\/script>\n?$/.exec(html);
  if (!m) throw new Error(`${fnName}() does not echo one whole <script> element`);
  return m[1]!;
}

/** Per-request values PHP computes for a W3D product page (#27650), read from the PHP itself. */
function requestVars(php: string, pid: number): Record<string, string> {
  const map = /\$map_json = '(\{.*?\})';/.exec(php);
  const trap = /\$mob_trap_guard = \( defined\( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED' \) && CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED \) \? '' : '([^']*)';/.exec(php);
  const bridgeOff = php.includes("define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );");
  const meta = php.includes("$w3d_meta_js = 'var CC_W3D_META_ON=' . ( ccpatio_hub_w3d_enabled_raw( $pid ) ? '1' : '0' ) . ';';");
  return {
    pid: String(pid),
    ...(map ? { map_json: map[1]! } : {}),
    ...(trap ? { mob_trap_guard: bridgeOff ? trap[1]! : "" } : {}),
    ...(meta ? { w3d_meta_js: "var CC_W3D_META_ON=1;" } : {}),
  };
}

export type FooterOptions = {
  pid?: number;
  /** Replace a PHP helper's return value (mutation tests), e.g. `{ ccpatio_hub_w3d_highlight_clear_js: "" }`. */
  calls?: Record<string, string | undefined>;
};

/**
 * The W3D footer scripts PHP prints in `mode`, in page order:
 * - native: wp_footer/33 native UX polish, then wp_footer/34 texture guard;
 * - legacy: wp_footer/33 legacy swatch guard, the legacy UX polish it prints, then wp_footer/34.
 */
export function w3dFooterScripts(php: string, mode: W3dMode, opts: FooterOptions = {}): string[] {
  const r: Resolve = { vars: requestVars(php, opts.pid ?? 27650), calls: opts.calls ?? {} };
  const guard = echoedScript(php, "ccpatio_hub_w3d_apply_texture_guard", r);
  if (mode === "native") return [echoedScript(php, "ccpatio_hub_v1816_ux_polish_native", r), guard];
  return [
    echoedScript(php, "ccpatio_hub_legacy_w3d_swatch_guard", r),
    echoedScript(php, "ccpatio_hub_v1816_ux_polish", r),
    guard,
  ];
}

/** Every powder-coat frame finish in the swatch registry the plugin bakes into its PHP. */
export function powderFinishesFromPhp(php: string): FinishRow[] {
  const m = /\$rows = json_decode\( '' \. '((?:[^'\\]|\\.)*)' \. '', true \);/.exec(php);
  if (!m) throw new Error("baked W3D swatch registry not found in the plugin PHP");
  const rows = JSON.parse(m[1]!.replace(/\\(['\\])/g, "$1")) as FinishRow[];
  return rows.filter((row) => row.group === "powder");
}

/* ------------------------------------------------------------------ virtual clock */

type Timer = { id: number; at: number; fn: () => void; every: number };

function installClock(win: Record<string, unknown>, errors: string[]) {
  let now = 1_700_000_000_000;
  let seq = 0;
  const timers = new Map<number, Timer>();
  const add = (fn: unknown, ms: unknown, every: number, args: unknown[]) => {
    seq += 1;
    const delay = Math.max(0, Number(ms) || 0);
    const call = typeof fn === "function" ? () => (fn as (...a: unknown[]) => void)(...args) : () => undefined;
    timers.set(seq, { id: seq, at: now + delay, fn: call, every });
    return seq;
  };
  const DateCtor = win.Date as DateConstructor;
  DateCtor.now = () => now;
  win.setTimeout = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, 0, args);
  win.setInterval = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, Math.max(1, Number(ms) || 1), args);
  win.clearTimeout = (id: number) => void timers.delete(id);
  win.clearInterval = (id: number) => void timers.delete(id);
  win.requestAnimationFrame = (fn: (t: number) => void) => {
    seq += 1;
    const id = seq;
    timers.set(id, { id, at: (Math.floor(now / 16) + 1) * 16, fn: () => fn(now), every: 0 });
    return id;
  };
  win.cancelAnimationFrame = (id: number) => void timers.delete(id);
  return {
    now: () => now,
    advance(ms: number) {
      const end = now + ms;
      for (let guard = 0; guard < 100_000; guard++) {
        let next: Timer | null = null;
        for (const t of timers.values()) {
          if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
        }
        if (!next) break;
        now = Math.max(now, next.at);
        if (next.every > 0) next.at += next.every;
        else timers.delete(next.id);
        try {
          next.fn();
        } catch (e) {
          errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      now = end;
    },
  };
}

/* ------------------------------------------------------------------ PrimeView viewer stub */

class Color {
  constructor(public hex = 0) {}
  set(v: number) {
    this.hex = Number(v) >>> 0;
    return this;
  }
  setHex(v: number) {
    return this.set(v);
  }
  getHex() {
    return this.hex;
  }
  getHexString() {
    return this.hex.toString(16).padStart(6, "0");
  }
  copy(c: Color) {
    this.hex = c.hex;
    return this;
  }
}

type Mat = { name: string; uuid: string; color: Color; emissive: Color; emissiveIntensity: number; map: string | null; needsUpdate: boolean };

export type ViewerLog = { selects: number; highlights: number; innerApplies: number; clears: number };

function makeInstance(log: ViewerLog) {
  const frame: Mat = { name: "Frame", uuid: "frame-shared", color: new Color(0x545557), emissive: new Color(0), emissiveIntensity: 0, map: null, needsUpdate: false };
  const cushion: Mat = { name: "Cushion", uuid: "cushion", color: new Color(0x8a8a8a), emissive: new Color(0), emissiveIntensity: 0, map: null, needsUpdate: false };
  const meshes = [
    { isMesh: true, name: "Frame_Left", material: frame },
    { isMesh: true, name: "Frame_Right", material: frame },
    { isMesh: true, name: "Cushion_Seat", material: cushion },
  ];
  const model = { traverse: (fn: (o: unknown) => void) => meshes.forEach(fn) };
  const highlighted = new Map<Mat, { emissive: number; intensity: number }>();
  const materialTargets: Record<string, string> = { frame: "Frame", cushion: "Cushion", pillows: "Pillow" };
  const materialIndex = new Map<string, Array<{ mesh: unknown; material: Mat }>>([
    ["Frame", meshes.filter((m) => m.material === frame).map((mesh) => ({ mesh, material: frame }))],
    ["Cushion", [{ mesh: meshes[2], material: cushion }]],
  ]);
  const targetMats = (target: string): Mat[] => {
    const entries = materialIndex.get(materialTargets[target] ?? target) ?? [];
    return [...new Set(entries.map((e) => e.material))];
  };
  const inst = {
    model,
    scene: model,
    object: model,
    materialTargets,
    materialIndex,
    highlightedMaterials: highlighted,
    runtimeMaterialOverrides: {} as Record<string, { texture: string; color: string }>,
    frame,
    /** PrimeView highlightMaterial: remember the pre-highlight emissive once, then paint the gold. */
    highlightMaterial(mat: Mat) {
      if (!highlighted.has(mat)) highlighted.set(mat, { emissive: mat.emissive.getHex(), intensity: mat.emissiveIntensity });
      mat.emissive.set(PRIMEVIEW_HIGHLIGHT_HEX);
      mat.emissiveIntensity = 1;
      log.highlights += 1;
    },
    clearMaterialHighlight() {
      highlighted.forEach((saved, mat) => {
        mat.emissive.setHex(saved.emissive);
        mat.emissiveIntensity = saved.intensity;
        mat.needsUpdate = true;
      });
      highlighted.clear();
      log.clears += 1;
    },
    selectMaterialTarget(target: string) {
      log.selects += 1;
      for (const mat of targetMats(target)) inst.highlightMaterial(mat);
    },
    /** The only place the highlight is cleared, including the repeated-texture early return. */
    applySwatchTexture(url: string, target: string) {
      log.innerApplies += 1;
      const mats = targetMats(target);
      if (mats.length > 0 && mats.every((m) => m.map === url)) {
        inst.clearMaterialHighlight();
        return true;
      }
      for (const m of mats) {
        m.color.set(0xffffff);
        m.map = url;
        m.needsUpdate = true;
      }
      inst.runtimeMaterialOverrides[materialTargets[target] ?? target] = { texture: url, color: "#ffffff" };
      inst.clearMaterialHighlight();
      return true;
    },
  };
  return inst;
}

type Inst = ReturnType<typeof makeInstance>;

/* ------------------------------------------------------------------ the contract run */

export type PickResult = {
  label: string;
  round: "each" | "repeat";
  emissive: string;
  highlightedSize: number;
  frameMap: string | null;
  highlightsDuringPick: number;
  innerAppliesDuringPick: number;
};

export type ContractReport = {
  finishCount: number;
  picks: PickResult[];
  failures: PickResult[];
  /** Frame state one second after a Frame target pill click that no swatch pick preceded. */
  pill: { emissive: string; highlightedSize: number };
  scriptErrors: string[];
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function pageHtml(mode: W3dMode, finishes: readonly FinishRow[]): string {
  const swatches = finishes
    .map(
      (f, i) =>
        `<div class="wapf-swatch wapf-swatch--image" data-test-swatch="${i}"><img src="https://www.ccpatio.com/wp-content/uploads/2026/12/${esc(f.sku)}-512.jpg" alt="${esc(f.label)}" /><input type="radio" name="wapf[field_2051cee]" value="s${i}" data-wapf-label="${esc(f.label)}" data-w3d-hires="${esc(f.url)}" data-w3d-scale="${f.scale ?? 12}" /></div>`,
    )
    .join("");
  return `<!doctype html><html><head><meta name="x-ccpatio-w3d-mode" content="${mode}"><meta name="x-ccpatio-3d-engine" content="legacy_obj"></head><body class="single-product postid-27650">
<div class="woocommerce-product-gallery w3d-viewer-active"><div class="w3d-viewer w3d-viewer--product-gallery is-loaded" data-w3d-config="{}" data-w3d-booted="yes"><canvas width="600" height="400"></canvas><div class="w3d-material-selector"><button type="button" data-w3d-material-target="frame">Frame</button></div></div></div>
<form class="cart variations_form"><div class="wapf-field-container w3d-target-frame"><div class="wapf-field-label">Powder-Coated Frames</div>${swatches}</div></form>
</body></html>`;
}

const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Runs `scripts` (in order) on a W3D product page, then picks every frame swatch once and every
 * swatch twice more in a row (repeat picks, which take the viewer's repeated-texture branch). Each
 * pick fires PrimeView's click and change handlers in the same task: select then apply, twice.
 * The frame is read one second after each pick.
 */
export async function runHighlightContract(
  scripts: readonly string[],
  finishes: readonly FinishRow[],
  mode: W3dMode,
): Promise<ContractReport> {
  const scriptErrors: string[] = [];
  const dom = new JSDOM(pageHtml(mode, finishes), {
    url: "https://www.ccpatio.com/product/bravada-sofa/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    beforeParse(window) {
      // Uncaught exceptions inside event listeners surface as window "error" events.
      window.addEventListener("error", (ev) => {
        scriptErrors.push(String((ev as ErrorEvent).message || "script error"));
        ev.preventDefault();
      });
    },
  });
  const win = dom.window as unknown as Record<string, unknown> & Window & { eval: (src: string) => unknown };
  const doc = win.document;
  const clock = installClock(win, scriptErrors);
  const log: ViewerLog = { selects: 0, highlights: 0, innerApplies: 0, clears: 0 };
  const instances = new WeakMap<object, Inst>();
  const boot = (el: object): Inst => {
    let inst = instances.get(el);
    if (!inst) {
      inst = makeInstance(log);
      instances.set(el, inst);
    }
    return inst;
  };
  const W3D = {
    boot,
    selectMaterialTarget(el: Element, target: string) {
      boot(el).selectMaterialTarget(String(target));
      el.dispatchEvent(new (win.CustomEvent as typeof CustomEvent)("w3d-material-target-change", { bubbles: true, detail: { target } }));
      return true;
    },
    applySwatchTexture(el: Element, url: string, target: string) {
      return boot(el).applySwatchTexture(String(url), String(target));
    },
  };
  win.W3DViewer = W3D;
  const viewer = doc.querySelector("[data-w3d-config]")!;

  // PrimeView frontend: one click listener and one change listener, both select then apply.
  const applyTextureUrl = (input: Element | null) => {
    if (!input) return;
    const url = input.getAttribute("data-w3d-hires") || "";
    const W = win.W3DViewer as typeof W3D;
    W.selectMaterialTarget(viewer, "frame");
    W.applySwatchTexture(viewer, url, "frame");
  };
  doc.addEventListener("click", (ev) => {
    const t = ev.target as Element | null;
    const sw = t && t.closest ? t.closest(".w3d-target-frame .wapf-swatch") : null;
    if (sw) applyTextureUrl(sw.querySelector("input"));
  });
  doc.addEventListener("change", (ev) => {
    const t = ev.target as Element | null;
    if (t && t.matches && t.matches(".w3d-target-frame input")) applyTextureUrl(t);
  });
  // PrimeView target pill: select only (the highlight is the pill's own selection feedback).
  doc.addEventListener("click", (ev) => {
    const t = ev.target as Element | null;
    const pill = t && t.closest ? t.closest("[data-w3d-material-target]") : null;
    if (pill) (win.W3DViewer as typeof W3D).selectMaterialTarget(viewer, pill.getAttribute("data-w3d-material-target") || "");
  });

  for (const js of scripts) {
    try {
      win.eval(js);
    } catch (e) {
      scriptErrors.push(e instanceof Error ? e.message : String(e));
    }
  }
  await flushMicrotasks();
  clock.advance(1500);
  await flushMicrotasks();

  const inst = boot(viewer);
  const swatches = Array.from(doc.querySelectorAll(".w3d-target-frame .wapf-swatch"));
  const picks: PickResult[] = [];
  const Mouse = win.MouseEvent as typeof MouseEvent;
  const Ev = win.Event as typeof Event;

  const pick = async (index: number, round: PickResult["round"]) => {
    const sw = swatches[index]!;
    const img = sw.querySelector("img")!;
    const input = sw.querySelector("input") as HTMLInputElement;
    const before = { highlights: log.highlights, innerApplies: log.innerApplies };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      img.dispatchEvent(new Mouse(type, { bubbles: true, cancelable: true }));
    }
    input.checked = true;
    input.dispatchEvent(new Ev("change", { bubbles: true }));
    await flushMicrotasks();
    clock.advance(1000);
    await flushMicrotasks();
    picks.push({
      label: input.getAttribute("data-wapf-label") || "",
      round,
      emissive: `#${inst.frame.emissive.getHexString()}`,
      highlightedSize: inst.highlightedMaterials.size,
      frameMap: inst.frame.map,
      highlightsDuringPick: log.highlights - before.highlights,
      innerAppliesDuringPick: log.innerApplies - before.innerApplies,
    });
  };

  for (let i = 0; i < swatches.length; i++) await pick(i, "each");
  for (let i = 0; i < swatches.length; i++) {
    await pick(i, "repeat");
    await pick(i, "repeat");
  }
  clock.advance(2000);
  doc.querySelector("[data-w3d-material-target]")!.dispatchEvent(new Mouse("click", { bubbles: true, cancelable: true }));
  await flushMicrotasks();
  clock.advance(1000);
  await flushMicrotasks();
  const pill = { emissive: `#${inst.frame.emissive.getHexString()}`, highlightedSize: inst.highlightedMaterials.size };
  dom.window.close();
  return {
    finishCount: swatches.length,
    picks,
    failures: picks.filter((p) => p.emissive !== "#000000" || p.highlightedSize !== 0),
    pill,
    scriptErrors,
  };
}
