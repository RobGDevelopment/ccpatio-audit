/**
 * Phase 8 — keep gate logs free of real email addresses, natively (never by editing the log).
 *
 * Many suites use realistic fixture addresses, and some production code logs the actor it is
 * handling. This setup file rewrites any email in console / stdout / stderr output to a
 * reserved `.invalid` address before it is printed. Assertions are untouched: spies and mocks
 * still receive the original arguments; only what reaches the terminal (and `vitest.log`) changes.
 */
import { format } from "node:util";

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
const ASSET_NAME = /\.(?:png|jpe?g|webp|gif|svg|avif|glb|gltf|usdz|pdf|zip)$/i;

/** Every address that is not already on the reserved `.invalid` TLD becomes `masked@qa.invalid`. */
export function maskLogEmails(text: string): string {
  return text.replace(EMAIL, (m) => {
    if (/\.invalid$/i.test(m)) return m;
    // Retina asset names (an image name, an at-sign, then "2x.png") are file names, not addresses.
    if (ASSET_NAME.test(m)) return m;
    // Keep the tail of a colour code ("\u001b[22m") that sits right before the address.
    const ansiTail = /^\d+m(?=[A-Za-z])/.exec(m)?.[0] ?? "";
    return `${ansiTail}masked@qa.invalid`;
  });
}

const METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;
for (const method of METHODS) {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    const text = format(...args);
    if (!/@/.test(text)) return original(...args);
    // Pass the already-formatted text through "%s" so any % in it is not read as a placeholder again.
    return original("%s", maskLogEmails(text));
  };
}

function wrapStream(stream: NodeJS.WriteStream): void {
  const original = stream.write.bind(stream) as (...a: unknown[]) => boolean;
  stream.write = ((chunk: unknown, ...rest: unknown[]) => {
    try {
      if (typeof chunk === "string" && chunk.includes("@")) {
        const masked = maskLogEmails(chunk);
        if (masked !== chunk) return original(masked, ...rest);
      } else if (chunk instanceof Uint8Array) {
        const text = Buffer.from(chunk).toString("utf8");
        const masked = text.includes("@") ? maskLogEmails(text) : text;
        // Same chunk type as the caller passed (keeps any encoding / callback arguments valid).
        if (masked !== text) return original(Buffer.from(masked, "utf8"), ...rest);
      }
    } catch {
      // Never let log masking break a test run; fall through to the untouched write.
    }
    return original(chunk, ...rest);
  }) as typeof stream.write;
}
wrapStream(process.stdout);
wrapStream(process.stderr);
