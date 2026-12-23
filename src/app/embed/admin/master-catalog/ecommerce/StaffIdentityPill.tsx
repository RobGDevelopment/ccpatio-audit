"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, ShieldCheck, UserRound } from "lucide-react";
import {
  HUB_STAFF_ROLE_LABELS,
  HUB_STAFF_ROLES,
  STAFF_TOKEN_HEADER,
  type HubStaffRole,
} from "@/server/staff/roles";
import {
  classifyAuthResponse,
  clearStaffToken,
  readStaffToken,
  saveStaffToken,
} from "@/components/embed/EmbedSessionProvider";

type StaffSession = {
  staffId: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
  roleLabel: string;
  exp?: number;
};

type StaffMember = {
  staffId: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
  phone: string | null;
  isActive: boolean;
};

type Props = {
  embedKey?: string | null;
  prefillEmail?: string | null;
  onToast?: (message: string) => void;
};

export default function StaffIdentityPill({
  embedKey = null,
  prefillEmail = null,
  onToast,
}: Props) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [staff, setStaff] = useState<StaffSession | null>(null);
  const [email, setEmail] = useState((prefillEmail ?? "").trim().toLowerCase());
  const [code, setCode] = useState("");
  const [passkey, setPasskey] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [channelHint, setChannelHint] = useState<string | null>(null);
  const [mode, setMode] = useState<"otp" | "passkey">("otp");
  const [members, setMembers] = useState<StaffMember[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const keyHeaders = useMemo(() => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (embedKey?.trim()) headers["x-ccpatio-embed-key"] = embedKey.trim();
    return headers;
  }, [embedKey]);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    // Cookieless iPhone: the stored staff token is the identity; send it explicitly.
    const storedToken = readStaffToken();
    let status: number | null = null;
    try {
      const res = await fetch("/api/auth/staff/session", {
        credentials: "include",
        cache: "no-store",
        headers: storedToken ? { [STAFF_TOKEN_HEADER]: storedToken } : undefined,
      });
      status = res.status;
      if (!res.ok) throw new Error(`staff session ${res.status}`);
      const data = (await res.json()) as {
        authenticated?: boolean;
        staff?: StaffSession | null;
      };
      if (data.authenticated && data.staff) {
        setStaff(data.staff);
      } else {
        // Explicit server verdict that the stored token is no longer valid.
        if (storedToken) clearStaffToken();
        setStaff(null);
      }
    } catch {
      // Airplane Wi-Fi drop / 5xx: keep the stored token and the current pill
      // state. Only an explicit 401/403 proves the token is dead.
      if (classifyAuthResponse(status) === "clear") {
        clearStaffToken();
        setStaff(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (prefillEmail?.trim()) {
      setEmail(prefillEmail.trim().toLowerCase());
    }
  }, [prefillEmail]);

  const loadMembers = useCallback(async () => {
    if (!staff) return;
    try {
      const res = await fetch("/api/auth/staff/members", {
        credentials: "include",
        headers: keyHeaders,
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        members?: StaffMember[];
        canManage?: boolean;
      };
      if (data.ok) {
        setMembers(data.members ?? []);
        setCanManage(Boolean(data.canManage));
      }
    } catch {
      /* soft */
    }
  }, [staff, keyHeaders]);

  useEffect(() => {
    if (open && staff) void loadMembers();
  }, [open, staff, loadMembers]);

  async function requestOtp() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/staff/request-otp", {
        method: "POST",
        credentials: "include",
        headers: keyHeaders,
        body: JSON.stringify({ email, key: embedKey, preferredChannel: "Email" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        challengeId?: string;
        channel?: string;
        maskedDestination?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not send OTP.");
        return;
      }
      setChallengeId(data.challengeId ?? null);
      setChannelHint(
        data.channel && data.maskedDestination
          ? `${data.channel} → ${data.maskedDestination}`
          : null,
      );
      onToast?.(`Verification code sent via ${data.channel ?? "Email"}`);
    } catch {
      setError("Network error requesting OTP.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/staff/verify-otp", {
        method: "POST",
        credentials: "include",
        headers: keyHeaders,
        body: JSON.stringify({
          email,
          code,
          challengeId,
          key: embedKey,
          mode: "otp",
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        staff?: StaffSession;
        staffToken?: string;
        staffTokenExpiresAt?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.staff) {
        setError(data.error || "Verification failed.");
        return;
      }
      if (data.staffToken && typeof data.staffTokenExpiresAt === "number") {
        saveStaffToken(data.staffToken, data.staffTokenExpiresAt);
      }
      setStaff(data.staff);
      setCode("");
      setChallengeId(null);
      onToast?.(`Signed in as ${data.staff.displayName}`);
    } catch {
      setError("Network error verifying OTP.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyPasskey() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/staff/verify-otp", {
        method: "POST",
        credentials: "include",
        headers: keyHeaders,
        body: JSON.stringify({
          email,
          passkey,
          key: embedKey,
          mode: "admin_passkey",
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        staff?: StaffSession;
        staffToken?: string;
        staffTokenExpiresAt?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.staff) {
        setError(data.error || "Passkey verification failed.");
        return;
      }
      if (data.staffToken && typeof data.staffTokenExpiresAt === "number") {
        saveStaffToken(data.staffToken, data.staffTokenExpiresAt);
      }
      setStaff(data.staff);
      setPasskey("");
      onToast?.(`Signed in as ${data.staff.displayName} (Admin Passkey)`);
    } catch {
      setError("Network error verifying passkey.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    // Drop the client-held token first so sign-out works even offline.
    clearStaffToken();
    setStaff(null);
    setMembers([]);
    try {
      await fetch("/api/auth/staff/logout", {
        method: "POST",
        credentials: "include",
      });
      onToast?.("Staff session cleared");
    } catch {
      onToast?.("Signed out on this device (server cookie clears when back online)");
    } finally {
      setBusy(false);
    }
  }

  async function syncGhl() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/staff/sync-ghl-users", {
        method: "POST",
        credentials: "include",
        headers: keyHeaders,
      });
      const data = (await res.json()) as {
        ok?: boolean;
        imported?: number;
        updated?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "GHL sync failed.");
        return;
      }
      onToast?.(
        `GHL roster synced · +${data.imported ?? 0} new · ${data.updated ?? 0} updated`,
      );
      await loadMembers();
    } catch {
      setError("Network error syncing GHL users.");
    } finally {
      setBusy(false);
    }
  }

  async function assignRole(staffId: string, role: HubStaffRole) {
    setBusy(true);
    try {
      const res = await fetch("/api/auth/staff/members", {
        method: "PATCH",
        credentials: "include",
        headers: keyHeaders,
        body: JSON.stringify({ staffId, role, key: embedKey }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || "Role update failed.");
        return;
      }
      await loadMembers();
      onToast?.(`Role updated to ${HUB_STAFF_ROLE_LABELS[role]}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative" data-testid="staff-identity-pill">
      <button
        type="button"
        data-testid="staff-identity-pill-toggle"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 max-md:min-h-11 max-md:text-xs"
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : staff ? (
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
        ) : (
          <UserRound className="h-3.5 w-3.5" />
        )}
        {staff
          ? `${staff.displayName} · ${staff.roleLabel}`
          : "Staff Sign-In"}
      </button>

      {open ? (
        <div
          className="absolute right-0 top-full z-50 mt-1 w-[360px] rounded-xl border border-slate-200 bg-white p-3 shadow-xl max-md:fixed max-md:inset-x-3 max-md:top-16 max-md:mt-0 max-md:w-auto max-md:max-h-[calc(100dvh-5rem)] max-md:overflow-y-auto max-md:[&_button]:min-h-11 max-md:[&_select]:min-h-11"
          data-testid="staff-identity-modal"
        >
          {/* Phones: the fixed sheet covers its own pill and iOS has no Escape key. */}
          <button
            type="button"
            data-testid="staff-identity-modal-close"
            aria-label="Close Staff Sign-In"
            onClick={() => setOpen(false)}
            className="mb-2 hidden w-full items-center justify-center rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 max-md:inline-flex"
          >
            Close ✕
          </button>
          {staff ? (
            <div className="space-y-3">
              <div>
                <p className="text-xs font-semibold text-slate-900">
                  {staff.displayName}
                </p>
                <p className="text-[11px] text-slate-600">{staff.email}</p>
                <p className="mt-1 inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                  {staff.roleLabel}
                </p>
              </div>

              {canManage ? (
                <div className="space-y-2" data-testid="staff-roles-modal">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-700">
                      Staff &amp; Roles
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void syncGhl()}
                      className="rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                    >
                      Sync GHL Users
                    </button>
                  </div>
                  <ul className="max-h-40 space-y-1 overflow-y-auto">
                    {members.map((m) => (
                      <li
                        key={m.staffId}
                        className="flex items-center justify-between gap-2 rounded border border-slate-100 px-2 py-1"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-medium text-slate-900">
                            {m.displayName}
                          </p>
                          <p className="truncate text-[10px] text-slate-600">{m.email}</p>
                        </div>
                        <select
                          className="h-7 rounded border border-slate-300 bg-white px-1 text-[10px]"
                          value={m.role}
                          disabled={busy}
                          onChange={(e) =>
                            void assignRole(m.staffId, e.target.value as HubStaffRole)
                          }
                        >
                          {HUB_STAFF_ROLES.map((role) => (
                            <option key={role} value={role}>
                              {HUB_STAFF_ROLE_LABELS[role]}
                            </option>
                          ))}
                        </select>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <button
                type="button"
                disabled={busy}
                onClick={() => void logout()}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-[11px] font-semibold text-slate-900">
                Verify staff identity
              </p>
              <p className="text-[10px] leading-relaxed text-slate-600">
                URL email is only a pre-fill. Write actions require a verified
                6-digit OTP (or Admin Passkey for Rob &amp; Mia).
              </p>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Email
                <input
                  data-testid="staff-otp-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 h-8 w-full rounded border border-slate-300 px-2 text-xs max-md:h-11 max-md:text-base"
                  autoComplete="username"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </label>

              <div className="flex gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                <button
                  type="button"
                  className={`flex-1 rounded-md px-2 py-1 text-[10px] font-semibold ${
                    mode === "otp" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                  }`}
                  onClick={() => setMode("otp")}
                >
                  6-digit OTP
                </button>
                <button
                  type="button"
                  className={`flex-1 rounded-md px-2 py-1 text-[10px] font-semibold ${
                    mode === "passkey" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                  }`}
                  onClick={() => setMode("passkey")}
                >
                  Admin Passkey
                </button>
              </div>

              {mode === "otp" ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    data-testid="staff-request-otp"
                    disabled={busy || !email.trim()}
                    onClick={() => void requestOtp()}
                    className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-60"
                  >
                    {busy ? "Sending…" : "Send code via GoHighLevel"}
                  </button>
                  {channelHint ? (
                    <p className="text-[10px] text-slate-600">{channelHint}</p>
                  ) : null}
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                    Code
                    <input
                      data-testid="staff-otp-code"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      className="mt-1 h-8 w-full rounded border border-slate-300 px-2 font-mono text-sm tracking-widest max-md:h-11 max-md:text-base"
                      autoComplete="one-time-code"
                      type="text"
                      enterKeyHint="done"
                    />
                  </label>
                  <button
                    type="button"
                    data-testid="staff-verify-otp"
                    disabled={busy || code.length !== 6}
                    onClick={() => void verifyOtp()}
                    className="w-full rounded-lg border border-slate-300 bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    Verify &amp; sign in
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-[10px] text-slate-600">
                    Rob &amp; Mia only — the separate Staff Admin Passkey, for when
                    a GoHighLevel code can&apos;t be delivered.
                  </p>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                    Admin Passkey
                    <input
                      data-testid="staff-admin-passkey"
                      type="password"
                      value={passkey}
                      onChange={(e) => setPasskey(e.target.value)}
                      className="mt-1 h-8 w-full rounded border border-slate-300 px-2 text-xs max-md:h-11 max-md:text-base"
                      autoComplete="current-password"
                    />
                  </label>
                  <button
                    type="button"
                    data-testid="staff-verify-passkey"
                    disabled={busy || !passkey.trim() || !email.trim()}
                    onClick={() => void verifyPasskey()}
                    className="w-full rounded-lg border border-slate-300 bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    Sign in as Exec Admin
                  </button>
                </div>
              )}
            </div>
          )}

          {error ? (
            <p
              className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-900"
              data-testid="staff-auth-error"
            >
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
