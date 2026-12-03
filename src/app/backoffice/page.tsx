import Link from "next/link";
import { redirect } from "next/navigation";
import { BackofficeHud } from "@/app/backoffice/BackofficeHud";
import { MfaGate } from "@/app/backoffice/MfaGate";
import { backofficeForbiddenPayload } from "@/server/backoffice/access";
import { loadBackofficeProformaPackage } from "@/server/backoffice/hud-data";
import { probeBackofficeSession } from "@/server/backoffice/session";

export const dynamic = "force-dynamic";

export default async function BackofficePage() {
  const { decision } = await probeBackofficeSession({ requireAal2: false });

  if (!decision.allowed) {
    if (decision.reason === "unauthenticated") {
      redirect("/?next=/backoffice");
    }
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4">
        <h1 className="text-xl font-semibold text-zinc-100">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-zinc-400">
          {backofficeForbiddenPayload(decision.reason).message}
        </p>
        <Link href="/" className="mt-6 text-sm text-emerald-400 hover:underline">
          Return to launchpad
        </Link>
      </main>
    );
  }

  if (decision.needsMfa) {
    return (
      <MfaGate
        email={decision.email}
        hasTotpFactor={decision.hasTotpFactor}
      />
    );
  }

  const { pkg, source } = await loadBackofficeProformaPackage({
    allowSyntheticFallback: true,
  });

  return <BackofficeHud pkg={pkg} source={source} />;
}
