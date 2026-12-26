/**
 * v1.8.22 strip-proof: zero contiguous `w3d-viewer` inside emitted inline
 * <script>/<style>, CSS hyphen hex-escape `\2d `, zoomImg suppress, and
 * V21 native handshake still green.
 */
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  HUB_SHIPPING_PLUGIN_VERSION,
} from "../src/server/shipping/woo-shipping-plugin-zip";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "v1822-strip-proof",
});

const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;

function inlineBlocks(src: string): Array<{ tag: string; id: string; body: string }> {
  const re = /<(script|style)([^>]*)>([\s\S]*?)<\/\1>/gi;
  const out: Array<{ tag: string; id: string; body: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const id = (m[2]!.match(/id=["']([^"']+)["']/) || [])[1] || "";
    out.push({ tag: m[1]!.toLowerCase(), id, body: m[3]! });
  }
  return out;
}

function unquotePhpSingles(chunk: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < chunk.length) {
    if (chunk[i] === "'") {
      let j = i + 1;
      let buf = "";
      while (j < chunk.length) {
        if (chunk[j] === "\\" && j + 1 < chunk.length) {
          const next = chunk[j + 1]!;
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
  return out.join("");
}

function extractCssRendered(): string {
  const start = php.indexOf(
    `echo '<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
  );
  const end = php.indexOf(
    `echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>`,
    start,
  );
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return unquotePhpSingles(php.slice(start, end))
    .replace(/^<style[^>]*>/, "")
    .replace(/<\/style>$/, "");
}

function extractGuardJs(): string {
  const start = php.indexOf(
    `echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){`,
  );
  const end = php.indexOf(`'})();</script>'`, start);
  expect(start).toBeGreaterThan(-1);
  return unquotePhpSingles(php.slice(start, end + `'})();</script>'`.length))
    .replace(/^<script[^>]*>/, "")
    .replace(/<\/script>$/, "");
}

describe("v1.8.22 strip-proof", () => {
  it("ships 1.8.24 (v1.8.22 strip-proof contracts carried forward)", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.24");
  });

  it("zero /w3d-viewer/i and zero ASCII controls across ALL inline script/style blocks", () => {
    const blocks = inlineBlocks(php);
    const watched = blocks.filter((b) =>
      /ccpatio-legacy-w3d-swatch-guard|ccpatio-v1816-ux-polish|ccpatio-mobile-3d-bridge/.test(b.id),
    );
    expect(watched.length).toBeGreaterThanOrEqual(4);
    for (const b of blocks) {
      expect(b.body, `${b.tag}#${b.id}`).not.toMatch(/w3d-viewer/i);
      expect(CTRL_RE.test(b.body), `${b.tag}#${b.id} control`).toBe(false);
    }
  });

  it("rendered CSS has literal \\\\2d (0x5C) escapes, no controls, and .zoomImg suppress", () => {
    const css = extractCssRendered();
    const idx = css.indexOf("\\2d ");
    expect(idx).toBeGreaterThan(-1);
    expect(css.charCodeAt(idx)).toBe(0x5c);
    expect(CTRL_RE.test(css)).toBe(false);
    expect(css).toMatch(/\.w3d\\2d viewer/);
    expect(css).toMatch(/\.zoomImg\{[^}]*display:none!important/);
    expect(css).not.toMatch(/w3d-viewer/i);
  });

  it("guard retains ensureMainHeader, __ccHubFab, and POISON regex", () => {
    const guard = extractGuardJs();
    expect(guard).toContain("function ensureMainHeader(");
    expect(guard).toContain("window.__ccHubFab=FAB");
    expect(guard).toContain("var POISON=");
    expect(guard).toMatch(/metallic_single_map/);
    expect(guard).toContain('var WV="w3d"+"-vi"+"ewer"');
    expect(guard).not.toMatch(/w3d-viewer/i);
  });
});
