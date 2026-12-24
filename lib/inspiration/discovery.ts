/**
 * A creator's recent reels with their public numbers, through Instagram Business Discovery using the brand's own
 * connected account. Only public Business and Creator accounts can be read. Never logs or returns the token.
 */
import { DISCOVERY_GRAPH_VERSION, parseDiscovery, type DiscoveredAccount, type FetchLike } from "@/lib/publishing/business-discovery";
import { cleanUsername, isUsername } from "@/lib/publishing/collaborators";

export const MEDIA_LIMIT = 50;

export interface CreatorReel {
  igMediaId: string;
  permalink: string | null;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  /** Null when the creator hides it or Instagram does not send it; the same for likes and comments. */
  viewCount: number | null;
  likeCount: number | null;
  commentsCount: number | null;
  postedAt: Date | null;
}

export interface CreatorMedia {
  account: DiscoveredAccount;
  reels: CreatorReel[];
}

export type FetchFailure = "not_found" | "auth" | "rate_limited" | "unavailable";

export type CreatorMediaResult = ({ ok: true } & CreatorMedia) | { ok: false; reason: FetchFailure; message: string };

export const FAILURE_MESSAGES: Record<FetchFailure, string> = {
  not_found: "That account wasn't found, or it is a personal account. Only public Business and Creator accounts can be read.",
  auth: "Instagram refused the brand's connection. Reconnect the Instagram account and try again.",
  rate_limited: "Instagram's request limit was reached. Try again in an hour.",
  unavailable: "Instagram didn't answer. Try again later.",
};

const PROFILE_FIELDS = "username,name,profile_picture_url,followers_count";
const BASE_FIELDS = "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,view_count";
const FILE_FIELDS = "thumbnail_url,media_url";
const INT_MAX = 2_147_483_647;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const https = (v: unknown): string | null => {
  const s = text(v);
  return s && /^https:\/\//i.test(s) ? s : null;
};
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(INT_MAX, Math.max(0, Math.round(v))) : null);
const time = (v: unknown): Date | null => {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

function parseReel(raw: unknown): CreatorReel | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const igMediaId = text(m.id);
  if (!igMediaId) return null;
  const mediaType = text(m.media_type);
  const mediaProductType = text(m.media_product_type);
  if (mediaProductType !== "REELS" && mediaType !== "VIDEO") return null;
  return {
    igMediaId,
    permalink: https(m.permalink),
    caption: text(m.caption),
    mediaType,
    mediaProductType,
    thumbnailUrl: https(m.thumbnail_url),
    mediaUrl: https(m.media_url),
    viewCount: count(m.view_count),
    likeCount: count(m.like_count),
    commentsCount: count(m.comments_count),
    postedAt: time(m.timestamp),
  };
}

/** The profile and its videos out of a Graph answer, or null when it holds no account. Every field may be absent. Pure. */
export function parseCreatorMedia(body: unknown, wanted: string): CreatorMedia | null {
  const account = parseDiscovery(body, wanted);
  if (!account) return null;
  const media = (body as { business_discovery: { media?: { data?: unknown } } }).business_discovery.media?.data;
  const reels = (Array.isArray(media) ? media : []).map(parseReel).filter((r): r is CreatorReel => r !== null);
  return { account, reels };
}

/** Which kind of failure a Graph error body is. */
function failureOf(body: unknown): FetchFailure {
  const error = (body as { error?: { code?: unknown; error_subcode?: unknown } } | null)?.error;
  const code = error?.code;
  if (code === 190 || code === 102 || code === 10 || code === 200) return "auth";
  if (code === 4 || code === 17 || code === 32 || code === 613) return "rate_limited";
  if (code === 110 || error?.error_subcode === 2207013) return "not_found";
  return "unavailable";
}

const failed = (reason: FetchFailure): CreatorMediaResult => ({ ok: false, reason, message: FAILURE_MESSAGES[reason] });

const MAX_REQUESTS = 3;
/** Graph's "invalid parameter" code: what a field it won't give answers with. */
const BAD_FIELD = 100;

/**
 * Fetches one creator. If Instagram rejects the field list, asks again without the file links; a passing error gets
 * the same question once more. At most three requests. Never throws.
 */
export async function fetchCreatorMedia(
  input: { igUserId: string; accessToken: string; handle: string; limit?: number },
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  graphVersion: string = DISCOVERY_GRAPH_VERSION,
): Promise<CreatorMediaResult> {
  const handle = cleanUsername(input.handle);
  if (!isUsername(handle)) return failed("not_found");
  if (!input.igUserId || !input.accessToken) return failed("auth");
  const limit = Math.min(MEDIA_LIMIT, Math.max(1, Math.round(input.limit ?? MEDIA_LIMIT)));
  let mediaFields = `${BASE_FIELDS},${FILE_FIELDS}`;
  let reason: FetchFailure = "unavailable";
  let retried = false;
  for (let request = 0; request < MAX_REQUESTS; request++) {
    const params = new URLSearchParams({
      fields: `business_discovery.username(${handle}){${PROFILE_FIELDS},media.limit(${limit}){${mediaFields}}}`,
      access_token: input.accessToken,
    });
    try {
      const res = await fetchImpl(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(input.igUserId)}?${params.toString()}`, { method: "GET" });
      const body: unknown = await res.json().catch(() => null);
      const error = (body as { error?: { code?: unknown } } | null)?.error;
      if (res.ok && !error) {
        const parsed = parseCreatorMedia(body, handle);
        return parsed ? { ok: true, ...parsed } : failed("not_found");
      }
      reason = error ? failureOf(body) : "unavailable";
      // A bad token, the request limit or a missing account will not change by asking again.
      if (reason !== "unavailable") break;
      if (error?.code === BAD_FIELD) {
        if (mediaFields === BASE_FIELDS) break;
        mediaFields = BASE_FIELDS;
        continue;
      }
    } catch {
      reason = "unavailable";
    }
    if (retried) break;
    retried = true;
  }
  return failed(reason);
}
