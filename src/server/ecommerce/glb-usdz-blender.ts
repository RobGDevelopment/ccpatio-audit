/**
 * Optional headless-Blender .GLB → .USDZ fallback (ops / CLI).
 * Kept separate so Next.js Turbopack does not trace child_process into routes.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function whichBlender(): Promise<string | null> {
  const candidates =
    process.platform === "win32" ? ["blender", "blender.exe"] : ["blender"];
  for (const bin of candidates) {
    const found = await new Promise<boolean>((resolve) => {
      const child = spawn(/*turbopackIgnore: true*/ bin, ["--version"], {
        stdio: "ignore",
        shell: true,
      });
      child.on("error", () => resolve(false));
      child.on("exit", (code) => resolve(code === 0));
    });
    if (found) return bin;
  }
  return null;
}

export async function convertGlbToUsdzWithBlender(
  glbBytes: Uint8Array,
): Promise<Uint8Array> {
  const blender = await whichBlender();
  if (!blender) throw new Error("Blender not found on PATH");
  const dir = await mkdtemp(join(tmpdir(), "ccpatio-glb-usdz-"));
  const glbPath = join(dir, "model.glb");
  const usdzPath = join(dir, "model.usdz");
  try {
    await writeFile(glbPath, glbBytes);
    const py = `
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=r${JSON.stringify(glbPath)})
bpy.ops.wm.usd_export(filepath=r${JSON.stringify(usdzPath)}, export_materials=True)
`;
    const scriptPath = join(dir, "export.py");
    await writeFile(scriptPath, py, "utf8");
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        /*turbopackIgnore: true*/ blender,
        ["--background", "--python", scriptPath],
        { stdio: "ignore", shell: true },
      );
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Blender exited with code ${code}`));
      });
    });
    const buf = await readFile(usdzPath);
    return new Uint8Array(buf);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
