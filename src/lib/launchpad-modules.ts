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
 * Active CC Patio production modules only.
 * Inactive/dimmed legacy cards are intentionally absent from this list.
 */
export const LAUNCHPAD_MODULES: LaunchpadModule[] = [
  {
    id: "dictionary",
    title: "Global SKU Dictionary",
    description:
      "Catalog, pricing floors & WooCommerce sync — finished goods SSOT for Hub operators.",
    href: "/admin/dictionary",
    status: "Live",
    requiresAuth: true,
  },
  {
    id: "raw-materials",
    title: "Raw Materials Catalog",
    description:
      "Inventory & Katana materials — metal, fabric, powder, and component attributes.",
    href: "/admin/raw-materials",
    status: "Live",
    requiresAuth: true,
  },
  {
    id: "logistics",
    title: "Logistics & Freight",
    description:
      "Freight dimensions, NMFC class & live LTL quotes for packaged Katana variants.",
    href: "/admin/logistics",
    status: "Live",
    requiresAuth: true,
  },
  {
    id: "sync-shipping",
    title: "Sync & Shipping Bridge",
    description:
      "System health, WooCommerce sync diagnostics & ccpatio-hub-shipping plugin download.",
    href: "/admin/sync-shipping",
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
