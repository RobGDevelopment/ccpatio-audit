"use client";

import { useState, useTransition } from "react";
import {
  challengeBackofficeTotpAction,
  enrollBackofficeTotpAction,
  listBackofficeTotpFactorsAction,
  verifyBackofficeTotpAction,
} from "@/app/backoffice/actions";

type MfaGateProps = {
  hasTotpFactor: boolean;
  email: string;
};

export function MfaGate({ hasTotpFactor, email }: MfaGateProps) {
  const [pending, startTransition] = useTransition();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"enroll" | "challenge">(
    hasTotpFactor ? "challenge" : "enroll",
  );

  const resetChallengeState = () => {
    setFactorId(null);
    setChallengeId(null);
    setQrCode(null);
    setSecret(null);
    setCode("");
    setError(null);
  };

  const switchToEnroll = () => {
    resetChallengeState();
    setMode("enroll");
  };

  const switchToChallenge = () => {
    setQrCode(null);
    setSecret(null);
    setCode("");
    setError(null);
    setChallengeId(null);
    setMode("challenge");
  };

  const runEnroll = () => {
    setError(null);
    startTransition(async () => {
      // Clears any leftover unverified TOTP (friendlyName collision) then enrolls.
      const res = await enrollBackofficeTotpAction();
      if (!res.ok || !res.factorId) {
        setError(res.error ?? "Enrollment failed");
        return;
      }
      setFactorId(res.factorId);
      setQrCode(res.qrCode ?? null);
      setSecret(res.secret ?? null);
      setCode("");
      const challenge = await challengeBackofficeTotpAction(res.factorId);
      if (!challenge.ok || !challenge.challengeId) {
        setError(challenge.error ?? "Challenge failed after enroll");
        return;
      }
      setChallengeId(challenge.challengeId);
      setMode("challenge");
    });
  };

  const runChallenge = () => {
    setError(null);
    startTransition(async () => {
      let fid = factorId;
      if (!fid) {
        const listed = await listBackofficeTotpFactorsAction();
        const preferred =
          listed.factors.find((f) => f.status === "verified") ??
          listed.factors.find((f) => f.status === "unverified") ??
          listed.factors[0];
        if (!preferred) {
          setError("No TOTP factor enrolled. Generate a QR first.");
          switchToEnroll();
          return;
        }
        fid = preferred.id;
        setFactorId(fid);
      }
      const challenge = await challengeBackofficeTotpAction(fid);
      if (!challenge.ok || !challenge.challengeId) {
        setError(challenge.error ?? "Challenge failed");
        return;
      }
      setChallengeId(challenge.challengeId);
    });
  };

  const runVerify = () => {
    setError(null);
    if (!factorId || !challengeId) {
      setError("Start a challenge before verifying.");
      return;
    }
    startTransition(async () => {
      const res = await verifyBackofficeTotpAction({
        factorId,
        challengeId,
        code,
      });
      if (!res.ok) {
        setError(res.error ?? "Invalid code");
        return;
      }
      window.location.reload();
    });
  };

  return (
    <main
      className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4 py-12"
      data-testid="backoffice-mfa-gate"
    >
      <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
        Institutional lock · AAL2
      </p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-zinc-50">
        Authenticator required
      </h1>
      <p className="mt-2 text-sm text-zinc-400">
        Backoffice is locked to <span className="text-zinc-200">{email}</span>.
        Elevate this session to AAL2 with your authenticator app.
      </p>

      {mode === "enroll" && (
        <div className="mt-8 space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-5">
          <p className="text-sm text-zinc-300">
            No verified TOTP factor detected. Enroll an authenticator app to
            continue. Any unfinished enrollment is cleared automatically.
          </p>
          <button
            type="button"
            disabled={pending}
            onClick={runEnroll}
            className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {pending ? "Working…" : "Generate enrollment QR"}
          </button>
          {qrCode && (
            <div className="space-y-2">
              <div
                className="overflow-hidden rounded-lg bg-white p-3"
                dangerouslySetInnerHTML={{
                  __html: qrCode.startsWith("data:")
                    ? `<img alt="TOTP QR" src="${qrCode}" />`
                    : qrCode,
                }}
              />
              {secret && (
                <p className="break-all font-mono text-xs text-zinc-500">
                  Secret: {secret}
                </p>
              )}
            </div>
          )}
          {hasTotpFactor && (
            <button
              type="button"
              className="w-full text-xs text-zinc-500 underline"
              onClick={switchToChallenge}
            >
              Already enrolled? Enter a code
            </button>
          )}
        </div>
      )}

      {mode === "challenge" && (
        <div className="mt-8 space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-5">
          {qrCode && (
            <div className="space-y-2">
              <p className="text-sm text-zinc-300">
                Scan this QR in your authenticator, then enter the 6-digit code.
              </p>
              <div
                className="overflow-hidden rounded-lg bg-white p-3"
                dangerouslySetInnerHTML={{
                  __html: qrCode.startsWith("data:")
                    ? `<img alt="TOTP QR" src="${qrCode}" />`
                    : qrCode,
                }}
              />
              {secret && (
                <p className="break-all font-mono text-xs text-zinc-500">
                  Secret: {secret}
                </p>
              )}
            </div>
          )}
          {!challengeId && (
            <button
              type="button"
              disabled={pending}
              onClick={runChallenge}
              className="w-full rounded-lg border border-zinc-700 px-4 py-2.5 text-sm text-zinc-200 hover:border-zinc-500 disabled:opacity-50"
            >
              {pending ? "Working…" : "Send challenge"}
            </button>
          )}
          <label className="block text-xs uppercase tracking-wider text-zinc-500">
            6-digit code
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) =>
                setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
              }
              className="mt-2 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-lg tracking-[0.3em] text-zinc-50 outline-none focus:border-emerald-500"
              data-testid="backoffice-mfa-code"
            />
          </label>
          <button
            type="button"
            disabled={pending || code.length !== 6}
            onClick={runVerify}
            className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            data-testid="backoffice-mfa-verify"
          >
            {pending ? "Verifying…" : "Verify & elevate to AAL2"}
          </button>
          {!hasTotpFactor && (
            <button
              type="button"
              className="w-full text-xs text-zinc-500 underline"
              onClick={switchToEnroll}
            >
              Need to enroll instead?
            </button>
          )}
        </div>
      )}

      {error && (
        <p
          className="mt-4 text-sm text-rose-400"
          data-testid="backoffice-mfa-error"
        >
          {error}
        </p>
      )}
    </main>
  );
}
