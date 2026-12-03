import type { ActiveLaunchpadModuleId } from "@/lib/launchpad-rbac";

export type ModuleStatus = "Live" | "Sandbox" | "Walk Phase" | "POC";

export type LaunchpadModule = {
  id: ActiveLaunchpadModuleId;
  title: string;
  description: string;
  href: string;
  status: ModuleStatus;
  requiresAuth: boolean;
};

/**
 * Active CC Patio production modules only (WOOHUB + GHLHUB).
 * Deferred catalog/logistics cards and retired legacy cards are intentionally
 * absent from this list so `/` stays a two-card launchpad.
 */
export const LAUNCHPAD_MODULES: LaunchpadModule[] = [
  {
    id: "woohub",
    title: "WOOHUB",
    description:
      "WooCommerce sync, shipping bridge, store provisioning, and TaxJar / ccpatio-hub-shipping plugin tooling.",
    href: "/admin/sync-shipping",
    status: "Live",
    requiresAuth: true,
  },
  {
    id: "ghlhub",
    title: "GHLHUB",
    description:
      "GHL Portal Hub — master catalog, showroom, order desk, factory BOM, and ops inventory embeds.",
    href: "/embed/admin/master-catalog",
    status: "Live",
    requiresAuth: true,
  },
];

export const STATUS_STYLES: Record<ModuleStatus, string> = {
  Live: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  Sandbox: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  "Walk Phase": "border-sky-500/40 bg-sky-500/10 text-sky-200",
  POC: "border-violet-500/40 bg-violet-500/10 text-violet-200",
};

export function modulesForIds(
  ids: readonly ActiveLaunchpadModuleId[],
): LaunchpadModule[] {
  const allow = new Set(ids);
  return LAUNCHPAD_MODULES.filter((m) => allow.has(m.id));
}
