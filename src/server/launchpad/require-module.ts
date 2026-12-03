import { redirect } from "next/navigation";
import { getPimSession } from "@/lib/pim-audit";
import {
  canAccessLaunchpadModule,
  resolveLaunchpadAccess,
  type LaunchpadModuleId,
} from "@/lib/launchpad-rbac";
import { createClient } from "@/utils/supabase/server";
import { LAUNCHPAD_MODULES } from "@/lib/launchpad-modules";

export class LaunchpadModuleForbiddenError extends Error {
  readonly moduleId: LaunchpadModuleId;
  readonly status = 403 as const;

  constructor(moduleId: LaunchpadModuleId, message = "Module access not assigned.") {
    super(message);
    this.name = "LaunchpadModuleForbiddenError";
    this.moduleId = moduleId;
  }
}

async function resolveRoleForSessionEmail(
  email: string | null | undefined,
): Promise<string | null> {
  if (!email) return null;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.id) return null;
    if ((user.email ?? "").trim().toLowerCase() !== email.trim().toLowerCase()) {
      return null;
    }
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

function deniedLabel(moduleId: LaunchpadModuleId): string {
  const active = LAUNCHPAD_MODULES.find((m) => m.id === moduleId);
  if (active) return active.title;
  return moduleId;
}

/**
 * Server-side module gate for App Router pages.
 * Unapproved sessions redirect to `/` (Unauthorized screen).
 * Approved but unassigned modules redirect with `?denied=`.
 */
export async function requireLaunchpadModule(
  moduleId: LaunchpadModuleId,
): Promise<{ email: string; name: string; isSuperAdmin: boolean }> {
  const session = await getPimSession();
  if (!session?.email) {
    redirect("/?next=" + encodeURIComponent(moduleHref(moduleId)));
  }

  const role = await resolveRoleForSessionEmail(session.email);
  const access = resolveLaunchpadAccess({ email: session.email, role });

  if (!access.approved) {
    redirect("/");
  }

  if (!canAccessLaunchpadModule(access, moduleId)) {
    redirect("/?denied=" + encodeURIComponent(deniedLabel(moduleId)));
  }

  return {
    email: session.email,
    name: session.name,
    isSuperAdmin: access.isSuperAdmin,
  };
}

function moduleHref(moduleId: LaunchpadModuleId): string {
  switch (moduleId) {
    case "dictionary":
      return "/admin/dictionary";
    case "raw-materials":
      return "/admin/raw-materials";
    case "logistics":
      return "/admin/logistics";
    case "woohub":
      return "/admin/sync-shipping";
    case "ghlhub":
      return "/embed/admin/master-catalog";
    case "order-triage":
      return "/admin/order-triage";
    case "quarantine":
      return "/admin/quarantine";
    case "factory-bom":
      return "/admin/factory-bom";
    case "audit":
      return "/admin/audit";
    case "path-a":
      return "/admin/path-a";
    case "health":
      return "/api/health";
    default:
      return "/";
  }
}

/** JSON 403 helper for route handlers. */
export function launchpadForbiddenResponse(moduleId: LaunchpadModuleId): Response {
  return Response.json(
    {
      ok: false,
      error: "forbidden",
      message: "Module access not assigned.",
      moduleId,
    },
    { status: 403 },
  );
}
