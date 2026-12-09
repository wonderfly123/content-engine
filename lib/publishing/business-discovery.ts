/**
 * Instagram Business Discovery: look up a public Business or Creator account by username, through the brand's own
 * connected Instagram account. A personal account, a missing one or any failure is "not found", never an error: the
 * person can still add the username, just without a preview. Never logs or returns the token.
 */
import { cleanUsername, isUsername } from "./collaborators";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface DiscoveredAccount {
  handle: string;
  displayName: string | null;
  pictureUrl: string | null;
  followers: number | null;
}

export const DISCOVERY_GRAPH_VERSION = "v21.0";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The account out of a Graph answer, or null when it holds none (error body, personal account, odd shape). Pure. */
export function parseDiscovery(body: unknown, wanted: string): DiscoveredAccount | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { error?: unknown; business_discovery?: unknown };
  if (b.error) return null;
  const d = b.business_discovery;
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  const handle = cleanUsername(str(o.username) ?? "");
  if (!handle || !isUsername(handle) || handle !== wanted) return null;
  const followers = typeof o.followers_count === "number" && Number.isFinite(o.followers_count) ? Math.max(0, Math.round(o.followers_count)) : null;
  return { handle, displayName: str(o.name), pictureUrl: str(o.profile_picture_url), followers };
}

/** Looks one username up. Null on any failure (network, bad token, personal account, not found). */
export async function lookupBusinessAccount(
  input: { igUserId: string; accessToken: string; handle: string },
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  graphVersion: string = DISCOVERY_GRAPH_VERSION,
): Promise<DiscoveredAccount | null> {
  const handle = cleanUsername(input.handle);
  if (!isUsername(handle) || !input.igUserId || !input.accessToken) return null;
  const params = new URLSearchParams({
    fields: `business_discovery.username(${handle}){username,name,profile_picture_url,followers_count}`,
    access_token: input.accessToken,
  });
  try {
    const res = await fetchImpl(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(input.igUserId)}?${params.toString()}`, { method: "GET" });
    if (!res.ok) return null;
    return parseDiscovery(await res.json().catch(() => null), handle);
  } catch {
    return null;
  }
}
