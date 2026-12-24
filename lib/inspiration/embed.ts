/** Instagram's embeddable player for a reel or post, built from its permalink. Pure. */

const HOSTS = new Set(["www.instagram.com", "instagram.com"]);
const PATH = /^\/(reel|reels|p|tv)\/[^/]+/;

/** The permalink without its query and hash, plus `embed/`; null when it is not an Instagram reel or post link. */
export function embedUrl(permalink: string | null): string | null {
  if (!permalink) return null;
  let url: URL;
  try {
    url = new URL(permalink);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !HOSTS.has(url.host) || !PATH.test(url.pathname)) return null;
  const path = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  return `${url.origin}${path}embed/`;
}
