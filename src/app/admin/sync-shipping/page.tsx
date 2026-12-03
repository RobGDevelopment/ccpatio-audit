import Link from "next/link";
import ShippingTaxjarConsole from "@/components/shipping/ShippingTaxjarConsole";
import { LogoutButton } from "@/app/admin/LogoutButton";
import { requireLaunchpadModule } from "@/server/launchpad/require-module";

export const dynamic = "force-dynamic";

export default async function SyncShippingBridgePage() {
  const operator = await requireLaunchpadModule("woohub");

  return (
    <main
      className="pim-carbon-shell min-h-screen text-zinc-50"
      data-testid="sync-shipping-bridge"
    >
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
        <header className="pim-glass mb-6 rounded-xl px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
                CC Patio · Active module
              </p>
              <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">
                WOOHUB
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-zinc-400">
                WooCommerce sync, shipping bridge, store provisioning, TaxJar
                tooling, and{" "}
                <code className="text-zinc-300">ccpatio-hub-shipping</code> plugin
                download for authorized ops and assigned external developers.
              </p>
              <p className="mt-2 text-xs text-zinc-500">
                Signed in as{" "}
                <span className="text-zinc-300">{operator.email}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/"
                className="rounded-md border border-zinc-700/70 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-500 hover:text-zinc-100"
              >
                ← Launchpad
              </Link>
              <Link
                href="/api/health"
                className="rounded-md border border-emerald-700/50 bg-emerald-950/40 px-3 py-1.5 text-xs text-emerald-300 hover:border-emerald-500"
                data-testid="sync-shipping-health-link"
              >
                System health
              </Link>
              <LogoutButton />
            </div>
          </div>
        </header>

        <ShippingTaxjarConsole
          testIdPrefix="hub-shipping-taxjar"
          allowHarvest3d={false}
          pluginHref="/api/admin/shipping-plugin"
          skus={[{ sku: "FIN-BRV-84-LS", label: "Certified seating canary" }]}
        />
      </div>
    </main>
  );
}
