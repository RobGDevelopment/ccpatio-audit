/**
 * PR #20 read-only 50-parent preflight recount.
 * ZERO Woo writes. Confirms #27719 / #30749 / #28316 label blocks are cleared.
 */
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import dotenv from "dotenv";
import {
  disambiguateSiblingVariationLabels,
  formatNetLwhLabel,
} from "../../src/server/ecommerce/woo-variation-label-pure.ts";
import { evaluateParentWooPublishGate } from "../../src/server/ecommerce/woo-parent-publish-gate-pure.ts";

dotenv.config({ path: ".env.local" });

const OUT =
  process.env.PR20_PREFLIGHT_OUT ||
  "C:/Users/rober/Downloads/ccpatio-50-phase1-preflight-pr20.md";

const sql = postgres(process.env.POSTGRES_URL, {
  max: 1,
  prepare: false,
  connect_timeout: 20,
});

function parseDim(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(String(raw).replaceAll('"', "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

try {
  const rows = await sql`
    SELECT
      el.global_sku,
      el.product_name,
      el.storefront_display_title,
      el.launch_phase,
      el.is_active,
      el.archived_at,
      el.mia_approval_status,
      el.aluminum_msrp,
      el.orientation_mode,
      el.product_url,
      sm.attributes,
      fgc.length,
      fgc.depth,
      fgc.height,
      fgc.image_url,
      fgc.overall_width_in,
      fgc.overall_depth_in,
      fgc.overall_height_in
    FROM ecommerce_listings el
    LEFT JOIN finished_goods_catalog fgc ON fgc.global_sku = el.global_sku
    LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
    WHERE el.archived_at IS NULL
      AND el.launch_phase = 'phase_1'
      AND COALESCE(el.is_active, true) = true
    ORDER BY el.product_name, el.global_sku
  `;

  // Group by approximate family key (strip size tokens).
  const families = new Map();
  for (const r of rows) {
    const title =
      r.storefront_display_title ||
      String(r.product_name ?? "")
        .replace(/\[[^\]]*\]/g, "")
        .replace(/\b\d+(?:\.\d+)?\s*(?:"|''|in\.?)?\s*[xX×]\s*\d+.*/g, "")
        .trim();
    const key = title.toLowerCase().replace(/\s+/g, " ") || r.global_sku;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(r);
  }

  const focus = {
    "27719": [],
    "30749": [],
    "28316": [],
  };

  let technicalBlocks = 0;
  let miaPending = 0;
  let passFamilies = 0;
  const lines = [];
  lines.push("# CC Patio 50-Parent Preflight — PR #20 (read-only)");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Active phase_1 rows: ${rows.length}`);
  lines.push(`Family buckets: ${families.size}`);
  lines.push("");

  for (const [family, members] of [...families.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const labelInputs = members.map((m) => ({
      globalSku: m.global_sku,
      productName: m.product_name,
      orientationMode: m.orientation_mode,
      lengthIn: parseDim(m.length) ?? parseDim(m.overall_width_in),
      widthIn: parseDim(m.depth) ?? parseDim(m.overall_depth_in),
      depthIn: parseDim(m.depth) ?? parseDim(m.overall_depth_in),
      heightIn: parseDim(m.height) ?? parseDim(m.overall_height_in),
    }));
    const labels = disambiguateSiblingVariationLabels(labelInputs);

    const gateRows = members.map((m) => {
      const attrs = m.attributes ?? {};
      const label = labels.get(m.global_sku) ?? null;
      return {
        globalSku: m.global_sku,
        archivedAt: m.archived_at,
        launchPhase: m.launch_phase,
        isActive: m.is_active !== false,
        miaApprovalStatus: m.mia_approval_status ?? "pending",
        miaPhase1ApprovedAttr:
          attrs.mia_phase1_approved === true ||
          attrs.mia_phase1_approved === "true",
        netLengthIn: parseDim(m.length) ?? parseDim(m.overall_width_in),
        netWidthIn: parseDim(m.depth) ?? parseDim(m.overall_depth_in),
        netDepthIn: parseDim(m.depth) ?? parseDim(m.overall_depth_in),
        netHeightIn: parseDim(m.height) ?? parseDim(m.overall_height_in),
        retailPrice: m.aluminum_msrp != null ? Number(m.aluminum_msrp) : null,
        heroImageUrl: m.image_url,
        variationLabel: label,
      };
    });

    const gate = evaluateParentWooPublishGate(gateRows);
    const dupeLabels = gate.checklist.find((c) => c.id === "unique_labels");
    const onlyMia =
      gate.blockReasons.length > 0 &&
      gate.blockReasons.every((r) => /Requires Mia Approval/i.test(r));

    if (gate.canPublish) passFamilies += 1;
    else if (onlyMia) miaPending += 1;
    else technicalBlocks += 1;

    for (const m of members) {
      const sku = m.global_sku.toUpperCase();
      if (sku.includes("BRV-DYB-84X72") || sku.includes("BRV-DYB-84X78")) {
        focus["27719"].push({
          sku,
          label: labels.get(m.global_sku),
          dims: formatNetLwhLabel(labelInputs.find((x) => x.globalSku === m.global_sku) ?? {}),
        });
      }
      if (sku.includes("BRV-DYB-84X84")) {
        focus["30749"].push({
          sku,
          launch_phase: m.launch_phase,
          is_active: m.is_active,
          label: labels.get(m.global_sku),
        });
      }
      if (sku.includes("LAYLO")) {
        focus["28316"].push({
          sku,
          label: labels.get(m.global_sku),
        });
      }
    }

    lines.push(`## ${family}`);
    lines.push(
      `- canPublish: ${gate.canPublish} · blocks: ${gate.blockReasons.join(" | ") || "none"}`,
    );
    lines.push(
      `- unique_labels: ${dupeLabels?.ok ? "PASS" : "FAIL"} (${dupeLabels?.detail ?? ""})`,
    );
    for (const m of members) {
      lines.push(
        `  - \`${m.global_sku}\` → ${labels.get(m.global_sku) ?? "(no label)"} · mia=${m.mia_approval_status}`,
      );
    }
    lines.push("");
  }

  // Explicit inactive twin check
  const rnd = await sql`
    SELECT global_sku, launch_phase, is_active
    FROM ecommerce_listings
    WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
  `;

  const quoted = await sql`
    SELECT count(*)::int AS c
    FROM finished_goods_catalog
    WHERE length LIKE ${'%"%'} OR depth LIKE ${'%"%'} OR height LIKE ${'%"%'}
  `;

  lines.push("## Focus SKUs");
  lines.push("");
  lines.push("### #27719 Bravada Daybed");
  lines.push("```json");
  lines.push(JSON.stringify(focus["27719"], null, 2));
  lines.push("```");
  lines.push("");
  lines.push("### #30749 Round Daybed twin");
  lines.push("```json");
  lines.push(JSON.stringify({ listing: rnd, related: focus["30749"] }, null, 2));
  lines.push("```");
  lines.push("");
  lines.push("### #28316 Laylo Lounger");
  lines.push("```json");
  lines.push(JSON.stringify(focus["28316"], null, 2));
  lines.push("```");
  lines.push("");
  lines.push("## Summary");
  lines.push(`- FGC quoted dim rows remaining: ${quoted[0]?.c ?? "?"}`);
  lines.push(`- Families canPublish (ready): ${passFamilies}`);
  lines.push(`- Families Mia-pending only: ${miaPending}`);
  lines.push(`- Families with technical blocks: ${technicalBlocks}`);
  lines.push(
    `- Verdict: ${
      technicalBlocks === 0
        ? "0 technical blocks remaining — only Mia Approve clicks"
        : `${technicalBlocks} technical block(s) remain`
    }`,
  );

  // Hard asserts for the three focus products
  const layloLabels = focus["28316"].map((x) => x.label);
  const layloDup =
    layloLabels.length >= 2 && new Set(layloLabels).size < layloLabels.length;
  const daybed84x72 = focus["27719"].find((x) => x.sku === "FIN-BRV-DYB-84X72");
  const rndOk =
    rnd[0]?.launch_phase === "later" && rnd[0]?.is_active === false;

  lines.push("");
  lines.push("## Focus Assertions");
  lines.push(
    `- #27719 FIN-BRV-DYB-84X72 dims/label: ${daybed84x72?.dims ?? "MISSING"} (expect 84" × 72" × 27")`,
  );
  lines.push(`- #30749 inactive twin later: ${rndOk ? "PASS" : "FAIL"}`);
  lines.push(
    `- #28316 Laylo duplicate labels: ${layloDup ? "FAIL" : "PASS"} (${layloLabels.join(" | ")})`,
  );

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join("\n"), "utf8");
  console.log(
    JSON.stringify(
      {
        out: OUT,
        rows: rows.length,
        families: families.size,
        passFamilies,
        miaPending,
        technicalBlocks,
        quotedRemaining: quoted[0]?.c ?? null,
        focus,
        rnd,
        layloDup,
        daybed84x72,
        rndOk,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end({ timeout: 5 });
}
