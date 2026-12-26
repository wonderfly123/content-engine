/**
 * The TikTok sign-in (Login Kit for the web, developers.tiktok.com/doc/login-kit-web): the address it starts at, the
 * `state` it carries there and back, and what Settings says when it does not finish.
 *
 * TikTok uses no PKCE for a website: the server holds the client secret, and `state` is the forgery check.
 * `state` is `brandId|nonce`; the same nonce sits in a short-lived cookie.
 */
import { z } from "zod";

export const TIKTOK_NONCE_COOKIE = "ce_tiktok_oauth";
export const TIKTOK_COOKIE_PATH = "/api/oauth/tiktok";
/** user.info.basic names the account; video.publish posts to it. */
export const TIKTOK_POST_SCOPE = "video.publish";
export const TIKTOK_SCOPES = ["user.info.basic", TIKTOK_POST_SCOPE] as const;

const stateSchema = z.object({ brandId: z.string().uuid(), nonce: z.string().min(1).optional() });
export type TikTokState = z.infer<typeof stateSchema>;

/** The parts of a returned `state`, or null when it is not one of ours. */
export function parseTikTokState(raw: string | null): TikTokState | null {
  if (!raw) return null;
  const parts = raw.split("|");
  if (parts.length > 2) return null;
  const parsed = stateSchema.safeParse({ brandId: parts[0], nonce: parts[1] });
  return parsed.success ? parsed.data : null;
}

export function tiktokAuthUrl({ clientKey, redirectUri, brandId, nonce }: { clientKey: string; redirectUri: string; brandId: string; nonce: string }): string {
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.searchParams.set("client_key", clientKey);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", TIKTOK_SCOPES.join(","));
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", `${brandId}|${nonce}`);
  // Always show the page, so a person signed in to another TikTok account sees which one is being connected.
  url.searchParams.set("disable_auto_auth", "1");
  return url.toString();
}

/** Where TikTok sends the browser back to. It must match an address registered for the TikTok app exactly. */
export const tiktokRedirectUri = (origin: string): string => process.env.TIKTOK_REDIRECT_URI?.trim() || `${origin}/api/oauth/tiktok/callback`;

/** The callback puts the code in the Settings address and Settings shows the line, so no text from the address is ever put on screen. */
export const TIKTOK_CONNECT_MESSAGES = {
  denied: "TikTok did not approve the connection. Press Connect to try again.",
  expired: "This TikTok connection was not started from this browser, or it expired. Press Connect again.",
  invalid: "TikTok sent back an incomplete sign-in. Press Connect again.",
  not_configured: "TikTok connections are not set up yet. Contact Nekter Support.",
  no_posting: "TikTok was not connected: posting was not allowed. Press Connect again and leave the posting permission on.",
  other_account: "The TikTok account was not changed: posts are still scheduled for the connected one. Unschedule them first, or sign in to TikTok with that account.",
  failed: "TikTok could not finish the connection. Press Connect to try again.",
} as const;
export type TikTokConnectError = keyof typeof TIKTOK_CONNECT_MESSAGES;

export function tiktokConnectMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(TIKTOK_CONNECT_MESSAGES, code) ? TIKTOK_CONNECT_MESSAGES[code as TikTokConnectError] : null;
}

/** Settings > Social accounts for a brand, with why the TikTok sign-in did not finish when it did not. */
export function tiktokSettingsPath(brandId?: string, error?: TikTokConnectError): string {
  return `/settings?${new URLSearchParams({ ...(brandId ? { brandId } : {}), tab: "social-accounts", ...(error ? { tiktokError: error } : {}) })}`;
}
