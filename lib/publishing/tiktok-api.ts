/**
 * TikTok's Content Posting API (Direct Post) and user info, one function per call. Nothing here touches the database.
 *
 * Docs (developers.tiktok.com/doc/): content-posting-api-reference-query-creator-info, -direct-post,
 * -send-video-file, -get-video-status; tiktok-api-v2-get-user-info.
 * An error can come back with HTTP 200, so `error.code` decides, never the status alone. Errors carry TikTok's code
 * and log id, never the token.
 */
import { TIKTOK_PRIVACY, type TikTokCreator, type TikTokPrivacy } from "./tiktok-options";

export const TIKTOK_API = "https://open.tiktokapis.com/v2";
const MB = 1024 * 1024;
/** Every chunk but the last is this size (TikTok takes 5 to 64 MB; the last one absorbs the rest, up to 128 MB). */
export const TIKTOK_CHUNK_BYTES = 32 * MB;
export const TIKTOK_MAX_VIDEO_BYTES = 4 * 1024 * MB;
const CALL_TIMEOUT_MS = 20_000;
const CHUNK_TIMEOUT_MS = 120_000;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class TikTokApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly logId: string | null = null,
  ) {
    super(message);
    this.name = "TikTokApiError";
  }
}

/** TikTok says the token cannot be used: refresh it, or have the person connect again. */
export const isTokenError = (err: unknown): boolean =>
  err instanceof TikTokApiError && (err.code === "access_token_invalid" || err.code === "scope_not_authorized");

/** The refusals a person can act on, in plain words. Any other code shows TikTok's own message. */
const PLAIN: Record<string, string> = {
  access_token_invalid: "TikTok no longer accepts this connection. Reconnect TikTok in Settings > Social accounts.",
  scope_not_authorized: "TikTok was connected without permission to post. Reconnect TikTok in Settings > Social accounts and allow posting.",
  unaudited_client_can_only_post_to_private_accounts: "TikTok has not approved Nekter for public posting yet. Until it does, the TikTok account must be set to private and the video to Only me.",
  spam_risk_too_many_posts: "This TikTok account reached its daily limit of posts from other apps. Try again tomorrow.",
  spam_risk_user_banned_from_posting: "TikTok has blocked this account from posting.",
  reached_active_user_cap: "Nekter reached TikTok's daily limit of accounts that can post. Try again tomorrow.",
  privacy_level_option_mismatch: "This TikTok account no longer allows the chosen visibility. Unschedule the post and choose again.",
  url_ownership_unverified: "TikTok has not verified the address the video is stored at.",
};

interface Envelope<T> {
  data?: T;
  error?: { code?: string; message?: string; log_id?: string };
}

async function call<T>(http: FetchLike, path: string, accessToken: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
  const res = await http(`${TIKTOK_API}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.method === "POST" ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    cache: "no-store",
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const json = parseJson<Envelope<T>>(await res.text());
  const code = json?.error?.code;
  if (res.ok && code === "ok" && json?.data) return json.data;
  const failed = code && code !== "ok" ? code : `http_${res.status}`;
  throw new TikTokApiError(failed, PLAIN[failed] ?? `TikTok refused the request: ${json?.error?.message || failed}`, json?.error?.log_id ?? null);
}

/** Post ids are 64-bit numbers, which JSON.parse would round: they are quoted first. */
function parseJson<T>(text: string): T | null {
  try {
    const quoted = text.replace(/("publicaly_available_post_id"\s*:\s*\[)([^\]"]*)\]/g, (_, head: string, ids: string) => `${head}${ids.replace(/\d+/g, '"$&"')}]`);
    return JSON.parse(quoted) as T;
  } catch {
    return null;
  }
}

/** The account's name and what it may post right now. */
export async function fetchCreatorInfo(http: FetchLike, accessToken: string): Promise<TikTokCreator> {
  const d = await call<{
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: string[];
    comment_disabled?: boolean;
    duet_disabled?: boolean;
    stitch_disabled?: boolean;
    max_video_post_duration_sec?: number;
  }>(http, "/post/publish/creator_info/query/", accessToken, { method: "POST" });
  return {
    username: d.creator_username ?? "",
    nickname: d.creator_nickname ?? "",
    privacyOptions: (d.privacy_level_options ?? []).filter((p): p is TikTokPrivacy => (TIKTOK_PRIVACY as readonly string[]).includes(p)),
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
    maxSeconds: typeof d.max_video_post_duration_sec === "number" ? d.max_video_post_duration_sec : null,
  };
}

/** The account's display name (scope user.info.basic). */
export async function fetchDisplayName(http: FetchLike, accessToken: string): Promise<string | null> {
  const d = await call<{ user?: { display_name?: string } }>(http, "/user/info/?fields=open_id,display_name", accessToken, { method: "GET" });
  return d.user?.display_name || null;
}

export interface TikTokPostInfo {
  title: string;
  privacy_level: TikTokPrivacy;
  disable_comment: boolean;
  disable_duet: boolean;
  disable_stitch: boolean;
  brand_content_toggle: boolean;
  brand_organic_toggle: boolean;
  video_cover_timestamp_ms?: number;
}

export type TikTokSource =
  | { source: "PULL_FROM_URL"; video_url: string }
  | { source: "FILE_UPLOAD"; video_size: number; chunk_size: number; total_chunk_count: number };

export async function initVideoPost(http: FetchLike, accessToken: string, postInfo: TikTokPostInfo, source: TikTokSource): Promise<{ publishId: string; uploadUrl: string | null }> {
  const d = await call<{ publish_id?: string; upload_url?: string }>(http, "/post/publish/video/init/", accessToken, { method: "POST", body: { post_info: postInfo, source_info: source } });
  if (!d.publish_id) throw new TikTokApiError("no_publish_id", "TikTok did not return an id for the post.");
  if (source.source === "FILE_UPLOAD" && !d.upload_url) throw new TikTokApiError("no_upload_url", "TikTok did not return an address to upload the video to.");
  return { publishId: d.publish_id, uploadUrl: d.upload_url ?? null };
}

/** How a file of this size is cut up: the count is rounded down, so the last chunk carries the remainder. */
export function chunkPlan(size: number, chunkBytes = TIKTOK_CHUNK_BYTES): { chunkSize: number; ranges: Array<{ first: number; last: number }> } {
  const count = Math.max(1, Math.floor(size / chunkBytes));
  const chunkSize = count === 1 ? size : chunkBytes;
  const ranges = Array.from({ length: count }, (_, i) => ({ first: i * chunkSize, last: i === count - 1 ? size - 1 : (i + 1) * chunkSize - 1 }));
  return { chunkSize, ranges };
}

/** The size of a hosted video, from a one-byte range request (a presigned link only allows GET). */
export async function videoSizeAt(http: FetchLike, url: string): Promise<number> {
  const res = await http(url, { headers: { Range: "bytes=0-0" }, cache: "no-store", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  await res.body?.cancel();
  const size = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
  if (res.status !== 206 || !Number.isSafeInteger(size) || size <= 0) throw new TikTokApiError("source_unreadable", `The video file could not be read (HTTP ${res.status}).`);
  return size;
}

/**
 * Sends the video to TikTok, chunk by chunk and in order. TikTok posts it as soon as the last byte arrives, so when the
 * answer to the LAST chunk is lost this returns normally: only the status call can say whether it was received, and
 * treating it as a failure could post the video twice.
 */
export async function uploadVideo(http: FetchLike, args: { sourceUrl: string; uploadUrl: string; size: number; contentType: string; ranges: Array<{ first: number; last: number }> }): Promise<void> {
  for (const [i, { first, last }] of args.ranges.entries()) {
    const part = await http(args.sourceUrl, { headers: { Range: `bytes=${first}-${last}` }, cache: "no-store", signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS) });
    const bytes = part.status === 206 ? await part.arrayBuffer() : null;
    if (!bytes || bytes.byteLength !== last - first + 1) throw new TikTokApiError("source_unreadable", `The video file could not be read (HTTP ${part.status}).`);
    const isLast = i === args.ranges.length - 1;
    let status: number;
    try {
      const res = await http(args.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": args.contentType, "Content-Length": String(bytes.byteLength), "Content-Range": `bytes ${first}-${last}/${args.size}` },
        body: bytes,
        signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
      });
      status = res.status;
    } catch (err) {
      if (isLast) return;
      throw new TikTokApiError("upload_failed", `The upload to TikTok stopped: ${(err as Error).message}`);
    }
    if (status === 201 || status === 206 || (isLast && status >= 500)) continue;
    throw new TikTokApiError("upload_failed", `TikTok did not accept part ${i + 1} of ${args.ranges.length} of the video (HTTP ${status}).`);
  }
}

export interface TikTokPostStatus {
  status: string;
  failReason: string | null;
  /** The public post's id. TikTok gives it only once the post is public and has passed moderation. */
  postId: string | null;
}

export async function fetchPostStatus(http: FetchLike, accessToken: string, publishId: string): Promise<TikTokPostStatus> {
  const d = await call<{ status?: string; fail_reason?: string; publicaly_available_post_id?: string[] }>(http, "/post/publish/status/fetch/", accessToken, { method: "POST", body: { publish_id: publishId } });
  return { status: d.status ?? "", failReason: d.fail_reason || null, postId: d.publicaly_available_post_id?.[0] ?? null };
}
