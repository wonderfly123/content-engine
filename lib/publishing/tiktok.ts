/**
 * TikTok Publisher: Direct Post of one finished video (developers.tiktok.com/doc/content-posting-api-reference-direct-post).
 *
 * publish() asks TikTok what the account may do right now (creator info), opens the post (init), hands its `publish_id`
 * to `onContainer` so it is saved BEFORE any video is sent, then sends the video. TikTok posts it by itself once it has
 * the whole file; there is no second "publish" call as on Instagram. checkPublish() reads how it went.
 *
 * The video: TikTok can only pull from a domain verified for the app. Finished cuts sit on Cloudflare R2's and Vercel
 * Blob's own domains, which Nekter cannot verify, so the bytes are uploaded in chunks. A video under
 * TIKTOK_VERIFIED_URL_PREFIX (a prefix verified in the TikTok developer portal) is pulled instead.
 */
import {
  chunkPlan, fetchCreatorInfo, fetchPostStatus, initVideoPost, isTokenError, TikTokApiError, TIKTOK_MAX_VIDEO_BYTES, uploadVideo, videoSizeAt,
  type FetchLike, type TikTokPostInfo, type TikTokSource,
} from "./tiktok-api";
import { freshTikTokConnection, tiktokEnabled, tiktokVerifiedPrefix } from "./tiktok-auth";
import { tiktokLengthProblem, type TikTokCreator } from "./tiktok-options";
import { PublisherError, type AnalyticsSnapshot, type Asset, type ChannelConnection, type Post, type PublishCheck, type Publisher, type PublishHooks, type PublishResult } from "./types";

export const RECONNECT_TIKTOK = "The TikTok connection has ended. Reconnect TikTok in Settings > Social accounts.";
export const TIKTOK_START_UNCONFIRMED = "TikTok may have received this post, but its answer was lost. Look on the TikTok account before scheduling it again: it may be there.";
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"];

/** Why TikTok could not post the video, in plain words (get-video-status, `fail_reason`). */
const FAIL_REASONS: Record<string, string> = {
  file_format_check_failed: "TikTok does not support this video's format.",
  duration_check_failed: "TikTok does not accept a video of this length.",
  frame_rate_check_failed: "TikTok does not support this video's frame rate (23 to 60 frames a second).",
  picture_size_check_failed: "TikTok does not support this video's size (360 to 4096 pixels a side).",
  internal: "TikTok had a problem on its side.",
  video_pull_failed: "TikTok could not download the video.",
  auth_removed: "The TikTok account removed Nekter's access while the video was being posted.",
  spam_risk: "TikTok refused the post as a spam risk.",
  spam_risk_text: "TikTok refused the caption as a spam risk.",
  spam_risk_too_many_posts: "This TikTok account reached its daily limit of posts from other apps.",
  spam_risk_user_banned_from_posting: "TikTok has blocked this account from posting.",
};
/** The failures that trying again can fix. */
const RETRY_REASONS = new Set(["internal", "video_pull_failed"]);

export type TikTokConnectionLoader = (brandId: string, opts?: { force?: boolean }) => Promise<ChannelConnection | null>;

export interface TikTokPublisherOptions {
  httpClient?: FetchLike;
  /** The brand's connection with a good token. Defaults to the database; inject in tests. */
  loadConnection?: TikTokConnectionLoader;
  verifiedUrlPrefix?: string;
}

export class TikTokPublisher implements Publisher {
  private readonly http: FetchLike;
  private readonly load: TikTokConnectionLoader;
  private readonly verifiedPrefix: string;

  constructor(opts: TikTokPublisherOptions = {}) {
    if (!tiktokEnabled()) throw new PublisherError("TikTok Publisher requires TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET to be set in the environment.", "missing_config");
    this.http = opts.httpClient ?? ((input, init) => fetch(input, init));
    this.load = opts.loadConnection ?? ((brandId, o) => freshTikTokConnection(brandId, o));
    this.verifiedPrefix = opts.verifiedUrlPrefix ?? tiktokVerifiedPrefix();
  }

  async connect(): Promise<ChannelConnection> {
    throw new PublisherError("TikTok is connected through /api/oauth/tiktok/start.", "not_implemented");
  }

  async publish(post: Post, assets: Asset[], hooks: PublishHooks = {}): Promise<PublishResult> {
    const video = assets.find((a) => a.kind === "video" && (a.role ?? "primary") === "primary");
    if (post.format !== "reel" || !video) throw new PublisherError("Only a video can be posted to TikTok.", "not_implemented");
    if (!/^https:\/\//.test(video.storage_url)) throw new PublisherError("The video has no https address to read it from.", "missing_config");
    const options = post.tiktok;
    if (!options) throw new PublisherError("This post has no TikTok choices saved (who can see it). Unschedule it and schedule it again.", "missing_config");

    try {
      const { conn, value: creator } = await this.withToken(post.brand_id, (t) => fetchCreatorInfo(this.http, t));
      const token = conn.access_token;
      if (!creator.privacyOptions.includes(options.privacy)) throw new TikTokApiError("privacy_level_option_mismatch", "This TikTok account no longer allows the chosen visibility. Unschedule the post and choose again.");
      const tooLong = tiktokLengthProblem(video.duration_sec, creator.maxSeconds);
      if (tooLong) throw new PublisherError(tooLong, "missing_config");

      const info: TikTokPostInfo = {
        title: post.caption,
        privacy_level: options.privacy,
        disable_comment: creator.commentDisabled || !options.allowComment,
        disable_duet: creator.duetDisabled || !options.allowDuet,
        disable_stitch: creator.stitchDisabled || !options.allowStitch,
        brand_content_toggle: options.brandedContent,
        brand_organic_toggle: options.yourBrand,
        ...(post.thumb_offset_ms != null && post.thumb_offset_ms >= 0 ? { video_cover_timestamp_ms: Math.round(post.thumb_offset_ms) } : {}),
      };

      if (this.verifiedPrefix && video.storage_url.startsWith(this.verifiedPrefix)) {
        const publishId = await this.startPull(token, info, video.storage_url, hooks);
        return { externalId: "", url: "", pending: true, containerId: publishId };
      }

      const size = await videoSizeAt(this.http, video.storage_url);
      if (size > TIKTOK_MAX_VIDEO_BYTES) throw new PublisherError("TikTok takes videos of up to 4 GB.", "missing_config");
      const { chunkSize, ranges } = chunkPlan(size);
      const source: TikTokSource = { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: ranges.length };
      const { publishId, uploadUrl } = await initVideoPost(this.http, token, info, source);
      await hooks.onContainer?.(publishId);
      const contentType = video.mime_type && VIDEO_TYPES.includes(video.mime_type) ? video.mime_type : "video/mp4";
      await uploadVideo(this.http, { sourceUrl: video.storage_url, uploadUrl: uploadUrl!, size, contentType, ranges });
      return { externalId: "", url: "", pending: true, containerId: publishId };
    } catch (err) {
      throw asPublisherError(err);
    }
  }

  async checkPublish(brandId: string, publishId: string): Promise<PublishCheck> {
    try {
      const { conn, value: s } = await this.withToken(brandId, (token) => fetchPostStatus(this.http, token, publishId));
      if (s.status === "PUBLISH_COMPLETE") {
        const username = conn.meta_json?.username;
        const profile = typeof username === "string" && username ? `https://www.tiktok.com/@${username}` : "";
        // Until the post is public and moderated TikTok gives no id: the link is then the account's page.
        return { state: "published", externalId: s.postId ?? "", url: profile && s.postId ? `${profile}/video/${s.postId}` : profile };
      }
      if (s.status === "FAILED") {
        const code = s.failReason ?? "";
        return { state: "failed", reason: FAIL_REASONS[code] ?? `TikTok could not post the video${code ? ` (${code})` : ""}.`, retry: RETRY_REASONS.has(code) };
      }
      return { state: s.status === "PROCESSING_UPLOAD" ? "uploading" : "processing" };
    } catch (err) {
      throw asPublisherError(err);
    }
  }

  /** What the brand's account may post right now (the schedule form shows it, as TikTok requires). */
  async creatorInfo(brandId: string): Promise<TikTokCreator> {
    try {
      return (await this.withToken(brandId, (token) => fetchCreatorInfo(this.http, token))).value;
    } catch (err) {
      throw asPublisherError(err);
    }
  }

  async fetchAnalytics(): Promise<AnalyticsSnapshot> {
    throw new PublisherError("TikTok results are not read yet.", "not_implemented");
  }

  async refreshToken(connection: ChannelConnection): Promise<ChannelConnection> {
    return (await this.load(connection.brand_id, { force: true })) ?? { ...connection, status: "expired" };
  }

  private async connection(brandId: string, opts?: { force?: boolean }): Promise<ChannelConnection> {
    const conn = await this.load(brandId, opts);
    if (!conn || !conn.access_token) throw new PublisherError("This brand has no connected TikTok account.", "missing_config");
    if (conn.status !== "connected") throw new PublisherError(RECONNECT_TIKTOK, "token_expired");
    return conn;
  }

  /** One call with the brand's token; a token TikTok refuses is renewed once (which also marks a dead connection expired). */
  private async withToken<T>(brandId: string, ask: (token: string) => Promise<T>): Promise<{ conn: ChannelConnection; value: T }> {
    const conn = await this.connection(brandId);
    try {
      return { conn, value: await ask(conn.access_token) };
    } catch (err) {
      if (!(err instanceof TikTokApiError) || err.code !== "access_token_invalid") throw err;
      const renewed = await this.connection(brandId, { force: true });
      return { conn: renewed, value: await ask(renewed.access_token) };
    }
  }

  /**
   * Has TikTok pull the video. It starts on its own as soon as it accepts the request, so when the answer or the id is
   * lost nobody can tell whether the video is going up: that ends the post (`unconfirmed`) instead of trying again.
   */
  private async startPull(token: string, info: TikTokPostInfo, url: string, hooks: PublishHooks): Promise<string> {
    try {
      const { publishId } = await initVideoPost(this.http, token, info, { source: "PULL_FROM_URL", video_url: url });
      await hooks.onContainer?.(publishId);
      return publishId;
    } catch (err) {
      const refused = err instanceof TikTokApiError && !/^(http_|internal_error$|no_publish_id$)/.test(err.code);
      throw refused ? err : new PublisherError(TIKTOK_START_UNCONFIRMED, "unconfirmed", err);
    }
  }
}

function asPublisherError(err: unknown): Error {
  if (err instanceof TikTokApiError) return new PublisherError(err.message, isTokenError(err) ? "token_expired" : "api_error", err);
  return err as Error;
}
