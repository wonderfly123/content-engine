/**
 * Cloudflare Turnstile: checks, on the server, the token the widget put in a public form.
 * A token is single use and lasts five minutes.
 */
import "server-only";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileCheck {
  token: string | undefined;
  /** The visitor's address, when the request carries one. */
  ip: string | undefined;
  /** The action the widget was rendered with. */
  action: string;
}

interface SiteverifyResult {
  success?: boolean;
  action?: string;
  hostname?: string;
}

/**
 * True when the token is good, or when Turnstile is not set up here (no TURNSTILE_SECRET).
 * Once it is set up, anything that cannot be confirmed is false.
 */
export async function verifyTurnstile({ token, ip, action }: TurnstileCheck): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return true;
  const hostnames = (process.env.TURNSTILE_HOSTNAMES ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  if (typeof token !== "string" || !token || token.length > 2048 || hostnames.length === 0) return false;
  try {
    const res = await fetch(SITEVERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const result = (await res.json()) as SiteverifyResult | null;
    return result?.success === true && result.action === action && typeof result.hostname === "string" && hostnames.includes(result.hostname);
  } catch (err) {
    console.error("turnstile check failed:", err);
    return false;
  }
}
