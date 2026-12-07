/**
 * Link and value checks shared by the contract and the modules it is split into (src/report.ts, src/transcribe.ts).
 * No Cloudflare or Node imports.
 */

export const MAX_URL_CHARS = 4096;

export interface ValidateOptions {
  /** Accept http links and local hosts. Only the local end-to-end check turns this on. */
  allowInsecure?: boolean;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Hosts a presigned link never has: names that stay inside a network, and bare IP addresses. */
function privateHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || !h.includes(".");
}

/** The link as given when it is a usable https link (or http when allowed), else null. */
export function validUrl(value: unknown, opts: ValidateOptions = {}): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_CHARS) return null;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (opts.allowInsecure) return u.protocol === "https:" || u.protocol === "http:" ? value : null;
  if (u.protocol !== "https:" || u.username || u.password || privateHost(u.hostname)) return null;
  return value;
}
