/**
 * 10s read-only pre-cutover probe: confirm 53 staged ADD-PRO-COV Gray|Tan covers.
 * postgres begin('read only'). Zero writes.
 *
 *   CI=true npx dotenv -e .env.local --override -- tsx scripts/ops/probe-precursor-covers-53-readonly.ts
 */
import { loadEnvConfig } from "@next/env";
import postgres from "postgres";

loadEnvConfig(process.cwd());

async function main() {
  const url = process.env.POSTGRES_URL?.trim();
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 15, idle_timeout: 20 });
  const watchdog = setTimeout(() => {
    void sql.end({ timeout: 2 }).finally(() => process.exit(0));
  }, 60_000);
  watchdog.unref?.();

  try {
    const result = await sql.begin("read only", async (tx) => {
      // Exact Horizon 1.2 invariant (blueprint): ADD-PRO-COV + price > 0 + ["Gray","Tan"].
      const staged = await tx<{ staged_qbo_cover_listings: number }[]>`
        SELECT COUNT(*)::int AS staged_qbo_cover_listings
        FROM ecommerce_listings
        WHERE EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(assigned_addons, '[]'::jsonb)) AS addon
          WHERE (addon->>'sku' = 'ADD-PRO-COV' OR addon->>'addonSku' = 'ADD-PRO-COV')
            AND COALESCE((addon->>'price_usd')::numeric, (addon->>'priceOverride')::numeric, 0) > 0
            AND addon->'options' = '["Gray", "Tan"]'::jsonb
        )
      `;
      const disabledGrayTan = await tx<{ cnt: number }[]>`
        SELECT COUNT(*)::int AS cnt
        FROM ecommerce_listings
        WHERE EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(assigned_addons, '[]'::jsonb)) AS addon
          WHERE (addon->>'sku' = 'ADD-PRO-COV' OR addon->>'addonSku' = 'ADD-PRO-COV')
            AND (addon->>'enabled') IS DISTINCT FROM 'true'
            AND addon->'options' = '["Gray", "Tan"]'::jsonb
            AND COALESCE((addon->>'price_usd')::numeric, (addon->>'priceOverride')::numeric, 0) > 0
        )
      `;
      const loose = await tx<{ add_pro_cov_listings: number }[]>`
        SELECT COUNT(*)::int AS add_pro_cov_listings
        FROM ecommerce_listings
        WHERE EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(assigned_addons, '[]'::jsonb)) AS addon
          WHERE addon->>'sku' = 'ADD-PRO-COV'
            OR addon->>'addonSku' = 'ADD-PRO-COV'
        )
      `;
      return {
        staged: Number(staged[0]?.staged_qbo_cover_listings ?? 0),
        disabledGrayTan: Number(disabledGrayTan[0]?.cnt ?? 0),
        total: Number(loose[0]?.add_pro_cov_listings ?? 0),
      };
    });

    console.log(
      "COVERS_53_PROBE=" +
        JSON.stringify({
          staged_qbo_cover_listings: result.staged,
          disabled_gray_tan_priced: result.disabledGrayTan,
          add_pro_cov_listings: result.total,
          pass_invariant_53: result.staged === 53 || result.disabledGrayTan === 53,
        }),
    );
  } finally {
    clearTimeout(watchdog);
    await sql.end({ timeout: 5 });
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
