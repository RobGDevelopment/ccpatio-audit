import postgres from "postgres";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const sql = postgres(process.env.POSTGRES_URL, {
  max: 1,
  prepare: false,
  connect_timeout: 15,
});

try {
  await sql.begin(async (tx) => {
    await tx`
      ALTER TABLE ecommerce_listings
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true
    `;
    await tx`
      ALTER TABLE ecommerce_listings
      ADD COLUMN IF NOT EXISTS storefront_disclaimer_html TEXT
    `;
    await tx`
      ALTER TABLE ecommerce_listings
      ADD COLUMN IF NOT EXISTS storefront_install_pdf_url TEXT
    `;
    await tx`
      ALTER TABLE ecommerce_listings
      ADD COLUMN IF NOT EXISTS storefront_faqs_json JSONB NOT NULL DEFAULT '[]'::jsonb
    `;
    await tx`
      UPDATE ecommerce_listings
      SET is_active = false, launch_phase = 'later', updated_at = NOW()
      WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
    `;
  });
  console.log("0084 columns applied");
} finally {
  await sql.end({ timeout: 5 });
}
