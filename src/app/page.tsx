import Link from "next/link";
import { redirect } from "next/navigation";
import { LandingRegisterForm } from "./LandingRegisterForm";
import { ExecutiveLaunchpad } from "@/components/ExecutiveLaunchpad";
import { LaunchpadUnauthorized } from "@/components/LaunchpadUnauthorized";
import { modulesForIds } from "@/lib/launchpad-modules";
import {
  listActiveModulesForAccess,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";
import { getPimSession } from "@/lib/pim-audit";
import { shouldShowBackofficeLaunchpadLink } from "@/server/backoffice/access";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

function safeInternalNext(value: string | undefined): string {
  const nextPath = (value ?? "").trim();
  if (
    nextPath.startsWith("/") &&
    !nextPath.startsWith("//") &&
    !nextPath.includes("\\") &&
    !nextPath.includes("//") &&
    !nextPath.startsWith("/api")
  ) {
    return nextPath;
  }
  return "/";
}

async function resolveSessionRole(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data: roleData } = await supabase
      .from("user_roles")
      .select("role")
      .eq("id", user.id)
      .single();
    return roleData?.role ?? null;
  } catch {
    return null;
  }
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; denied?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const nextPath = safeInternalNext(rawNext);
  const deniedRaw = Array.isArray(params.denied) ? params.denied[0] : params.denied;
  const deniedModule = (deniedRaw ?? "").trim() || null;
  const session = await getPimSession();

  if (session) {
    const role = await resolveSessionRole();
    const access = resolveLaunchpadAccess({ email: session.email, role });

    if (!access.approved) {
      return (
        <LaunchpadUnauthorized
          operatorEmail={session.email}
          operatorName={session.name}
          reason="unapproved"
        />
      );
    }

    if (deniedModule) {
      return (
        <LaunchpadUnauthorized
          operatorEmail={session.email}
          operatorName={session.name}
          reason="module_denied"
          deniedModuleTitle={deniedModule}
        />
      );
    }

    // Scoped Storefront Partners (e.g. johns@primeview.com or HUB_STOREFRONT_PARTNER_EMAILS)
    // auto-redirect straight to the Storefront Master Catalog & 3D/Asset Studio.
    if (
      access.isStorefrontPartner &&
      !access.isSuperAdmin &&
      access.modules.length === 1 &&
      access.modules[0] === "ghlhub"
    ) {
      redirect("/embed/admin/master-catalog");
    }

    const modules = modulesForIds(listActiveModulesForAccess(access));
    const showBackofficeLink = shouldShowBackofficeLaunchpadLink(session.email);
    return (
      <ExecutiveLaunchpad
        operatorEmail={session.email}
        operatorName={session.name}
        modules={modules}
        showBackofficeLink={showBackofficeLink}
      />
    );
  }

  return (
    <main className="pim-carbon-shell min-h-screen text-zinc-50">
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col px-4 py-10 sm:px-6 lg:flex-row lg:items-center lg:gap-16 lg:py-16">
        <section className="flex-1 space-y-6">
          <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
            CC Patio · Enterprise PIM Terminal
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-zinc-50 sm:text-5xl">
            Executive Launchpad
          </h1>
          <p className="max-w-xl text-base leading-relaxed text-zinc-400">
            Secure entry for WOOHUB and GHLHUB operators and approved storefront
            partners. Access is allowlist-only — sign in or create an account
            with your assigned CC Patio or partner email.
          </p>
          <ul
            className="grid grid-cols-1 gap-3 text-sm text-zinc-300 md:grid-cols-2"
            data-testid="landing-hub-grid"
          >
            <li className="rounded-lg border border-zinc-800/80 bg-zinc-950/40 px-4 py-3">
              <span className="font-medium text-emerald-300">WOOHUB</span>
              <p className="mt-1 text-zinc-400">
                WooCommerce sync, shipping bridge, store provisioning, and
                TaxJar / plugin tooling.
              </p>
            </li>
            <li className="rounded-lg border border-zinc-800/80 bg-zinc-950/40 px-4 py-3">
              <span className="font-medium text-emerald-300">GHLHUB</span>
              <p className="mt-1 text-zinc-400">
                GHL Portal Hub — catalog, showroom, order desk, and ops embeds.
              </p>
            </li>
          </ul>
        </section>

        <section className="mt-10 w-full max-w-md shrink-0 lg:mt-0">
          <div className="pim-glass rounded-xl p-6 sm:p-8">
            <h2 className="text-lg font-semibold text-zinc-100">Team &amp; Partner Access</h2>
            <p className="mt-2 text-sm text-zinc-400">
              Sign in or create an account with your assigned CC Patio or
              approved partner email to unlock your workspace.
            </p>
            <div className="mt-6">
              <LandingRegisterForm nextPath={nextPath} />
            </div>
            <p className="mt-6 text-center text-xs text-zinc-600">
              <Link href="/api/health" className="hover:text-zinc-400">
                System health
              </Link>
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
