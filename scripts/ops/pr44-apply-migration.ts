import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { TENJAM_SPLASH_FINISHES, IRONWOOD_FINISH } from "../../src/server/ecommerce/finish-material-registry";

async function main() {
  const url = process.env.POSTGRES_URL ?? "";
  if (!url) throw new Error("POSTGRES_URL required");
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    ssl: url.includes("localhost") ? false : "require",
    onnotice: () => {},
  });
  try {
    const mig = fs.readFileSync(
      path.join(process.cwd(), "src/server/db/migrations/0087_unify_tenjam_ironwood_finish_assets.sql"),
      "utf8",
    );
    await sql.unsafe(mig);
    console.log("migration 0087 applied");

    await sql`
      update ecommerce_finish_assets set
        material_family = case
          when sku like 'PWD-OIL%' then 'powdercoat_metallic'
          when finish_category = 'powder' then 'powdercoat_matte'
          when finish_category = 'dekton' then 'dekton_stone'
          when sku in ('FAB-BEA-ULT','FAB-SNO-CAP','FAB-BLA-MOO','FAB-SAV-ULT') then 'ultraleather'
          else 'sunbrella_cloth'
        end,
        substrate_id = case
          when sku like 'PWD-OIL%' then 'sub_powdercoat_metallic'
          when finish_category = 'powder' then 'sub_powdercoat_matte'
          when finish_category = 'dekton' then 'sub_dekton_honed'
          when sku in ('FAB-BEA-ULT','FAB-SNO-CAP','FAB-BLA-MOO','FAB-SAV-ULT') then 'sub_ultraleather_pebble'
          when sku in ('FAB-RIT-NEC','FAB-RIT-ROS','FAB-CAB-CLA','FAB-PRE-FAW','FAB-KIN-SIL') then 'sub_sunbrella_jacquard'
          else 'sub_sunbrella_boucle'
        end,
        target_slots = case
          when finish_category = 'powder' then array['Frame']::text[]
          when finish_category = 'dekton' then array['Top']::text[]
          else array['Cushion','Pillows']::text[]
        end,
        render_mode = case when finish_category = 'powder' then 'solid_calibrated' else 'textured_ktx2' end,
        base_color_srgb_hex = coalesce(base_color_srgb_hex, hex_code),
        repeat_inches_x = coalesce(nullif(pattern_repeat_w_in::numeric, 0), repeat_inches_x, 8),
        repeat_inches_y = coalesce(nullif(pattern_repeat_h_in::numeric, 0), repeat_inches_y, 8)
      where finish_category in ('fabric','powder','dekton')
    `;
    console.log("backfill existing finishes ok");

    for (const t of TENJAM_SPLASH_FINISHES) {
      await sql`
        insert into ecommerce_finish_assets (
          sku, finish_category, display_name, hex_code, quality_status,
          material_family, substrate_id, target_slots, render_mode,
          base_color_srgb_hex, repeat_inches_x, repeat_inches_y, source_type
        ) values (
          ${t.sku}, ${t.finishCategory}, ${t.displayName}, ${t.baseColorSrgbHex}, 'photoshoot_verified',
          ${t.materialFamily}, ${t.substrateId}, ${t.targetSlots}, ${t.renderMode},
          ${t.baseColorSrgbHex}, ${t.repeatInchesX}, ${t.repeatInchesY}, 'synthetic_fallback'
        )
        on conflict (sku) do update set
          display_name = excluded.display_name,
          material_family = excluded.material_family,
          substrate_id = excluded.substrate_id,
          target_slots = excluded.target_slots,
          render_mode = excluded.render_mode,
          base_color_srgb_hex = excluded.base_color_srgb_hex,
          repeat_inches_x = excluded.repeat_inches_x,
          repeat_inches_y = excluded.repeat_inches_y,
          updated_at = now()
      `;
    }
    const iw = IRONWOOD_FINISH;
    await sql`
      insert into ecommerce_finish_assets (
        sku, finish_category, display_name, hex_code, quality_status,
        material_family, substrate_id, target_slots, render_mode,
        base_color_srgb_hex, repeat_inches_x, repeat_inches_y, source_type
      ) values (
        ${iw.sku}, ${iw.finishCategory}, ${iw.displayName}, ${iw.baseColorSrgbHex}, 'photoshoot_verified',
        ${iw.materialFamily}, ${iw.substrateId}, ${iw.targetSlots}, ${iw.renderMode},
        ${iw.baseColorSrgbHex}, ${iw.repeatInchesX}, ${iw.repeatInchesY}, 'synthetic_fallback'
      )
      on conflict (sku) do update set
        display_name = excluded.display_name,
        material_family = excluded.material_family,
        substrate_id = excluded.substrate_id,
        target_slots = excluded.target_slots,
        render_mode = excluded.render_mode,
        base_color_srgb_hex = excluded.base_color_srgb_hex,
        repeat_inches_x = excluded.repeat_inches_x,
        repeat_inches_y = excluded.repeat_inches_y,
        updated_at = now()
    `;

    const counts = await sql`
      select finish_category, count(*)::int as n
      from ecommerce_finish_assets
      group by 1
      order by 1
    `;
    console.log(JSON.stringify({ counts, wooWrites: 0 }, null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
