/**
 * Phase 2 home-screen icons for `/m`, served at the fixed paths `/m/icon/192` and `/m/icon/512`
 * that the web manifest lists. (The `icon.tsx` metadata convention adds a per-build hash to the
 * URL, which a static manifest cannot point at.) Generated with `ImageResponse`, so no binary is
 * committed. The proxy lets `/m/icon/*` through without a session so iOS / Android can fetch them
 * while installing.
 */
import { ImageResponse } from "next/og";
import { ANVIL_ICON_MARK } from "@/lib/brand/anvil-config";

const MOBILE_ICON_SIZES = [192, 512] as const;

export const dynamicParams = false;

export function generateStaticParams() {
  return MOBILE_ICON_SIZES.map((size) => ({ size: String(size) }));
}

export async function GET(_request: Request, context: { params: Promise<{ size: string }> }) {
  const { size: raw } = await context.params;
  const size = MOBILE_ICON_SIZES.find((s) => String(s) === raw);
  if (!size) return new Response(null, { status: 404 });
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0c0e12",
          color: "#e5a93c",
          fontSize: Math.round(size * 0.46),
          fontWeight: 800,
          letterSpacing: 0,
        }}
      >
        {ANVIL_ICON_MARK}
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400, immutable" } },
  );
}
