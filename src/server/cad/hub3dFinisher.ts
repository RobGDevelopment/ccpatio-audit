/**
 * Hub in-house 3D finisher orchestrator (PR #29).
 * Resolves Blender, guards Collada .zip/.dae inputs, optionally pre-converts
 * via trimesh when Blender lacks collada_import, then runs
 * `scripts/cad/hub-3d-finisher.py` fail-closed against a QA JSON contract.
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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

/** Public Supabase cad-models prefix allowed for live `_w3d_model_url`. */
export const SUPABASE_CAD_MODELS_PUBLIC_PREFIX =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/";

export const WWW_CCPATIO_ORIGIN = "https://www.ccpatio.com";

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
  if (
    typeof minY === "number" &&
    Math.abs(minY) > HUB3D_QA_CONTRACT.floorOriginEpsilonIn
  ) {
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
    const expected = mergeAllTo || Object.keys(input.materialMap).join(",");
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
      String(input.uvPerInch ?? 1 / 36),
      "--bevel-mm",
      String(input.bevelMm ?? HUB3D_QA_CONTRACT.bevelMm),
      "--bevel-segments",
      String(input.bevelSegments ?? HUB3D_QA_CONTRACT.bevelSegments),
      "--qa-json",
      qaPath,
    ];
    if (mergeAllTo) {
      args.push("--merge-all-to", mergeAllTo);
    }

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
    const glbPath = join(outDir, `${input.sku}.glb`);
    const mtlPath = join(outDir, `${input.sku}.mtl`);
    if (!(await pathExists(objPath)) || !(await pathExists(glbPath))) {
      throw new Error("Hub3D finisher missing .obj/.glb exports");
    }

    const size = qa.stage4?.bbox_size ?? input.targetInches;
    const horiz = [...size].filter((_, i) => i !== 1);
    const sortedHoriz = [...horiz].sort((a, b) => b - a);
    const bboxInches: [number, number, number] = [
      sortedHoriz[0] ?? input.targetInches[0],
      sortedHoriz[1] ?? input.targetInches[1],
      size[1] ?? input.targetInches[2],
    ];

    return {
      ok: true,
      sku: input.sku,
      outDir,
      objPath,
      mtlPath: (await pathExists(mtlPath)) ? mtlPath : null,
      glbPath,
      qaPath,
      qa,
      usemtl: qa.stage4?.usemtl ?? Object.keys(input.materialMap),
      bboxInches,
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
  const obj = join(destDir, basename(result.objPath));
  const glb = join(destDir, basename(result.glbPath));
  const qa = join(destDir, basename(result.qaPath));
  await copyFile(result.objPath, obj);
  await copyFile(result.glbPath, glb);
  await copyFile(result.qaPath, qa);
  let mtl: string | null = null;
  if (result.mtlPath) {
    mtl = join(destDir, basename(result.mtlPath));
    await copyFile(result.mtlPath, mtl);
  }
  return { obj, glb, mtl, qa };
}
