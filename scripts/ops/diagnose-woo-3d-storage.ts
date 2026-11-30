/**
 * Read-only diagnostic: map Yardi `_w3d_*` 3D plugin storage + probe .glb siblings.
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/diagnose-woo-3d-storage.ts
 */
import { createDefaultWooProvisionFetch } from "@/server/ecommerce/woo-store-provisioner";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

async function headOk(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": "CCPatio-Hub-3D-Diagnose/1.0" },
    });
    if (res.ok) return true;
    // Some hosts reject HEAD — try ranged GET
    const get = await fetch(url, {
      headers: {
        "User-Agent": "CCPatio-Hub-3D-Diagnose/1.0",
        Range: "bytes=0-16",
      },
    });
    return get.ok || get.status === 206;
  } catch {
    return false;
  }
}

async function main() {
  await hydrateWooConnectionFromDb().catch(() => undefined);
  const fetchFn = await createDefaultWooProvisionFetch();
  const conn = resolveWooConnection();
  if (!conn.configured) {
    console.error("Woo not configured", conn.reason);
    process.exit(1);
  }
  console.log(JSON.stringify({ wooBase: conn.baseUrl }, null, 2));

  const models: Array<{
    id: number;
    name: string;
    sku: string;
    modelUrl: string;
    enabled: string | null;
    glbSiblingUrl: string | null;
    glbSiblingExists: boolean;
    gltfSiblingExists: boolean;
  }> = [];

  for (let page = 1; page <= 30; page += 1) {
    const res = await fetchFn(`/products?status=any&per_page=100&page=${page}`);
    if (!res.ok) throw new Error(`products ${res.status}`);
    const rows = Array.isArray(res.json) ? (res.json as Array<Record<string, unknown>>) : [];
    for (const p of rows) {
      const id = Number(p.id);
      const detail = await fetchFn(`/products/${id}`);
      if (!detail.ok) continue;
      const row = asRecord(detail.json) ?? {};
      const meta = Array.isArray(row.meta_data) ? row.meta_data : [];
      let modelUrl: string | null = null;
      let enabled: string | null = null;
      for (const m of meta) {
        const r = asRecord(m);
        if (!r) continue;
        if (r.key === "_w3d_model_url" && typeof r.value === "string" && r.value.trim()) {
          modelUrl = r.value.trim();
        }
        if (r.key === "_w3d_enabled") enabled = String(r.value ?? "");
      }
      if (!modelUrl) continue;

      const glbSibling = modelUrl.replace(/\.(obj|gltf|glb)(\?.*)?$/i, ".glb$2");
      const gltfSibling = modelUrl.replace(/\.(obj|gltf|glb)(\?.*)?$/i, ".gltf$2");
      const glbSiblingUrl = /\.glb(\?|$)/i.test(modelUrl) ? modelUrl : glbSibling;
      const [glbExists, gltfExists] = await Promise.all([
        /\.glb(\?|$)/i.test(modelUrl) ? Promise.resolve(true) : headOk(glbSiblingUrl),
        /\.gltf(\?|$)/i.test(modelUrl) ? Promise.resolve(true) : headOk(gltfSibling),
      ]);

      models.push({
        id,
        name: String(row.name ?? ""),
        sku: String(row.sku ?? ""),
        modelUrl,
        enabled,
        glbSiblingUrl: glbSiblingUrl !== modelUrl ? glbSiblingUrl : null,
        glbSiblingExists: glbExists,
        gltfSiblingExists: gltfExists,
      });
    }
    if (rows.length < 100) break;
  }

  console.log(JSON.stringify({ w3dModelCount: models.length, models }, null, 2));

  // Name search for Dover across list
  const names = models.map((m) => m.name);
  console.log(
    "doverish:",
    models.filter((m) => /dover/i.test(m.name + m.sku)),
  );
  console.log(
    "swivel:",
    models.filter((m) => /swivel/i.test(m.name + m.sku)).map((m) => ({
      name: m.name,
      sku: m.sku,
      modelUrl: m.modelUrl,
      glbSiblingExists: m.glbSiblingExists,
    })),
  );
  console.log(
    "anyGlbDirect:",
    models.filter((m) => /\.glb(\?|$)/i.test(m.modelUrl)),
  );
  console.log(
    "anyGlbSibling:",
    models.filter((m) => m.glbSiblingExists && !/\.glb(\?|$)/i.test(m.modelUrl)),
  );
  void names;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
