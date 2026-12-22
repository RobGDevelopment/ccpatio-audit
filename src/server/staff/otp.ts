/**
 * 6-digit OTP challenge helpers for Hub staff auth (PR #41).
 * Codes are stored as SHA-256 hex; plaintext never persists.
 */

import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { timingSafeEqualString } from "@/lib/embed-auth";

export const STAFF_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const STAFF_OTP_MAX_ATTEMPTS = 5;
export const STAFF_OTP_DIGITS = 6;

export function generateStaffOtpCode(): string {
  const n = randomInt(0, 1_000_000);
  return String(n).padStart(STAFF_OTP_DIGITS, "0");
}

export function hashStaffOtpCode(code: string): string {
  return createHash("sha256").update(code.trim(), "utf8").digest("hex");
}

export function staffOtpMatches(presented: string, storedSha256: string): boolean {
  const presentedHash = hashStaffOtpCode(presented);
  return timingSafeEqualString(presentedHash, storedSha256.trim().toLowerCase());
}

export function staffOtpExpiresAt(fromMs = Date.now()): Date {
  return new Date(fromMs + STAFF_OTP_TTL_MS);
}

export function isStaffOtpExpired(expiresAt: Date | string | null | undefined, now = new Date()): boolean {
  if (!expiresAt) return true;
  const exp = typeof expiresAt === "string" ? new Date(expiresAt) : expiresAt;
  return !(exp instanceof Date) || Number.isNaN(exp.getTime()) || exp.getTime() <= now.getTime();
}

/** Build GHL Email / SMS body — never log the code. */
export function buildStaffOtpEmailBody(input: {
  displayName: string;
  code: string;
}): { subject: string; html: string; text: string } {
  const subject = "CC Patio Hub — your staff verification code";
  const text = `Hi ${input.displayName},\n\nYour CC Patio Hub verification code is ${input.code}. It expires in 10 minutes.\n\nIf you did not request this, ignore this message.`;
  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>Your CC Patio Hub verification code is <strong style="font-size:20px;letter-spacing:0.15em">${escapeHtml(input.code)}</strong>.</p><p>It expires in 10 minutes.</p><p>If you did not request this, ignore this message.</p>`;
  return { subject, html, text };
}

export function buildStaffOtpSmsBody(code: string): string {
  return `CC Patio Hub code: ${code} (expires in 10 min)`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Admin Passkey fallback (Packet F2): constant-time compare against the dedicated
 * STAFF_ADMIN_PASSKEY_SECRET. Fails closed when unset, and never accepts the raw
 * GHL iframe URL key (`GHL_EMBED_SECRET`) — even if the two are misconfigured equal.
 * Allows Rob/Mia to authenticate as exec_admin when GHL OTP scopes are not yet enabled.
 */
export function verifyAdminPasskey(
  presented: string | null | undefined,
  passkeySecret: string | null | undefined = process.env.STAFF_ADMIN_PASSKEY_SECRET,
  embedUrlKey: string | null | undefined = process.env.GHL_EMBED_SECRET,
): boolean {
  const left = (presented ?? "").trim();
  const right = (passkeySecret ?? "").trim();
  if (!left || !right) return false;
  const ghlKey = (embedUrlKey ?? "").trim();
  if (ghlKey && sha256Equal(left, ghlKey)) return false;
  return sha256Equal(left, right);
}

/** Length-safe constant-time equality: compares fixed-size SHA-256 digests. */
function sha256Equal(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}
