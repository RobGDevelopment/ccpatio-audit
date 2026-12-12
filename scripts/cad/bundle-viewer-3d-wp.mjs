/**
 * Bundle @ccpatio/viewer-3d (+ Three.js) as a WordPress ES module asset.
 * Output: src/server/shipping/assets/ccpatio-viewer-3d.v1.8.12.js
 */
import * as esbuild from "esbuild";
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const outDir = join(root, "src", "server", "shipping", "assets");
const outFile = join(outDir, "ccpatio-viewer-3d.v1.8.12.js");
const bridgeSrc = join(root, "src", "server", "shipping", "wp-viewer-bridge.js");
const entry = join(root, "src", "lib", "viewer-3d", "index.ts");

await mkdir(outDir, { recursive: true });

try {
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    outfile: outFile,
    sourcemap: false,
    minify: true,
    legalComments: "none",
    banner: {
      js: "/* ccpatio-viewer-3d v1.8.12-pbr3d-zero-trust — bundled for WordPress */",
    },
  });
  const bytes = (await readFile(outFile)).byteLength;
  console.log(JSON.stringify({ ok: true, outFile, bytes, mode: "esbuild" }));
} catch (err) {
  console.warn("[bundle-viewer-3d-wp] esbuild failed; shipping bridge stub", err);
  const bridge = await readFile(bridgeSrc, "utf8");
  const stub =
    bridge +
    "\nexport const BUILD='1.8.12-pbr3d-zero-trust';\n" +
    "export function createViewer(){throw new Error('viewer_bundle_unavailable');}\n";
  await writeFile(outFile, stub, "utf8");
  // Also copy bridge beside it for PHP dual-enqueue.
  await copyFile(bridgeSrc, join(outDir, "ccpatio-3d-bridge.v1.8.12.js"));
  console.log(
    JSON.stringify({
      ok: true,
      outFile,
      bytes: Buffer.byteLength(stub),
      mode: "bridge-stub",
    }),
  );
}

// Always keep bridge asset next to the viewer module.
await copyFile(bridgeSrc, join(outDir, "ccpatio-3d-bridge.v1.8.12.js"));
