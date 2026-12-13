/**
 * scripts/materials/process-lido-umbrella-swatches.ts
 * Promoted from scripts/ops/_tmp-lido-umbrella-swatches.ts
 */
/**
 * Lido Umbrella canopy swatch pipeline — local only.
 * Never modifies raw originals. Zero Woo writes.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import {
  flattenIllumination,
  seamlessToroidalWrap,
  rgbToLab,
} from "../ops/lib/swatch-cv-pipeline";

function clamp01(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function labToRgb(L: number, a: number, b: number): [number, number, number] {
  let y = (L + 16) / 116;
  let x = a / 500 + y;
  let z = y - b / 200;
  const f = (t: number) => {
    const t3 = t * t * t;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
  };
  x = 0.95047 * f(x);
  y = 1.0 * f(y);
  z = 1.08883 * f(z);
  let r = x * 3.2406 + y * -1.5372 + z * -0.4986;
  let g = x * -0.9689 + y * 1.8758 + z * 0.0415;
  let bl = x * 0.0557 + y * -0.204 + z * 1.057;
  const lin = (c: number) => {
    c = clamp01(c, 0, 1);
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  return [
    Math.round(clamp01(lin(r), 0, 1) * 255),
    Math.round(clamp01(lin(g), 0, 1) * 255),
    Math.round(clamp01(lin(bl), 0, 1) * 255),
  ];
}

const ROOT = join(process.cwd(), "Blender", "Lido_Umbrella_Colors");
const OUT = join(ROOT, "processed");
const REVIEW = "C:\\Users\\rober\\Downloads\\ccpatio-lido-umbrella-swatches-review.html";

type ColorMap = {
  img: string;
  code: string;
  officialName: string;
  slug: string;
  needs_mia_name_confirm: boolean;
};

const COLORS: ColorMap[] = [
  {
    img: "IMG_4282.jpeg",
    code: "A1",
    officialName: "Ecru Natural",
    slug: "ecru-natural",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4283.jpeg",
    code: "T7",
    officialName: "Bianco / White",
    slug: "bianco-white",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4284.jpeg",
    code: "T8",
    officialName: "Grigio Perla / Silver Grey",
    slug: "silver-grey",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4285.jpeg",
    code: "T2",
    officialName: "Terracotta",
    slug: "terracotta",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4286.jpeg",
    code: "T3",
    officialName: "Bordeaux",
    slug: "bordeaux",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4287.jpeg",
    code: "T9",
    officialName: "Antracite",
    slug: "antracite",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4288.jpeg",
    code: "S1",
    officialName: "Nero / Black",
    slug: "nero-black",
    needs_mia_name_confirm: false,
  },
  {
    img: "IMG_4289.jpeg",
    code: "T6",
    officialName: "Taupe",
    slug: "taupe",
    needs_mia_name_confirm: false,
  },
];

const LINEAR_DARK = 0.03;
const LINEAR_WHITE = 0.84;

function findToktx(): string {
  const win = "C:\\Program Files\\KTX-Software\\bin\\toktx.exe";
  if (existsSync(win)) return win;
  return "toktx";
}

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(x: number): number {
  const y = Math.min(1, Math.max(0, x));
  const v = y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
  return Math.round(Math.min(255, Math.max(0, v * 255)));
}

function centerLab(rgb: Buffer, size: number): { L: number; a: number; b: number } {
  const half = Math.floor(size / 2);
  const r = 48;
  let n = 0;
  let L = 0;
  let a = 0;
  let b = 0;
  for (let y = half - r; y <= half + r; y++) {
    for (let x = half - r; x <= half + r; x++) {
      const i = (y * size + x) * 3;
      const lab = rgbToLab(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!);
      L += lab[0];
      a += lab[1];
      b += lab[2];
      n++;
    }
  }
  return { L: L / n, a: a / n, b: b / n };
}

/** Lock exact center CIELAB while applying linear dark/white ceilings. */
function lockCenterAndClampLinear(
  rgb: Buffer,
  size: number,
  target: { L: number; a: number; b: number },
): Buffer {
  const cur = centerLab(rgb, size);
  const dL = target.L - cur.L;
  const dA = target.a - cur.a;
  const dB = target.b - cur.b;
  const out = Buffer.alloc(rgb.length);
  for (let i = 0; i < size * size; i++) {
    const o = i * 3;
    const lab = rgbToLab(rgb[o]!, rgb[o + 1]!, rgb[o + 2]!);
    let [r, g, b] = labToRgb(
      Math.min(100, Math.max(0, lab[0] + dL)),
      lab[1] + dA,
      lab[2] + dB,
    );
    let lr = srgbToLinear(r);
    let lg = srgbToLinear(g);
    let lb = srgbToLinear(b);
    const maxC = Math.max(lr, lg, lb);
    const minC = Math.min(lr, lg, lb);
    if (maxC > LINEAR_WHITE && maxC > 1e-6) {
      const s = LINEAR_WHITE / maxC;
      lr *= s;
      lg *= s;
      lb *= s;
    }
    if (minC < LINEAR_DARK) {
      const lift = LINEAR_DARK - minC;
      lr += lift;
      lg += lift;
      lb += lift;
    }
    out[o] = linearToSrgb(lr);
    out[o + 1] = linearToSrgb(lg);
    out[o + 2] = linearToSrgb(lb);
  }
  return out;
}

/**
 * Detect fabric square on cream catalog card via center seed + chroma/luma distance.
 * Returns full-res extract box inset from pinked edges.
 */
async function cropFabricInterior(abs: string): Promise<{
  extract: { left: number; top: number; width: number; height: number };
  orientedW: number;
  orientedH: number;
  rotated: Buffer;
}> {
  // Materialize EXIF-oriented pixels first — .metadata() after .rotate() can
  // still report pre-orientation width/height (e.g. iPhone orientation=6).
  const rotatedInfo = await sharp(abs)
    .rotate()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = rotatedInfo.info.width;
  const H = rotatedInfo.info.height;
  const rotated = await sharp(abs).rotate().png().toBuffer();
  if (!W || !H) throw new Error(`bad dims ${abs}`);

  const workW = 640;
  const workH = Math.round((workW / W) * H);
  const { data, info } = await sharp(rotated)
    .resize(workW, workH, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;

  // Seed: prefer image center (swatch is framed centrally in these shots).
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  const seedLab = rgbToLab(
    data[(cy * w + cx) * 3]!,
    data[(cy * w + cx) * 3 + 1]!,
    data[(cy * w + cx) * 3 + 2]!,
  );

  // Card paper is near-neutral high-L. Fabric differs in L or chroma.
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lab = rgbToLab(data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!);
    const dL = lab[0] - seedLab[0];
    const dA = lab[1] - seedLab[1];
    const dB = lab[2] - seedLab[2];
    const dist = Math.sqrt(dL * dL + dA * dA + dB * dB);
    // Also reject near-white paper even if seed is light fabric.
    const paperLike = lab[0] > 82 && Math.hypot(lab[1], lab[2]) < 8;
    mask[i] = !paperLike && dist < 28 ? 1 : 0;
  }

  // Connected component from center seed.
  const seen = new Uint8Array(w * h);
  const stack = [cy * w + cx];
  seen[cy * w + cx] = 1;
  let minX = cx;
  let maxX = cx;
  let minY = cy;
  let maxY = cy;
  let count = 0;
  while (stack.length) {
    const p = stack.pop()!;
    if (!mask[p]) continue;
    count++;
    const x = p % w;
    const y = (p / w) | 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (seen[ni]) continue;
      seen[ni] = 1;
      if (mask[ni]) stack.push(ni);
    }
  }

  // Fallback: center 55% square if flood failed.
  if (count < (w * h) * 0.04) {
    const side = Math.floor(Math.min(w, h) * 0.55);
    minX = Math.floor((w - side) / 2);
    maxX = minX + side - 1;
    minY = Math.floor((h - side) / 2);
    maxY = minY + side - 1;
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const side = Math.floor(Math.min(bw, bh) * 0.78); // inset past pinked edges
  const cxBox = Math.floor((minX + maxX) / 2);
  const cyBox = Math.floor((minY + maxY) / 2);
  let sx = Math.max(0, cxBox - Math.floor(side / 2));
  let sy = Math.max(0, cyBox - Math.floor(side / 2));
  if (sx + side > w) sx = w - side;
  if (sy + side > h) sy = h - side;

  const scaleX = W / w;
  const scaleY = H / h;
  let left = Math.floor(sx * scaleX);
  let top = Math.floor(sy * scaleY);
  let sq = Math.floor(side * Math.min(scaleX, scaleY));
  sq = Math.max(64, Math.min(sq, W, H));
  left = Math.max(0, Math.min(left, W - sq));
  top = Math.max(0, Math.min(top, H - sq));
  // Final hard clamp — sharp extract fails if any edge overflows by 1px.
  if (left + sq > W) sq = W - left;
  if (top + sq > H) sq = H - top;
  sq = Math.max(32, Math.min(sq, W - left, H - top));

  return {
    extract: { left, top, width: sq, height: sq },
    orientedW: W,
    orientedH: H,
    rotated,
  };
}

async function processOne(c: ColorMap) {
  const abs = join(ROOT, c.img);
  if (!existsSync(abs)) throw new Error(`missing ${abs}`);
  const dir = join(OUT, c.slug);
  mkdirSync(dir, { recursive: true });

  const crop = await cropFabricInterior(abs);
  const oW = crop.orientedW;
  const oH = crop.orientedH;
  let { left, top, width, height } = crop.extract;
  const side = Math.max(32, Math.min(width, height, oW - left, oH - top));
  left = Math.max(0, Math.min(left, oW - side));
  top = Math.max(0, Math.min(top, oH - side));
  const extract = { left, top, width: side, height: side };
  console.log(
    JSON.stringify({
      slug: c.slug,
      oriented: { oW, oH },
      extract,
    }),
  );

  const raw2048 = await sharp(crop.rotated)
    .extract(extract)
    .resize(2048, 2048, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .raw()
    .toBuffer();

  const target = centerLab(raw2048, 2048);
  let rgb = flattenIllumination(raw2048, 2048, "gaussian");
  rgb = seamlessToroidalWrap(rgb, 2048, 0.1);
  rgb = lockCenterAndClampLinear(rgb, 2048, target);
  // Re-lock opposite edges after clamp
  for (let y = 0; y < 2048; y++) {
    for (let ch = 0; ch < 3; ch++) {
      const a = rgb[(y * 2048) * 3 + ch]!;
      const b = rgb[(y * 2048 + 2047) * 3 + ch]!;
      const avg = Math.round((a + b) / 2);
      rgb[(y * 2048) * 3 + ch] = avg;
      rgb[(y * 2048 + 2047) * 3 + ch] = avg;
    }
  }
  for (let x = 0; x < 2048; x++) {
    for (let ch = 0; ch < 3; ch++) {
      const a = rgb[x * 3 + ch]!;
      const b = rgb[((2047 * 2048 + x) * 3) + ch]!;
      const avg = Math.round((a + b) / 2);
      rgb[x * 3 + ch] = avg;
      rgb[((2047 * 2048 + x) * 3) + ch] = avg;
    }
  }

  const masterPng = join(dir, `${c.slug}-albedo-2048.png`);
  await sharp(rgb, { raw: { width: 2048, height: 2048, channels: 3 } })
    .png()
    .toFile(masterPng);

  const swatch512 = join(dir, `${c.slug}-swatch-512.webp`);
  await sharp(masterPng).resize(512, 512).webp({ quality: 90 }).toFile(swatch512);

  const ar1024 = join(dir, `${c.slug}-ar-1024.jpg`);
  await sharp(masterPng).resize(1024, 1024).jpeg({ quality: 92, mozjpeg: true }).toFile(ar1024);

  // 3x3 seam proof
  const tile512 = await sharp(masterPng).resize(512, 512).png().toBuffer();
  const seam = join(dir, `${c.slug}-seam-3x3.png`);
  await sharp({
    create: {
      width: 1536,
      height: 1536,
      channels: 3,
      background: { r: 240, g: 240, b: 240 },
    },
  })
    .composite(
      [0, 1, 2].flatMap((row) =>
        [0, 1, 2].map((col) => ({
          input: tile512,
          left: col * 512,
          top: row * 512,
        })),
      ),
    )
    .png()
    .toFile(seam);

  // Original preview 512 for review sheet
  const origPrev = join(dir, `${c.slug}-original-preview.jpg`);
  await sharp(abs).rotate().resize(512, 512, { fit: "inside" }).jpeg({ quality: 85 }).toFile(origPrev);

  const toktx = findToktx();
  const ktx2048 = join(dir, `${c.slug}-albedo-2048.ktx2`);
  const ktx1024 = join(dir, `${c.slug}-albedo-1024.ktx2`);
  const png1024 = join(dir, `${c.slug}-albedo-1024.png`);
  await sharp(masterPng).resize(1024, 1024).png().toFile(png1024);

  for (const [src, dst] of [
    [masterPng, ktx2048],
    [png1024, ktx1024],
  ] as const) {
    const r = spawnSync(
      toktx,
      ["--t2", "--uastc", "2", "--zcmp", "18", "--genmipmap", dst, src],
      { encoding: "utf8" },
    );
    if (r.status !== 0) {
      throw new Error(`toktx failed for ${dst}: ${r.stdout}\n${r.stderr}`);
    }
  }

  const after = centerLab(rgb, 2048);
  const manifest = {
    slug: c.slug,
    code: c.code,
    officialName: c.officialName,
    needs_mia_name_confirm: c.needs_mia_name_confirm,
    source: c.img,
    extract,
    centerLabLocked: {
      before: target,
      after,
      deltaE: Math.hypot(after.L - target.L, after.a - target.a, after.b - target.b),
    },
    linearClamp: { darkFloor: LINEAR_DARK, whiteCeiling: LINEAR_WHITE },
    outputs: {
      swatch512: `${c.slug}-swatch-512.webp`,
      albedo2048Ktx2: `${c.slug}-albedo-2048.ktx2`,
      albedo1024Ktx2: `${c.slug}-albedo-1024.ktx2`,
      ar1024: `${c.slug}-ar-1024.jpg`,
      seam3x3: `${c.slug}-seam-3x3.png`,
    },
    product: {
      hubSku: "FIN-TJM-UMB",
      wooId: 28337,
      launch_phase: "later",
    },
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { ...c, dir, swatch512, seam, origPrev, manifest };
}

function buildReviewHtml(
  rows: Awaited<ReturnType<typeof processOne>>[],
  catalog: Record<string, unknown>,
) {
  const toDataUri = (p: string, mime: string) => {
    const b64 = readFileSync(p).toString("base64");
    return `data:${mime};base64,${b64}`;
  };

  const cards = rows
    .map((r) => {
      const orig = toDataUri(r.origPrev, "image/jpeg");
      const sw = toDataUri(r.swatch512, "image/webp");
      const seam = toDataUri(r.seam, "image/png");
      return `<article class="card">
  <header><strong>${r.code}</strong> · ${r.officialName} <span class="slug">${r.slug}</span></header>
  <div class="grid">
    <figure><img src="${orig}" alt="original"/><figcaption>Original photo</figcaption></figure>
    <figure><img src="${sw}" alt="swatch"/><figcaption>Cropped / delighted 512</figcaption></figure>
    <figure><img src="${seam}" alt="seam"/><figcaption>Live 3×3 canopy seam test</figcaption></figure>
  </div>
  <p class="meta">ΔE center lock ${r.manifest.centerLabLocked.deltaE.toFixed(3)} · mia_confirm=${r.needs_mia_name_confirm}</p>
</article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>CC Patio — Lido Umbrella Canopy Swatches Review</title>
<style>
  :root { color-scheme: light; --ink:#1a1a1a; --muted:#666; --line:#ddd; --bg:#f6f4f1; }
  body { margin:0; font:14px/1.45 "Segoe UI", system-ui, sans-serif; color:var(--ink); background:var(--bg); }
  header.page { padding:28px 32px 12px; }
  h1 { margin:0 0 6px; font-size:22px; letter-spacing:.02em; }
  .sub { color:var(--muted); max-width:920px; }
  .catalog { margin:12px 32px 24px; padding:14px 16px; background:#fff; border:1px solid var(--line); }
  .catalog pre { white-space:pre-wrap; margin:8px 0 0; font-size:12px; }
  .card { margin:0 24px 28px; padding:16px; background:#fff; border:1px solid var(--line); }
  .card header { margin-bottom:12px; font-size:15px; }
  .slug { color:var(--muted); font-weight:400; margin-left:8px; }
  .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
  figure { margin:0; }
  img { width:100%; height:auto; display:block; background:#eee; border:1px solid var(--line); }
  figcaption { margin-top:6px; color:var(--muted); font-size:12px; }
  .meta { margin:10px 0 0; color:var(--muted); font-size:12px; }
  @media (max-width:900px){ .grid { grid-template-columns:1fr; } }
</style>
</head>
<body>
<header class="page">
  <h1>Lido Umbrella · 8 Canopy Swatches</h1>
  <p class="sub">Original vs delighted 512 swatch vs 3×3 seamless canopy seam test. Raw IMG_4282–4289 untouched. Zero Woo writes.</p>
</header>
<section class="catalog">
  <strong>Catalog status (GET-only)</strong>
  <pre>${JSON.stringify(catalog, null, 2)}</pre>
</section>
${cards}
</body>
</html>`;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const results = [];
  for (const c of COLORS) {
    console.log(`processing ${c.img} → ${c.slug}`);
    results.push(await processOne(c));
  }

  const catalog = {
    hub: {
      sku: "FIN-TJM-UMB",
      name: "LIDO UMBRELLA",
      launch_phase: "later",
      mia_approval_status: "pending",
      is_active: true,
      model_3d_glb_url:
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-TJM-UMB/model.glb",
      v2_candidate_glb_url: null,
      canopy_options_in_hub: "none assigned yet — provisional from printed swatch cards",
    },
    woo: {
      id: 28337,
      name: "Lido Umbrella",
      sku: "FIN-TJM-UMB",
      status: "publish",
      permalink: "https://www.ccpatio.com/product/lido-3m-umbrella-no-base/",
      attributes: [],
      glb: null,
      poster: null,
      engine: null,
      w3d_enabled: "yes",
      canopy_option_names: [],
    },
    color_mapping: COLORS,
    woo_writes: 0,
  };

  writeFileSync(join(OUT, "manifest-all.json"), JSON.stringify({ catalog, colors: results.map((r) => r.manifest) }, null, 2));
  writeFileSync(REVIEW, buildReviewHtml(results, catalog), "utf8");
  console.log(JSON.stringify({ ok: true, out: OUT, review: REVIEW, count: results.length, woo_writes: 0 }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
