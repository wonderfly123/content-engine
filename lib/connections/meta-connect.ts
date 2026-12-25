/**
 * Starting the Meta sign-in, and the `state` value it carries there and back. Used by the Connect
 * card, the Page chooser (both in the browser) and the OAuth callback, so nothing here may import
 * server code.
 *
 * `state` is `brandId|nonce` on the first pass. When the account manages several Pages the person
 * picks one and goes through Facebook again with `brandId|nonce|pageId`.
 */
import { z } from "zod";

/** Holds the one-time value the callback compares with the one in `state`. */
export const META_NONCE_COOKIE = "ce_meta_oauth";

/** A Facebook Page id: digits only. */
export const META_PAGE_ID = /^\d{1,32}$/;

const stateSchema = z.object({
  brandId: z.string().uuid("state must encode a uuid brand id"),
  nonce: z.string().optional(),
  pageId: z.string().regex(META_PAGE_ID).optional(),
});

export type MetaState = z.infer<typeof stateSchema>;

/** The parts of a returned `state`, or null when it is not one of ours. */
export function parseMetaState(raw: string | null): MetaState | null {
  if (!raw) return null;
  const parts = raw.split("|");
  if (parts.length > 3) return null;
  const [brandId, nonce, pageId] = parts;
  const parsed = stateSchema.safeParse({ brandId, nonce, pageId });
  return parsed.success ? parsed.data : null;
}

export interface MetaSignIn {
  brandId: string;
  /** Public Meta App ID. */
  appId: string;
  /** Redirect URI registered with Meta. */
  redirectUri: string;
  /** Worked out on the server for the brand's organization. */
  scopes: string[];
  /** The Page picked on the chooser. */
  pageId?: string;
}

export function metaAuthUrl({ brandId, appId, redirectUri, scopes, pageId }: MetaSignIn, nonce: string): string {
  const url = new URL("https://www.facebook.com/v21.0/dialog/oauth");
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", [brandId, nonce, ...(pageId ? [pageId] : [])].join("|"));
  url.searchParams.set("scope", scopes.join(","));
  url.searchParams.set("response_type", "code");
  return url.toString();
}

/**
 * Sends the browser to Facebook. A one-time value goes into both the link and a short-lived cookie;
 * the callback only accepts a return that carries the same value, so a link crafted by someone else
 * cannot attach their account to this brand.
 */
export function startMetaSignIn(signIn: MetaSignIn): void {
  const nonce = crypto.randomUUID();
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${META_NONCE_COOKIE}=${nonce}; Path=/api/oauth/meta; Max-Age=900; SameSite=Lax${secure}`;
  window.location.assign(metaAuthUrl(signIn, nonce));
}
