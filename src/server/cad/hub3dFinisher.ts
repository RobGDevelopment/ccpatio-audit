/**
 * Hub in-house 3D finisher orchestrator (PR #29 + PR #45 Finisher v2.1).
 * Resolves Blender, guards Collada .zip/.dae inputs, optionally pre-converts
 * via trimesh when Blender lacks collada_import, then runs
 * `scripts/cad/hub-3d-finisher.py` fail-closed against a QA JSON contract.
 *
 * v2.1 writes ONLY local candidate artifacts; uploads must go to
 * `cad-models/v2-candidates/<SKU>/` via `uploadV2CandidateArtifacts`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import {
  FINISHER_V21_CONTRACT,
  assertV2CandidateStoragePath,
  buildV2CandidateObjectPath,
  publicUrlForCadObject,
  rankCadSourceCandidates,
  CAD_MODELS_BUCKET,
} from "@/server/cad/v2CandidatePaths";
import { evaluateGateA, type GateAReport } from "@/server/cad/gateA";

/** Public Supabase cad-models prefix allowed for live `_w3d_model_url`. */
export const SUPABASE_CAD_MODELS_PUBLIC_PREFIX =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/";

export const WWW_CCPATIO_ORIGIN = "https://www.ccpatio.com";

/**
 * PR #48 — re-encode hero posters through lossy WebP (q=80) so Gate A
 * `15_000 <= bytes <= 120_000` never sees a 1.8 MB lossless bomb.
 * Safe to call on already-lossy posters (idempotent size shrink).
 */
export async function encodeLossyHeroPosterWebp(
  inputPath: string,
  outputPath: string = inputPath,
): Promise<{ bytes: number; path: string; quality: number }> {
  const quality: number =
    FINISHER_V21_CONTRACT.gateA.heroPosterWebpQuality ?? 80;
  const maxEdge: number = FINISHER_V21_CONTRACT.gateA.heroPosterMaxEdge ?? 1600;
  const maxBytes: number =
    FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes ?? 120_000;
  const minBytes: number =
    FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes ?? 15_000;

  const sharpMod = await import("sharp");
  const sharp = sharpMod.default;
  const meta = await sharp(inputPath).metadata();
  const srcBytes = (await stat(inputPath)).size;

  async function encodeAt(
    edge: number,
    q: number,
    nearLossless = false,
  ): Promise<Buffer> {
    return sharp(inputPath)
      .rotate()
      .resize({
        width: edge,
        height: edge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({
        quality: q,
        effort: 6,
        nearLossless,
        smartSubsample: true,
      })
      .toBuffer();
  }

  let q: number = quality;
  let edge: number = maxEdge;
  let buf = await encodeAt(edge, q);

  // Over mobile LCP cap → shrink edge + quality.
  if (buf.length > maxBytes) {
    edge = 1200;
    q = Math.max(60, q - 12);
    buf = await encodeAt(edge, q);
  }
  if (buf.length > maxBytes) {
    edge = 1200;
    q = Math.max(55, q - 10);
    buf = await encodeAt(edge, q);
  }

  // Under blank-clip floor → raise quality (simple resin tables compress hard at q80).
  // Target band is still lossy WebP inside [15 KB, 120 KB] — never ship PNG-as-webp bombs.
  if (buf.length < minBytes) {
    q = 90;
    edge = maxEdge;
    buf = await encodeAt(edge, q);
  }
  if (buf.length < minBytes) {
    q = 95;
    buf = await encodeAt(edge, q);
  }
  if (buf.length < minBytes) {
    q = 95;
    buf = await encodeAt(edge, q, true);
  }

  await writeFile(outputPath, buf);
  if (buf.length < minBytes || buf.length > maxBytes) {
    throw new Error(
      `lossy_hero_poster_size_gate: ${buf.length} B not in [${minBytes}, ${maxBytes}] ` +
        `(q=${q} edge=${edge} src=${srcBytes}B ${meta.width ?? "?"}x${meta.height ?? "?"})`,
    );
  }
  return { bytes: buf.length, path: outputPath, quality: q };
}

export type Hub3dShadingMode = "rigid" | "smooth";

export type Hub3dFinisherInput = {
  /** Absolute path to .obj / .glb / .gltf / .dae / Collada .zip */
  inputPath: string;
  sku: string;
  /** Physical inches [length, width, height] */
  targetInches: [number, number, number];
  /**
   * Canonical=Source pairs, e.g. { Frame: "_Color_M06_4", Top: "_Carrera_Marble_14" }.
   * Keys are canonical usemtl names; values are source material names.
   */
  materialMap: Record<string, string>;
  shading?: Hub3dShadingMode;
  /**
   * When set, every material slot is renamed/collapsed to this canonical
   * usemtl (SketchUp multi-slot harvest → single Frame/Body for W3D swatches).
   */
  mergeAllTo?: string;
  /** UV density calibrated from sibling OBJs (UV units per physical inch). */
  uvPerInch?: number;
  bevelMm?: number;
  bevelSegments?: number;
  /** Optional output directory; defaults to a temp dir under os.tmpdir(). */
  outDir?: string;
  /** Repo root (for locating scripts/cad/hub-3d-finisher.py). */
  repoRoot?: string;
  /** Injected blender path for tests. */
  blenderPath?: string | null;
  /** PR #45 Finisher v2.1 mode (default true for new callers). */
  finisherVersion?: "1.0" | "2.1";
  archetype?: string;
  enablePillows?: boolean;
  requireFixedAccentDark?: boolean;
  /**
   * Gate A required configurable slots (e.g. Frame+Cushion from live WAPF /
   * Tier-1 skuSlotOverrides.json). Fail-closed when compiled GLB omits any.
   */
  requiredSlots?: string[];
  /** Optional path to skuSlotOverrides.json (defaults to repo src/lib/3d/). */
  skuSlotOverridesPath?: string;
  bakeAo?: boolean;
  bakePoster?: boolean;
  /** Skip gltfpack/toktx (unit tests). */
  skipCompress?: boolean;
};

export type Hub3dFinisherQa = {
  ok: boolean;
  sku?: string;
  error?: string;
  qa_errors?: string[];
  stage2?: {
    mode?: string;
    bevel_applied?: boolean;
    bevel_width_in?: number;
    bevel_segments?: number;
  };
  stage3?: {
    uv_per_inch?: number;
    uv_span_u?: number;
    uv_span_v?: number;
    uv_loop_count?: number;
  };
  stage4?: {
    final_up?: string;
    bbox_size?: number[];
    bbox_min?: number[];
    usemtl?: string[];
    material_renames?: Array<{ from: string; to: string }>;
  };
  exports?: {
    obj?: string;
    mtl?: string | null;
    glb?: string;
    obj_bytes?: number;
    glb_bytes?: number;
  };
  [key: string]: unknown;
};

export type Hub3dFinisherResult = {
  ok: true;
  sku: string;
  outDir: string;
  objPath: string;
  mtlPath: string | null;
  glbPath: string;
  qaPath: string;
  qa: Hub3dFinisherQa;
  usemtl: string[];
  bboxInches: [number, number, number];
  /** PR #45 */
  finisherVersion?: string;
  sha8?: string;
  aoPngPath?: string | null;
  aoKtx2Path?: string | null;
  posterPath?: string | null;
  gateA?: GateAReport;
};

export type Hub3dUrlAllowlistDecision =
  | { allowed: true; normalized: string; host: "www" | "supabase" }
  | { allowed: false; reason: string };

/**
 * Allowlist for Hub-pushed `_w3d_model_url` values after PR #29:
 * - https://www.ccpatio.com/.../*.obj (legacy Yardi hosting)
 * - https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/.../*.obj
 * Staging / unrelated hosts are refused.
 */
export function classifyW3dModelUrlForAllowlist(
  raw: string | null | undefined,
): Hub3dUrlAllowlistDecision {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { allowed: false, reason: "empty" };
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { allowed: false, reason: "invalid_url" };
  }
  if (u.protocol !== "https:") {
    return { allowed: false, reason: "non_https" };
  }
  const host = u.hostname.toLowerCase();
  const pathLower = u.pathname.toLowerCase();
  if (!pathLower.endsWith(".obj")) {
    return { allowed: false, reason: "not_obj" };
  }

  if (
    host === "www.ccpatio.com" ||
    host === "ccpatio.com" ||
    host === "ccpatiodev2.primeview.com"
  ) {
    u.protocol = "https:";
    u.hostname = "www.ccpatio.com";
    return { allowed: true, normalized: u.toString(), host: "www" };
  }

  if (host === "nnvxmrwazvxuojgvzxrz.supabase.co") {
    const prefix = "/storage/v1/object/public/cad-models/";
    if (!u.pathname.startsWith(prefix)) {
      return { allowed: false, reason: "supabase_non_cad_models" };
    }
    return { allowed: true, normalized: u.toString(), host: "supabase" };
  }

  if (/primeview\.com$/i.test(host)) {
    return { allowed: false, reason: "staging_primeview" };
  }
  return { allowed: false, reason: `host_not_allowlisted:${host}` };
}

/** QA contract constants used by Vitest + runtime fail-closed checks. */
export const HUB3D_QA_CONTRACT = {
  bevelMm: 2,
  bevelSegments: 2,
  angleLimitDeg: 30,
  floorOriginEpsilonIn: 0.05,
  bboxToleranceIn: 0.75,
  requiredExportExts: [".obj", ".mtl", ".glb"] as const,
  upAxis: "Y-up" as const,
} as const;

/** PR #45 Finisher v2.1 contract (re-export for tests). */
export const HUB3D_V21_QA_CONTRACT = {
  ...FINISHER_V21_CONTRACT,
  floorOriginEpsilonIn: 0.15,
  bboxToleranceIn: 1.5,
  requiredExportExts: [".glb"] as const,
  upAxis: "Y-up" as const,
} as const;

export function buildCanonicalMaterialsArg(
  materialMap: Record<string, string>,
): string {
  // Python expects Canonical=Source
  return Object.entries(materialMap)
    .map(([canonical, source]) => `${canonical}=${source}`)
    .join(",");
}

export function assertQaContract(qa: Hub3dFinisherQa): void {
  if (!qa || qa.ok !== true) {
    throw new Error(
        `Hub3D QA failed: ${qa?.error ?? ((qa?.qa_errors || []).join(";") || "unknown")}`,
    );
  }
  if ((qa.stage4?.final_up || "") !== HUB3D_QA_CONTRACT.upAxis) {
    throw new Error(`Hub3D QA up-axis mismatch: ${qa.stage4?.final_up}`);
  }
  const minY = qa.stage4?.bbox_min?.[1];
  const finisherVer = String(
    (qa as { finisher_version?: string }).finisher_version || "",
  );
  const v21 = finisherVer === "2.1" || finisherVer.startsWith("2.1.");
  const floorEps = v21
    ? HUB3D_V21_QA_CONTRACT.floorOriginEpsilonIn
    : HUB3D_QA_CONTRACT.floorOriginEpsilonIn;
  if (typeof minY === "number" && Math.abs(minY) > floorEps) {
    throw new Error(`Hub3D QA floor origin failed: minY=${minY}`);
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function resolveBlenderExecutable(
  explicit?: string | null,
): Promise<string> {
  if (explicit) {
    if (!(await pathExists(explicit))) {
      throw new Error(`Blender not found at ${explicit}`);
    }
    return explicit;
  }
  const candidates: string[] = [];
  if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Blender Foundation\\Blender 5.1\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 5.0\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 4.4\\blender.exe",
      "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe",
    );
    // Glob Blender* folders
    try {
      const root = "C:\\Program Files\\Blender Foundation";
      const dirs = await readdir(root, { withFileTypes: true });
      for (const d of dirs) {
        if (d.isDirectory() && /^Blender/i.test(d.name)) {
          candidates.push(join(root, d.name, "blender.exe"));
        }
      }
    } catch {
      /* ignore */
    }
    candidates.push("blender.exe", "blender");
  } else {
    candidates.push("blender");
  }
  for (const c of candidates) {
    if (c.includes("\\") || c.includes("/")) {
      if (await pathExists(c)) return c;
      continue;
    }
    const ok = await new Promise<boolean>((resolvePromise) => {
      const child = spawn(c, ["--version"], { stdio: "ignore", shell: true });
      child.on("error", () => resolvePromise(false));
      child.on("exit", (code) => resolvePromise(code === 0));
    });
    if (ok) return c;
  }
  throw new Error(
    "blender.exe not found — install via winget install -e --id BlenderFoundation.Blender",
  );
}

function readMagic(buf: Buffer): { kind: "zip" | "xml" | "other"; head: string } {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return { kind: "zip", head: "PK\\x03\\x04" };
  }
  const head = buf.subarray(0, Math.min(64, buf.length)).toString("utf8");
  if (head.trimStart().startsWith("<?xml")) {
    return { kind: "xml", head: "<?xml" };
  }
  return { kind: "other", head: head.slice(0, 16) };
}

async function unzipArchive(zipPath: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  if (process.platform === "win32") {
    await new Promise<void>((resolvePromise, reject) => {
      const ps = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(destDir)} -Force`,
        ],
        { shell: false },
      );
      ps.on("error", reject);
      ps.on("exit", (code) => {
        if (code === 0) resolvePromise();
        else reject(new Error(`Expand-Archive exited ${code}`));
      });
    });
    return;
  }
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("unzip", ["-o", zipPath, "-d", destDir], { shell: false });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`unzip exited ${code}`));
    });
  });
}

async function findFirstDae(root: string): Promise<string | null> {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (/\.dae$/i.test(e.name)) return full;
    }
  }
  return null;
}

/**
 * Collada / SketchUp warehouse guard:
 * - PK\\x03\\x04 → unzip and locate internal .dae
 * - <?xml → copy raw bytes as .dae
 */
export async function resolveColladaInput(
  inputPath: string,
  workDir: string,
): Promise<{ resolvedPath: string; kind: string }> {
  const ext = extname(inputPath).toLowerCase();
  const buf = await readFile(inputPath);
  const magic = readMagic(buf);

  if (ext === ".dae") {
    return { resolvedPath: inputPath, kind: "dae" };
  }

  if (magic.kind === "xml" && (ext === ".zip" || ext === ".dae" || ext === ".xml")) {
    const dest = join(workDir, `${basename(inputPath, ext)}.dae`);
    await writeFile(dest, buf);
    return { resolvedPath: dest, kind: "xml_as_dae" };
  }

  if (magic.kind === "zip" || ext === ".zip") {
    const extractDir = join(workDir, "unzipped");
    await mkdir(extractDir, { recursive: true });
    await unzipArchive(inputPath, extractDir);
    const daePath = await findFirstDae(extractDir);
    if (!daePath) {
      throw new Error("Collada zip contains no .dae entry");
    }
    const dest = join(workDir, basename(daePath));
    await copyFile(daePath, dest);
    return { resolvedPath: dest, kind: "zip_dae" };
  }

  return { resolvedPath: inputPath, kind: ext.replace(".", "") || "raw" };
}

async function blenderSupportsCollada(blender: string): Promise<boolean> {
  // Blender 5.x often exposes a stub operator that raises on call — require poll().
  const py = `
import bpy, sys
op = getattr(bpy.ops.wm, "collada_import", None)
ok = False
if op is not None:
    try:
        ok = bool(op.poll()) if hasattr(op, "poll") else False
    except Exception:
        ok = False
print("COLLADA_IMPORT", ok)
sys.exit(0 if ok else 3)
`;
  const dir = await mkdtemp(join(tmpdir(), "ccpatio-collada-probe-"));
  const script = join(dir, "probe.py");
  try {
    await writeFile(script, py, "utf8");
    const code = await new Promise<number>((resolvePromise) => {
      const child = spawn(
        blender,
        ["--background", "--python", script],
        { stdio: "ignore", shell: false },
      );
      child.on("error", () => resolvePromise(1));
      child.on("exit", (c) => resolvePromise(c ?? 1));
    });
    return code === 0;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Pre-convert .dae → .glb via a temp venv with trimesh+pycollada when Blender
 * cannot import Collada natively.
 */
export async function preconvertDaeViaTrimesh(
  daePath: string,
  outGlbPath: string,
): Promise<void> {
  const venvDir = await mkdtemp(join(tmpdir(), "ccpatio-trimesh-venv-"));
  const isWin = process.platform === "win32";
  const py = isWin ? join(venvDir, "Scripts", "python.exe") : join(venvDir, "bin", "python");
  const run = (cmd: string, args: string[]) =>
    new Promise<void>((resolvePromise, reject) => {
      const child = spawn(cmd, args, { stdio: "inherit", shell: false });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolvePromise();
        else reject(new Error(`${cmd} exited ${code}`));
      });
    });
  try {
    await run(isWin ? "py" : "python3", ["-m", "venv", venvDir]).catch(async () => {
      await run("python", ["-m", "venv", venvDir]);
    });
    await run(py, ["-m", "pip", "install", "--quiet", "trimesh", "pycollada", "numpy"]);
    const convertPy = join(venvDir, "convert.py");
    await writeFile(
      convertPy,
      `
import sys
import trimesh
src, dst = sys.argv[1], sys.argv[2]
mesh = trimesh.load(src, force="scene")
mesh.export(dst)
print("TRIMESH_OK", dst)
`,
      "utf8",
    );
    await run(py, [convertPy, daePath, outGlbPath]);
  } finally {
    // Keep venv for debugging on failure; always attempt cleanup
    await rm(venvDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runHub3dFinisher(
  input: Hub3dFinisherInput,
): Promise<Hub3dFinisherResult> {
  const repoRoot = input.repoRoot ?? process.cwd();
  const scriptPath = join(repoRoot, "scripts", "cad", "hub-3d-finisher.py");
  if (!(await pathExists(scriptPath))) {
    throw new Error(`Missing finisher script: ${scriptPath}`);
  }
  const blender = await resolveBlenderExecutable(input.blenderPath);
  const outDir =
    input.outDir ??
    (await mkdtemp(join(tmpdir(), `ccpatio-hub3d-${input.sku}-`)));
  await mkdir(outDir, { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), "ccpatio-hub3d-work-"));
  const v21 = (input.finisherVersion ?? "2.1") === "2.1";

  try {
    let resolved = await resolveColladaInput(input.inputPath, workDir);
    const ext = extname(resolved.resolvedPath).toLowerCase();
    if (ext === ".dae") {
      const hasCollada = await blenderSupportsCollada(blender);
      if (!hasCollada) {
        const glb = join(workDir, `${input.sku}-pre.glb`);
        await preconvertDaeViaTrimesh(resolved.resolvedPath, glb);
        resolved = { resolvedPath: glb, kind: "trimesh_glb" };
      }
    }

    const qaPath = join(outDir, `${input.sku}.qa.json`);
    const materialsArg = buildCanonicalMaterialsArg(input.materialMap);
    const mergeAllTo = (input.mergeAllTo || "").trim();
    const requiredSlots = (input.requiredSlots ?? []).filter(Boolean);
    // Expected usemtl = required configurable swatch slots only.
    // Do NOT require every binding destination (e.g. incidental Pillows on a
    // chair mesh) — that falsely fails Gate A when enablePillows is false.
    const expected =
      mergeAllTo ||
      [
        ...new Set([
          ...(requiredSlots.length
            ? requiredSlots
            : Object.keys(input.materialMap)),
          ...(input.requireFixedAccentDark ? ["Fixed_Accent_Dark"] : []),
        ]),
      ].join(",");
    const overridesPath =
      input.skuSlotOverridesPath ??
      join(repoRoot, "src", "lib", "3d", "skuSlotOverrides.json");
    const args = [
      "--background",
      "--python",
      scriptPath,
      "--",
      "--input",
      resolved.resolvedPath,
      "--out-dir",
      outDir,
      "--sku",
      input.sku,
      "--target-inches",
      input.targetInches.join(","),
      "--canonical-materials",
      materialsArg,
      "--expected-usemtl",
      expected,
      "--shading",
      input.shading ?? "rigid",
      "--uv-per-inch",
      String(input.uvPerInch ?? (v21 ? 1.0 : 1 / 36)),
      "--bevel-mm",
      String(input.bevelMm ?? HUB3D_QA_CONTRACT.bevelMm),
      "--bevel-segments",
      String(input.bevelSegments ?? HUB3D_QA_CONTRACT.bevelSegments),
      "--qa-json",
      qaPath,
      "--finisher-version",
      v21 ? "2.1" : "1.0",
      "--sku-slot-overrides",
      overridesPath,
    ];
    if (requiredSlots.length) {
      args.push("--required-slots", requiredSlots.join(","));
    }
    if (mergeAllTo) {
      args.push("--merge-all-to", mergeAllTo);
    }
    if (input.archetype) args.push("--archetype", input.archetype);
    if (input.enablePillows) args.push("--enable-pillows");
    if (input.requireFixedAccentDark) args.push("--require-fixed-accent");
    if (input.bakeAo === false) args.push("--no-bake-ao");
    if (input.bakePoster === false) args.push("--no-bake-poster");

    const { stdout, stderr, code } = await new Promise<{
      stdout: string;
      stderr: string;
      code: number;
    }>((resolvePromise, reject) => {
      const child = spawn(blender, args, { shell: false });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("error", reject);
      child.on("exit", (c) =>
        resolvePromise({ stdout, stderr, code: c ?? 1 }),
      );
    });

    let qa: Hub3dFinisherQa = { ok: false, error: "qa_json_missing" };
    if (await pathExists(qaPath)) {
      qa = JSON.parse(await readFile(qaPath, "utf8")) as Hub3dFinisherQa;
    } else {
      qa = {
        ok: false,
        error: `blender_exit_${code}`,
        stderr_tail: stderr.slice(-2000),
        stdout_tail: stdout.slice(-2000),
      };
      await writeFile(qaPath, JSON.stringify(qa, null, 2), "utf8");
    }

    if (code !== 0 || qa.ok !== true) {
      throw new Error(
        `Hub3D finisher failed (exit ${code}): ${qa.error ?? (qa.qa_errors || []).join(";")}`,
      );
    }
    assertQaContract(qa);

    const objPath = join(outDir, `${input.sku}.obj`);
    const rawGlbPath = v21
      ? join(outDir, `${input.sku}.raw.glb`)
      : join(outDir, `${input.sku}.glb`);
    const legacyGlbPath = join(outDir, `${input.sku}.glb`);
    const mtlPath = join(outDir, `${input.sku}.mtl`);

    let glbPath = rawGlbPath;
    if (!(await pathExists(glbPath)) && (await pathExists(legacyGlbPath))) {
      glbPath = legacyGlbPath;
    }
    if (!v21) {
      if (!(await pathExists(objPath)) || !(await pathExists(glbPath))) {
        throw new Error("Hub3D finisher missing .obj/.glb exports");
      }
    } else if (!(await pathExists(glbPath))) {
      throw new Error("Hub3D finisher v2.1 missing raw .glb export");
    }

    const size = qa.stage4?.bbox_size ?? input.targetInches;
    const horiz = [...size].filter((_, i) => i !== 1);
    const sortedHoriz = [...horiz].sort((a, b) => b - a);
    const bboxInches: [number, number, number] = [
      sortedHoriz[0] ?? input.targetInches[0],
      sortedHoriz[1] ?? input.targetInches[1],
      size[1] ?? input.targetInches[2],
    ];

    let aoPngPath: string | null = join(outDir, `${input.sku}.ao.png`);
    if (!(await pathExists(aoPngPath))) aoPngPath = null;
    let posterPath: string | null = join(outDir, `${input.sku}.poster.webp`);
    if (!(await pathExists(posterPath))) posterPath = null;
    const posterPngPath = join(outDir, `${input.sku}.poster.png`);
    const heroPosterPath = join(outDir, "hero_poster.webp");
    let posterBytes = 0;

    // PR #48 — always re-encode through sharp lossy WebP before Gate A / upload.
    // Blender's built-in WEBP is often missing/lossless; prefer sharp from PNG.
    if (!posterPath && (await pathExists(posterPngPath))) {
      posterPath = join(outDir, `${input.sku}.poster.webp`);
      const encoded = await encodeLossyHeroPosterWebp(posterPngPath, posterPath);
      posterBytes = encoded.bytes;
      await copyFile(posterPath, heroPosterPath);
    } else if (posterPath) {
      const encoded = await encodeLossyHeroPosterWebp(posterPath, posterPath);
      posterBytes = encoded.bytes;
      await copyFile(posterPath, heroPosterPath);
    } else if (await pathExists(heroPosterPath)) {
      const encoded = await encodeLossyHeroPosterWebp(
        heroPosterPath,
        heroPosterPath,
      );
      posterBytes = encoded.bytes;
      posterPath = join(outDir, `${input.sku}.poster.webp`);
      await copyFile(heroPosterPath, posterPath);
    }

    let sha8 = "";
    let aoKtx2Path: string | null = null;
    let packedGlb = glbPath;

    if (v21 && !input.skipCompress) {
      const rawBytes = await readFile(glbPath);
      sha8 = createHash("sha256").update(rawBytes).digest("hex").slice(0, 8);
      packedGlb = join(outDir, `${input.sku}.${sha8}.glb`);
      await runGltfpack(glbPath, packedGlb);
      if (aoPngPath) {
        aoKtx2Path = join(outDir, `${input.sku}.ao.${sha8}.ktx2`);
        await runToktx(aoPngPath, aoKtx2Path);
      }
      if (posterPath) {
        const namedPoster = join(outDir, `${input.sku}.poster.${sha8}.webp`);
        await copyFile(posterPath, namedPoster);
        posterPath = namedPoster;
      }
    } else if (v21) {
      const rawBytes = await readFile(glbPath);
      sha8 = createHash("sha256").update(rawBytes).digest("hex").slice(0, 8);
      packedGlb = glbPath;
    }

    if (!posterBytes && posterPath && (await pathExists(posterPath))) {
      posterBytes = (await stat(posterPath)).size;
    }

    const minY = qa.stage4?.bbox_min?.[1] ?? 0;
    const usemtl = qa.stage4?.usemtl ?? Object.keys(input.materialMap);
    const gateA = evaluateGateA({
      sku: input.sku,
      targetLwh: input.targetInches,
      measuredLwh: bboxInches,
      minY,
      uv: {
        hasTexcoord0: true,
        hasTexcoord1: v21,
      },
      materials: {
        names: usemtl,
        requireFixedAccentDark: Boolean(input.requireFixedAccentDark),
        requiredSlots: requiredSlots.length ? requiredSlots : undefined,
        fixedAccentDarkAreaPct:
          typeof (qa as { stage_classify?: { fixed_accent_area_pct?: number } })
            .stage_classify?.fixed_accent_area_pct === "number"
            ? (qa as { stage_classify?: { fixed_accent_area_pct?: number } })
                .stage_classify!.fixed_accent_area_pct!
            : null,
      },
      heroPoster:
        posterBytes > 0
          ? { bytes: posterBytes, uniformLuminance: false }
          : undefined,
    });

    return {
      ok: true,
      sku: input.sku,
      outDir,
      objPath: (await pathExists(objPath)) ? objPath : "",
      mtlPath: (await pathExists(mtlPath)) ? mtlPath : null,
      glbPath: packedGlb,
      qaPath,
      qa,
      usemtl,
      bboxInches,
      finisherVersion: v21 ? "2.1" : "1.0",
      sha8: sha8 || undefined,
      aoPngPath,
      aoKtx2Path,
      posterPath,
      gateA,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function sha256FileSyncHint(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Copy finished assets into a destination folder (e.g. staging before upload). */
export async function copyFinisherExports(
  result: Hub3dFinisherResult,
  destDir: string,
): Promise<{ obj: string; glb: string; mtl: string | null; qa: string }> {
  await mkdir(destDir, { recursive: true });
  const obj = join(destDir, basename(result.objPath || "missing.obj"));
  const glb = join(destDir, basename(result.glbPath));
  const qa = join(destDir, basename(result.qaPath));
  if (result.objPath) await copyFile(result.objPath, obj);
  await copyFile(result.glbPath, glb);
  await copyFile(result.qaPath, qa);
  let mtl: string | null = null;
  if (result.mtlPath) {
    mtl = join(destDir, basename(result.mtlPath));
    await copyFile(result.mtlPath, mtl);
  }
  return { obj, glb, mtl, qa };
}

async function runCmd(
  cmd: string,
  args: string[],
  opts?: { shell?: boolean },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      shell: opts?.shell ?? false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", reject);
    child.on("exit", (c) =>
      resolvePromise({ code: c ?? 1, stdout, stderr }),
    );
  });
}

export async function resolveGltfpackExecutable(): Promise<string> {
  const candidates = ["gltfpack", "gltfpack.cmd"];
  for (const c of candidates) {
    const r = await runCmd(c, [], { shell: true }).catch(() => null);
    // gltfpack with no args exits non-zero but prints usage
    if (r && (r.stdout + r.stderr).toLowerCase().includes("gltfpack")) return c;
  }
  throw new Error("gltfpack not found on PATH");
}

export async function resolveToktxExecutable(): Promise<string> {
  const candidates = [
    "C:\\Program Files\\KTX-Software\\bin\\toktx.exe",
    "toktx",
    "toktx.exe",
  ];
  for (const c of candidates) {
    if (c.includes("\\") || c.includes("/")) {
      if (await pathExists(c)) return c;
      continue;
    }
    const r = await runCmd(c, ["--version"], { shell: true }).catch(() => null);
    if (r && r.code === 0) return c;
  }
  throw new Error("toktx not found — install KTX-Software");
}

export async function runGltfpack(inputGlb: string, outputGlb: string): Promise<void> {
  const exe = await resolveGltfpackExecutable();
  const args = [
    "-i",
    inputGlb,
    "-o",
    outputGlb,
    ...FINISHER_V21_CONTRACT.gltfpackArgs,
  ];
  const r = await runCmd(exe, args as string[], { shell: true });
  if (r.code !== 0 || !(await pathExists(outputGlb))) {
    throw new Error(
      `gltfpack failed (exit ${r.code}): ${(r.stderr || r.stdout).slice(-1000)}`,
    );
  }
}

export async function runToktx(inputPng: string, outputKtx2: string): Promise<void> {
  const exe = await resolveToktxExecutable();
  const args = [...FINISHER_V21_CONTRACT.toktxArgs, outputKtx2, inputPng];
  const r = await runCmd(exe, args as string[], { shell: false });
  if (r.code !== 0 || !(await pathExists(outputKtx2))) {
    throw new Error(
      `toktx failed (exit ${r.code}): ${(r.stderr || r.stdout).slice(-1000)}`,
    );
  }
}

export async function runGateACli(opts: {
  glbPath: string;
  targetInches: [number, number, number];
  sku: string;
  requireFixedAccent?: boolean;
  fixedAccentAreaPct?: number;
  heroPosterPath?: string;
  outJson?: string;
  repoRoot?: string;
  blenderPath?: string | null;
}): Promise<GateAReport> {
  const repoRoot = opts.repoRoot ?? process.cwd();
  const script = join(repoRoot, "scripts", "cad", "qa-assert-glb.py");
  const outJson =
    opts.outJson ?? join(dirname(opts.glbPath), `${opts.sku}.gate-a.json`);
  // Prefer pure-Python path (no Blender required for GLB JSON parse)
  const pyInvocations: Array<{ cmd: string; prefix: string[]; shell?: boolean }> = [
    {
      cmd: "C:\\Program Files\\Blender Foundation\\Blender 5.1\\5.1\\python\\bin\\python.exe",
      prefix: [],
      shell: false,
    },
    { cmd: "py", prefix: ["-3"], shell: false },
    { cmd: "py.exe", prefix: ["-3"], shell: true },
  ];
  let lastErr = "";
  for (const inv of pyInvocations) {
    if (inv.cmd.includes("\\") && !(await pathExists(inv.cmd))) continue;
    const args = [
      ...inv.prefix,
      script,
      "--glb",
      opts.glbPath,
      "--target-inches",
      opts.targetInches.join(","),
      "--sku",
      opts.sku,
      "--out-json",
      outJson,
    ];
    if (opts.requireFixedAccent) args.push("--require-fixed-accent");
    if (typeof opts.fixedAccentAreaPct === "number") {
      args.push("--fixed-accent-area-pct", String(opts.fixedAccentAreaPct));
    }
    if (opts.heroPosterPath) {
      args.push("--hero-poster", opts.heroPosterPath);
    }
    const r = await runCmd(inv.cmd, args, { shell: inv.shell ?? false }).catch(
      (e) => {
        lastErr = String(e);
        return null;
      },
    );
    if (!r) continue;
    if (await pathExists(outJson)) {
      return JSON.parse(await readFile(outJson, "utf8")) as GateAReport;
    }
    lastErr = r.stderr || r.stdout || `exit_${r.code}`;
  }
  throw new Error(`Gate A CLI failed: ${lastErr}`);
}

/**
 * Prefer raw multi-material harvested CAD over single-slot v1 finished .obj.
 */
export function preferRawCadSource(
  candidates: Array<{ url: string; kind: string }>,
): { url: string; kind: string; score: number } | null {
  const ranked = rankCadSourceCandidates(candidates);
  return ranked[0] ?? null;
}

export type V2CandidateUploadResult = {
  sha8: string;
  glbUrl: string;
  aoKtx2Url: string | null;
  posterUrl: string | null;
  gateAUrl: string | null;
  objectPaths: string[];
};

/**
 * Upload Finisher v2.1 artifacts exclusively under cad-models/v2-candidates/<SKU>/.
 * Refuse any path outside that prefix (fail-closed).
 */
export async function uploadV2CandidateArtifacts(opts: {
  sku: string;
  sha8: string;
  glbPath: string;
  aoKtx2Path?: string | null;
  posterPath?: string | null;
  gateAPath?: string | null;
  upsert?: boolean;
}): Promise<V2CandidateUploadResult> {
  const { getSupabaseAdmin, getPublicObjectUrl } = await import(
    "@/lib/supabase-storage"
  );

  const supabase = getSupabaseAdmin();
  const objectPaths: string[] = [];
  const upload = async (
    kind: "glb" | "ao_ktx2" | "poster_webp" | "gate_a",
    localPath: string,
    contentType: string,
  ) => {
    const objectPath = buildV2CandidateObjectPath(opts.sku, opts.sha8, kind);
    assertV2CandidateStoragePath(objectPath);
    const bytes = await readFile(localPath);
    const { error } = await supabase.storage
      .from(CAD_MODELS_BUCKET)
      .upload(objectPath, bytes, {
        upsert: opts.upsert ?? true,
        contentType,
        cacheControl: "31536000",
      });
    if (error) throw new Error(`Supabase upload failed ${objectPath}: ${error.message}`);
    objectPaths.push(objectPath);
    return typeof getPublicObjectUrl === "function"
      ? getPublicObjectUrl(CAD_MODELS_BUCKET, objectPath)
      : publicUrlForCadObject(objectPath);
  };

  // cad-models bucket MIME allowlist is narrow — use octet-stream for all candidate binaries.
  const glbUrl = await upload("glb", opts.glbPath, "application/octet-stream");
  let aoKtx2Url: string | null = null;
  let posterUrl: string | null = null;
  let gateAUrl: string | null = null;
  if (opts.aoKtx2Path && (await pathExists(opts.aoKtx2Path))) {
    aoKtx2Url = await upload(
      "ao_ktx2",
      opts.aoKtx2Path,
      "application/octet-stream",
    );
  }
  if (opts.posterPath && (await pathExists(opts.posterPath))) {
    try {
      posterUrl = await upload(
        "poster_webp",
        opts.posterPath,
        "application/octet-stream",
      );
    } catch {
      posterUrl = await upload("poster_webp", opts.posterPath, "image/webp");
    }
  }
  if (opts.gateAPath && (await pathExists(opts.gateAPath))) {
    gateAUrl = await upload(
      "gate_a",
      opts.gateAPath,
      "application/octet-stream",
    );
  }

  return {
    sha8: opts.sha8,
    glbUrl,
    aoKtx2Url,
    posterUrl,
    gateAUrl,
    objectPaths,
  };
}
