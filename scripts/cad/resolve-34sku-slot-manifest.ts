/**
 * PR #48 — Deterministic forensic Material_XX → canonical slot resolver.
 *
 * Combines four ground-truth signals (highest authority first):
 *  1. Live storefront / finished vault usemtl + node labels (GET-only)
 *  2. Harvested GLB / DAE hierarchy node names (Frame_*, Cushion_*, Top_*)
 *  3. MTL / texture filename hints (map_Kd / <image>)
 *  4. Archetype-constrained geometric heuristics (area/radial forensics)
 *
 * Writes committed Tier-1 manifest: src/lib/3d/skuSlotOverrides.json
 *
 * ZERO WooCommerce writes. ZERO live .obj overwrites. Always sql.end().
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/cad/resolve-34sku-slot-manifest.ts
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import postgres from "postgres";
import { loadSentinelWooCredentialsFromHub } from "../../src/server/sentinel/wooReadonly";
import {
  STAND_IN_WOO_PRODUCT_IDS,
} from "../../src/server/sentinel/standIns";
import {
  guessArchetypeFromSkuName,
  requiredSlotsForArchetype,
  type SkuSlotOverrideEntry,
  type SkuSlotOverridesFile,
} from "../../src/server/cad/skuSlotManifest";

const PHASE1_WOO_IDS: number[] = [
  27660, 9449, 30852, 27687, 27674, 27719, 30390, 9455, 28206, 30749, 27703,
  27650, 28276, 27630, 8598, 30439, 27748, 30438, 30777, 28147, 28325, 28316,
  27824, 27849, 27830, 27836, 30467, 27787, 27902, 27816, 27813, 30401, 28248,
  27862, 30453, 27796, 30812, 28335, 27948, 28191, 28326,
];

const PREFERRED_SKU_BY_WOO: Record<number, string> = {
  28335: "FIN-TJM-TAB",
  30852: "FIN-BRV-COF-TAB-28X42",
  27796: "FIN-OCN-SOF-72X38",
  9449: "FIN-BRV-CLB-CHA-34X34",
  9455: "FIN-BRV-LOV-SOF-60X34",
  27630: "FIN-BRV-SWV-CHA-34X34",
  27650: "FIN-BRV-SOF-72X34",
  27660: "FIN-BRV-ARM-SOF-72X34",
  27674: "FIN-BRV-COR-SOF-72X34-LS",
  27703: "FIN-BRV-SGL-CHS-30X79",
  27719: "FIN-BRV-DYB-72X72",
  27748: "FIN-BRK-TRA-DOU-CHS-48X72",
  27787: "FIN-OCN-CLB-CHA-34X38",
  27824: "FIN-MLN-CLB-CHA-32X36",
  27830: "FIN-MLN-OTT-22X60",
  27836: "FIN-MLN-SOF-72X36",
  27849: "FIN-MLN-SOF-60X62",
  27862: "FIN-OCN-SID-TAB-36X17",
  27902: "FIN-OCN-COF-TAB-28X42",
  27948: "FIN-OCN-TAB-13X30",
  28147: "FIN-WFT-BCH-42X18",
  28191: "FIN-TAY-DIN-CHA-24X23",
  28206: "FIN-BRV-OTT-34X34",
  28248: "FIN-OCN-OTT-30X22",
  28276: "FIN-BRV-SWG-66X42",
  28316: "FIN-TJM-MIS-LAYLO-NR",
  28325: "FIN-TJM-CHA-FREELO",
  28326: "FIN-TJM-MIS-SHAYZ5",
  30401: "FIN-OCN-MIN-LOV-48X38",
  30439: "FIN-BRK-SGL-CHS-38X79",
  30453: "FIN-OCN-SGL-CHS-36X79",
  30749: "FIN-BRV-DYB-84X84",
  30777: "FIN-WFT-DIN-BCH-72X22",
  30812: "FIN-OCN-SWV-CHA-34X38",
};

const CAD_PUBLIC =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models";

const CANONICAL = new Set([
  "Frame",
  "Cushion",
  "Pillows",
  "Top",
  "Body",
  "Ironwood",
  "Arms",
  "Fixed_Accent_Dark",
]);

function canonicalFromLabel(raw: string): string | null {
  const s = (raw || "").trim();
  if (!s) return null;
  if (CANONICAL.has(s)) return s;
  const low = s.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (/pillow/.test(low)) return "Pillows";
  if (/cushion|fabric|sunbrella|canvas/.test(low)) return "Cushion";
  if (/(^|_)top(_|$)|dekton|marble|stone|carrera|porcelain|slate/.test(low))
    return "Top";
  if (/ironwood|(^|_)wood(_|$)/.test(low) && !/powder/.test(low))
    return "Ironwood";
  if (/(^|_)arms?(_|$)/.test(low)) return "Arms";
  if (/body|resin|tenjam|roto/.test(low)) return "Body";
  if (
    /frame|metal|alum|powder|leg|base|rail|clip|tube|slat|color_m|color_0/.test(
      low,
    )
  ) {
    return "Frame";
  }
  if (/glide|foot|hardware|bolt|screw|fixed_accent|cavity|pocket/.test(low)) {
    return "Fixed_Accent_Dark";
  }
  return null;
}

function materialNameVariants(index: number, gltfName: string | null): string[] {
  const out = new Set<string>();
  if (gltfName && gltfName.trim()) {
    out.add(gltfName.trim());
    out.add(gltfName.trim().split(".")[0]!);
  }
  out.add(`Material_${index}`);
  out.add(`Material.${String(index).padStart(3, "0")}`);
  if (index === 0) {
    out.add("Material");
    out.add("Material_0");
  }
  return [...out];
}

type GlbParse = {
  materials: Array<{ name: string | null }>;
  /** materialIndex → list of node names that reference it */
  matToNodes: Map<number, string[]>;
  nodeNames: string[];
};

function parseGlbHierarchy(buf: Buffer): GlbParse {
  if (buf.toString("utf8", 0, 4) !== "glTF") throw new Error("not_glb");
  let offset = 12;
  let json: any = null;
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    offset += 8;
    const chunk = buf.subarray(offset, offset + chunkLen);
    offset += chunkLen;
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(chunk.toString("utf8"));
      break;
    }
  }
  if (!json) throw new Error("glb_missing_json");
  const materials = (json.materials || []).map((m: any) => ({
    name: typeof m?.name === "string" ? m.name : null,
  }));
  const meshes = json.meshes || [];
  const nodes = json.nodes || [];
  const matToNodes = new Map<number, string[]>();
  const nodeNames: string[] = [];
  for (const node of nodes) {
    const name = typeof node?.name === "string" ? node.name : "";
    if (name) nodeNames.push(name);
    if (typeof node?.mesh !== "number") continue;
    const mesh = meshes[node.mesh];
    if (!mesh) continue;
    for (const prim of mesh.primitives || []) {
      const mi =
        typeof prim.material === "number" ? prim.material : materials.length ? 0 : -1;
      if (mi < 0) continue;
      const list = matToNodes.get(mi) ?? [];
      list.push(name || `mesh_${node.mesh}`);
      matToNodes.set(mi, list);
    }
  }
  return { materials, matToNodes, nodeNames };
}

function bindingsFromGlb(parsed: GlbParse): {
  bindings: Record<string, string>;
  signals: string[];
} {
  const bindings: Record<string, string> = {};
  const signals = new Set<string>();
  for (const [mi, nodes] of parsed.matToNodes.entries()) {
    const votes = new Map<string, number>();
    for (const n of nodes) {
      const c = canonicalFromLabel(n);
      if (!c) continue;
      votes.set(c, (votes.get(c) ?? 0) + 1);
    }
    let winner: string | null = null;
    let best = 0;
    for (const [c, n] of votes.entries()) {
      if (n > best) {
        best = n;
        winner = c;
      }
    }
    if (!winner) continue;
    signals.add("glb_node_names");
    const gltfName = parsed.materials[mi]?.name ?? null;
    for (const variant of materialNameVariants(mi, gltfName)) {
      bindings[variant] = winner;
    }
  }
  // Also bind already-canonical material names
  for (let i = 0; i < parsed.materials.length; i++) {
    const n = parsed.materials[i]?.name;
    const c = n ? canonicalFromLabel(n) : null;
    if (c && n) {
      bindings[n] = c;
      signals.add("glb_material_names");
    }
  }
  return { bindings, signals: [...signals] };
}

function parseObjUsemtl(text: string): string[] {
  const set = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^usemtl\s+(\S+)/i);
    if (m) set.add(m[1]!);
  }
  return [...set];
}

function parseObjGroups(text: string): string[] {
  const set = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(?:o|g)\s+(\S+)/i);
    if (m) set.add(m[1]!);
  }
  return [...set];
}

function parseDaeNodeNames(text: string): string[] {
  const set = new Set<string>();
  const re = /<node[^>]*\bname="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) set.add(m[1]!);
  return [...set];
}

function parseDaeMaterialIds(text: string): string[] {
  const set = new Set<string>();
  const re = /<(?:material|instance_material)[^>]*(?:id|symbol|target)="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) set.add(m[1]!.replace(/^#/, ""));
  return [...set];
}

async function fetchBuf(url: string): Promise<Buffer | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
}

async function headOk(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok;
  } catch {
    return false;
  }
}

function mergeBindings(
  ...maps: Array<Record<string, string>>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of maps) {
    for (const [k, v] of Object.entries(m)) {
      if (k && v && CANONICAL.has(v)) out[k] = v;
    }
  }
  return out;
}

function ensureRequiredCoverage(
  bindings: Record<string, string>,
  required: string[],
  archetype: string,
): Record<string, string> {
  const present = new Set(Object.values(bindings));
  const out = { ...bindings };
  // If archetype needs Frame+Cushion but only Material_XX mapped to one,
  // leave as-is — Finisher node promotion + Tier-3 catch gaps.
  // For resin with no bindings, map wildcard via mergeAllTo (handled by caller).
  if (archetype === "resin" && !present.has("Body")) {
    out["Material"] = "Body";
    out["Material_0"] = "Body";
  }
  for (const slot of required) {
    if (!present.has(slot) && Object.keys(out).length === 0) {
      // no-op: empty bindings rely on node-name promotion at Finisher time
      void slot;
    }
  }
  return out;
}

async function main() {
  const postgresUrl = process.env.POSTGRES_URL ?? "";
  if (!postgresUrl) throw new Error("POSTGRES_URL required");

  const woo = await loadSentinelWooCredentialsFromHub(postgresUrl);
  if (woo.host !== "www.ccpatio.com") {
    throw new Error(`REFUSED Woo host ${woo.host}`);
  }
  console.log(
    JSON.stringify({
      phase: "resolve-34sku-slot-manifest",
      wooHost: woo.host,
      wooWrites: 0,
      liveObjOverwrites: 0,
    }),
  );

  const sql = postgres(postgresUrl, {
    max: 1,
    ssl: "require",
    prepare: false,
    onnotice: () => {},
  });

  const skus: Record<string, SkuSlotOverrideEntry> = {};

  try {
    const rows = await sql<{
      woo_sku: string | null;
      product_name: string | null;
      model_3d_glb_url: string | null;
      woo_product_id: number | null;
      v2_gate_a_report_json: unknown;
    }[]>`
      SELECT
        e.woo_sku,
        e.product_name,
        e.model_3d_glb_url,
        s.woo_product_id,
        e.v2_gate_a_report_json
      FROM ecommerce_listings e
      LEFT JOIN sku_mappings s ON s.global_sku = e.global_sku
      WHERE e.archived_at IS NULL
        AND (
          e.launch_phase = 'phase_1'
          OR e.woo_sku = ANY(${Object.values(PREFERRED_SKU_BY_WOO)})
        )
    `;

    for (const wooId of PHASE1_WOO_IDS) {
      if (STAND_IN_WOO_PRODUCT_IDS.has(wooId)) continue;
      const preferred = PREFERRED_SKU_BY_WOO[wooId];
      const candidates = rows.filter((r) => {
        const id = Number(r.woo_product_id);
        if (Number.isFinite(id) && id === wooId) return true;
        if (preferred && String(r.woo_sku ?? "") === preferred) return true;
        return false;
      });
      candidates.sort((a, b) => {
        const sa = String(a.woo_sku ?? "") === preferred ? 1 : 0;
        const sb = String(b.woo_sku ?? "") === preferred ? 1 : 0;
        return sb - sa;
      });
      const row = candidates[0];
      const sku = preferred ?? String(row?.woo_sku ?? "").trim();
      if (!sku) continue;
      const name = String(row?.product_name ?? sku);
      const archetype = guessArchetypeFromSkuName(sku, name);
      const requiredSlots = requiredSlotsForArchetype(archetype);
      const signals: string[] = [];
      let bindings: Record<string, string> = {};
      let preferredSource: SkuSlotOverrideEntry["preferredSource"];

      // Signal 1a: finished vault OBJ (named Frame/Cushion/Top)
      const finishedObjUrl = `${CAD_PUBLIC}/finished/${sku}/${sku}.obj`;
      const finishedGlbUrl = `${CAD_PUBLIC}/finished/${sku}/${sku}.glb`;
      const hasFinishedObj = await headOk(finishedObjUrl);
      const hasFinishedGlb = await headOk(finishedGlbUrl);
      if (hasFinishedObj) {
        const objText = await fetchText(finishedObjUrl);
        if (objText) {
          const usemtl = parseObjUsemtl(objText);
          const groups = parseObjGroups(objText);
          for (const u of usemtl) {
            const c = canonicalFromLabel(u);
            if (c) bindings[u] = c;
          }
          for (const g of groups) {
            const c = canonicalFromLabel(g);
            if (c) signals.push("finished_obj_groups");
            void c;
          }
          if (usemtl.some((u) => CANONICAL.has(u) || canonicalFromLabel(u))) {
            signals.push("finished_obj_usemtl");
            preferredSource = "finished";
          }
        }
      }
      if (hasFinishedGlb) {
        const buf = await fetchBuf(finishedGlbUrl);
        if (buf) {
          try {
            const parsed = parseGlbHierarchy(buf);
            const fromFin = bindingsFromGlb(parsed);
            bindings = mergeBindings(bindings, fromFin.bindings);
            signals.push(...fromFin.signals.map((s) => `finished_${s}`));
            if (fromFin.signals.length && !preferredSource) {
              preferredSource = "finished";
            }
          } catch {
            /* ignore */
          }
        }
      }

      // Signal 1b: live storefront _w3d_model_url (GET-only)
      try {
        const res = await fetch(
          `${woo.baseUrl}/wp-json/wc/v3/products/${wooId}?_fields=id,meta_data`,
          { headers: { Authorization: woo.authHeader } },
        );
        if (res.ok) {
          const j = (await res.json()) as {
            meta_data?: Array<{ key: string; value: unknown }>;
          };
          const model = (j.meta_data ?? []).find(
            (m) => m.key === "_w3d_model_url" || m.key === "w3d_model_url",
          );
          const modelUrl =
            typeof model?.value === "string" ? model.value : null;
          if (modelUrl && /\.obj$/i.test(modelUrl)) {
            const objText = await fetchText(modelUrl);
            if (objText) {
              for (const u of parseObjUsemtl(objText)) {
                const c = canonicalFromLabel(u);
                if (c) bindings[u] = c;
              }
              signals.push("live_obj_usemtl");
              // If live already splits Frame+Cushion, prefer it when harvested merges
              const liveCanon = new Set(
                Object.values(bindings).filter((v) => CANONICAL.has(v)),
              );
              if (
                requiredSlots.every((s) => liveCanon.has(s)) &&
                liveCanon.size >= 2
              ) {
                preferredSource = "live_obj";
              }
            }
          }
          // WAPF target classes in meta
          const blob = JSON.stringify(j.meta_data ?? []);
          const wapf = new Set<string>();
          const re = /w3d-target-([a-z0-9_-]+)/gi;
          let m: RegExpExecArray | null;
          while ((m = re.exec(blob))) {
            const c = canonicalFromLabel(m[1]!);
            if (c) wapf.add(c);
          }
          if (wapf.size) {
            signals.push("live_wapf_targets");
            // Pillows are optional throw-pillow addons — never Gate-A-required.
            // Only refine within archetype family (no Cushion on tables, etc.).
            for (const s of wapf) {
              if (s === "Fixed_Accent_Dark" || s === "Pillows") continue;
              if (requiredSlots.includes(s)) continue;
              if (s === "Top" && archetype === "table") requiredSlots.push(s);
              if (
                (s === "Frame" || s === "Cushion" || s === "Body" || s === "Ironwood") &&
                requiredSlotsForArchetype(archetype).includes(s)
              ) {
                requiredSlots.push(s);
              }
            }
          }
        }
      } catch {
        /* GET-only best effort */
      }

      // Signal 2: harvested GLB node hierarchy (highest practical authority for Material_XX)
      const hubUrl = row?.model_3d_glb_url ?? null;
      const harvestedCandidates = [
        hubUrl,
        hubUrl?.replace(/\.glb$/i, ".dae"),
        `${CAD_PUBLIC}/harvested/${sku}/model.glb`,
        `${CAD_PUBLIC}/harvested/${sku}/model.dae`,
        `${CAD_PUBLIC}/harvested/${sku}/source.dae`,
      ].filter(Boolean) as string[];

      for (const url of harvestedCandidates) {
        if (/\.dae$/i.test(url)) {
          const dae = await fetchText(url);
          if (!dae) continue;
          signals.push("dae_hierarchy");
          const nodeNames = parseDaeNodeNames(dae);
          const matIds = parseDaeMaterialIds(dae);
          // Pair Material_XX ids with nearby node labels via text proximity
          for (const matId of matIds) {
            const matCanon = canonicalFromLabel(matId);
            if (matCanon) {
              bindings[matId] = matCanon;
              continue;
            }
            // Find node names in a window around material id occurrence
            const idx = dae.indexOf(matId);
            if (idx >= 0) {
              const window = dae.slice(Math.max(0, idx - 400), idx + 400);
              for (const n of nodeNames) {
                if (window.includes(n)) {
                  const c = canonicalFromLabel(n);
                  if (c) {
                    for (const v of materialNameVariants(
                      Number(matId.replace(/\D/g, "")) || 0,
                      matId,
                    )) {
                      bindings[v] = c;
                    }
                    bindings[matId] = c;
                  }
                }
              }
            }
          }
          for (const n of nodeNames) {
            const c = canonicalFromLabel(n);
            if (c) signals.push("dae_node_names");
            void c;
          }
          if (!preferredSource) preferredSource = "dae";
          continue;
        }

        if (!/\.glb$/i.test(url)) continue;
        const buf = await fetchBuf(url);
        if (!buf) continue;
        try {
          const parsed = parseGlbHierarchy(buf);
          const fromGlb = bindingsFromGlb(parsed);
          const urlIsHarvested = url.toLowerCase().includes("/harvested/");
          const urlIsFinished = url.toLowerCase().includes("/finished/");
          if (!urlIsHarvested) {
            // Hub model_3d_glb_url may point at finished/ — don't relabel as harvested.
            bindings = mergeBindings(bindings, fromGlb.bindings);
            signals.push(
              ...fromGlb.signals.map((s) =>
                urlIsFinished ? `finished_${s}` : s,
              ),
            );
            if (!preferredSource && urlIsFinished) preferredSource = "finished";
            continue;
          }
          // Harvested node names win over finished single-slot collapses for bindings
          bindings = mergeBindings(fromGlb.bindings, bindings);
          signals.push(...fromGlb.signals);
          const canon = new Set(Object.values(fromGlb.bindings));
          const requiredHit = requiredSlots.filter((s) => canon.has(s));
          const finishedCanon = new Set(
            Object.values(bindings).filter((v) =>
              ["Frame", "Cushion", "Top", "Body"].includes(v),
            ),
          );
          if (requiredHit.length >= Math.min(2, requiredSlots.length)) {
            if (
              preferredSource === "finished" &&
              finishedCanon.size >= requiredSlots.length &&
              !fromGlb.signals.includes("glb_node_names")
            ) {
              // Keep finished — already has full named usemtl coverage.
            } else {
              preferredSource = "harvested";
            }
          } else if (!preferredSource) {
            preferredSource = "harvested";
          }
          // Multi-slot source selection: if finished collapsed to one slot but
          // harvested node names preserve Frame+Cushion/Top, force harvested.
          if (
            preferredSource === "finished" &&
            requiredHit.length >= 2 &&
            finishedCanon.size < requiredSlots.length
          ) {
            preferredSource = "harvested";
            signals.push("preferredSource_harvested_split");
          }
          break;
        } catch {
          /* try next */
        }
      }

      // Signal 4: Gate A forensic Material_XX lines (area/radial) → archetype guess
      const gate = row?.v2_gate_a_report_json as
        | { errors?: string[]; error?: string; forensic?: string }
        | null;
      const forensicText = [
        ...(gate?.errors ?? []),
        gate?.error ?? "",
        gate?.forensic ?? "",
      ].join(" | ");
      const matRe =
        /Material_(\d+)\s+area=([0-9.]+)%\s+Y=([0-9.]+)\s+S=([0-9.]+)\s+radial=([0-9.]+)/g;
      const forensicSlots: Array<{
        name: string;
        area: number;
        radial: number;
      }> = [];
      let fm: RegExpExecArray | null;
      while ((fm = matRe.exec(forensicText))) {
        forensicSlots.push({
          name: `Material_${fm[1]}`,
          area: Number(fm[2]),
          radial: Number(fm[5]),
        });
      }
      if (forensicSlots.length && archetype !== "resin") {
        signals.push("gate_a_forensic_geometry");
        forensicSlots.sort((a, b) => a.radial - b.radial);
        if (
          (archetype === "table" || archetype === "bench") &&
          forensicSlots.length === 1
        ) {
          // Dominant planar slab on tables → Top; structural remainder via node names
          const only = forensicSlots[0]!;
          if (!bindings[only.name]) {
            bindings[only.name] =
              only.radial >= 0.9 && only.area >= 35 ? "Top" : "Frame";
          }
        } else if (forensicSlots.length >= 2) {
          // Lower radial → Frame (tubular); higher radial → Cushion/Top
          const frameLike = forensicSlots[0]!;
          const softLike = forensicSlots[forensicSlots.length - 1]!;
          if (!bindings[frameLike.name]) {
            bindings[frameLike.name] =
              archetype === "table" ? "Frame" : "Frame";
          }
          if (!bindings[softLike.name]) {
            bindings[softLike.name] =
              archetype === "table" ? "Top" : "Cushion";
          }
          for (const mid of forensicSlots.slice(1, -1)) {
            if (!bindings[mid.name]) {
              bindings[mid.name] =
                archetype === "table"
                  ? "Frame"
                  : mid.radial >= 0.7
                    ? "Cushion"
                    : "Frame";
            }
          }
        } else if (forensicSlots.length === 1) {
          const only = forensicSlots[0]!;
          if (!bindings[only.name]) {
            // Single unclassified ≥15%: seating → Cushion, table → Frame/Top
            bindings[only.name] =
              archetype === "table" || archetype === "bench"
                ? only.radial >= 0.92
                  ? "Top"
                  : "Frame"
                : archetype === "ottoman"
                  ? "Cushion"
                  : "Cushion";
          }
        }
      }

      bindings = ensureRequiredCoverage(bindings, requiredSlots, archetype);

      // Dedupe signals
      const uniqSignals = [...new Set(signals)];

      skus[sku] = {
        wooId,
        archetype,
        requiredSlots,
        bindings,
        preferredSource: preferredSource ?? "harvested",
        signals: uniqSignals,
        notes:
          Object.keys(bindings).length === 0
            ? "empty_bindings_rely_on_finisher_node_name_promotion"
            : undefined,
      };

      console.log(
        JSON.stringify({
          sku,
          wooId,
          archetype,
          requiredSlots,
          bindingCount: Object.keys(bindings).length,
          preferredSource: preferredSource ?? "harvested",
          signals: uniqSignals,
          sampleBindings: Object.fromEntries(
            Object.entries(bindings).slice(0, 8),
          ),
        }),
      );
    }
  } finally {
    await sql.end();
  }

  const out: SkuSlotOverridesFile = {
    version: 1,
    generatedAt: new Date().toISOString(),
    wooWrites: 0,
    liveObjOverwrites: 0,
    skus,
  };

  const outPath = join(
    process.cwd(),
    "src",
    "lib",
    "3d",
    "skuSlotOverrides.json",
  );
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(
    JSON.stringify({
      wrote: outPath,
      skuCount: Object.keys(skus).length,
      wooWrites: 0,
      liveObjOverwrites: 0,
    }),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
