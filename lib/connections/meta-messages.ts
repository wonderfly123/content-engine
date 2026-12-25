/**
 * Why a Meta connection did not finish. The callback puts the code in the Settings address and
 * Settings shows the matching line, so no text from the address is ever put on screen.
 */
export const META_CONNECT_MESSAGES = {
  denied: "Facebook did not approve the connection. Press Connect to try again.",
  expired: "This connection was not started from this browser, or it expired. Press Connect again.",
  invalid: "Facebook sent back an incomplete sign-in. Press Connect again.",
  not_configured: "Instagram and Facebook connections are not set up yet. Contact Nekter Support.",
  no_pages: "No Facebook Pages were found on that account. Use an account that manages the Page.",
  page_missing: "That Page is not on this Facebook account, or access to it was not allowed. Press Connect and try again.",
  no_instagram: "Facebook is connected. That Page has no Instagram professional account linked to it.",
  failed: "Facebook could not finish the connection. Press Connect to try again.",
} as const;

export type MetaConnectError = keyof typeof META_CONNECT_MESSAGES;

export function metaConnectMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(META_CONNECT_MESSAGES, code) ? META_CONNECT_MESSAGES[code as MetaConnectError] : null;
}

/** Settings > Social accounts for a brand, with the reason when there is one. */
export function socialAccountsPath(brandId?: string, error?: MetaConnectError): string {
  const query = new URLSearchParams({ ...(brandId ? { brandId } : {}), tab: "social-accounts", ...(error ? { metaError: error } : {}) });
  return `/settings?${query}`;
}
