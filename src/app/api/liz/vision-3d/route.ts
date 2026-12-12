/**
 * PR #47 — On-demand Gate C Liz Vision check.
 * Non-blocking when Gemini key absent. ZERO Woo writes.
 */
import { NextResponse } from "next/server";
import {
  gateCReadyBadge,
  runVision3dQaGate,
} from "@/server/liz/vision3dQaGate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      contactSheetUrl?: string;
      familyName?: string;
      expectedPieceType?: string;
      dimensionsIn?: [number, number, number];
      legacyObjThumbUrl?: string | null;
    };
    const badge = gateCReadyBadge();
    if (!body.contactSheetUrl) {
      return NextResponse.json({
        ok: false,
        error: "contactSheetUrl_required",
        ...badge,
        wooWrites: 0,
      }, { status: 400 });
    }
    const report = await runVision3dQaGate({
      contactSheetUrl: body.contactSheetUrl,
      familyName: body.familyName ?? "Unknown",
      expectedPieceType: body.expectedPieceType ?? "Furniture",
      dimensionsIn: body.dimensionsIn ?? [0, 0, 0],
      legacyObjThumbUrl: body.legacyObjThumbUrl,
    });
    return NextResponse.json({ ...report, ...badge, wooWrites: 0 });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        wooWrites: 0,
      },
      { status: 500 },
    );
  }
}

export async function GET() {
  return NextResponse.json({ ...gateCReadyBadge(), wooWrites: 0 });
}
