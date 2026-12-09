/**
 * Where to send someone after they sign in. Only same-site relative paths are ever followed, so a
 * crafted `?next=` cannot bounce a person to another site.
 */

/** Only same-site paths; anything else falls back to the dashboard. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/dashboard";
}

/** Pages that are worth coming back to after sign-in, because the visit carries a one-off id in its query. */
const RETURN_AFTER_SIGN_IN = ["/oauth/consent"];

/**
 * The query string for the redirect to /login: asks to come back to this page afterwards, but only for
 * the pages above and links to one video (every other redirect to /login still drops the query, as before).
 */
/** A link to one video in a review list (`/instagram/final?cut=...`) also comes back to that video after sign-in. */
const linksToCut = (pathname: string, search: string): boolean =>
  /^\/instagram\/[a-z-]+$/.test(pathname) && new URLSearchParams(search).has("cut");

export function loginRedirectSearch(pathname: string, search: string): string {
  if (!RETURN_AFTER_SIGN_IN.includes(pathname) && !linksToCut(pathname, search)) return "";
  return `?next=${encodeURIComponent(safeNext(`${pathname}${search}`))}`;
}
