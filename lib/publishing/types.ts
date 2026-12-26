/**
 * Publisher adapter types. Section 3 + Pipeline 5a/5b of foundation spec.
 *
 * Locally typed `Post`, `Asset`, `ChannelConnection`, `AnalyticsSnapshot`
 * until Task 2 (DB schemas) lands.
 */

import type { TikTokPostOptions } from './tiktok-options';

export type Channel =
  | 'instagram'
  | 'facebook'
  | 'blog'
  | 'newsletter'
  | 'linkedin'
  | 'tiktok'
  | 'pinterest';

export type Format =
  | 'reel'
  | 'carousel'
  | 'image'
  | 'story'
  | 'post'
  | 'article'
  | 'email'
  | 'pin';

export interface ChannelConnection {
  id?: string;
  brand_id: string;
  channel: Channel;
  external_account_id: string;
  access_token: string;
  refresh_token?: string | null;
  token_expires_at?: string | null;
  status: 'connected' | 'expired' | 'revoked' | 'error';
  meta_json?: Record<string, unknown>;
}

export interface Asset {
  id?: string;
  brand_id: string;
  kind: 'video' | 'image' | 'audio' | 'graphic' | 'logo';
  storage_url: string;
  thumbnail_url?: string | null;
  mime_type?: string;
  width?: number;
  height?: number;
  duration_sec?: number;
  size_bytes?: number;
  slot_index?: number;
  role?: 'primary' | 'cover' | 'b_roll';
}

export interface Post {
  id?: string;
  brand_id: string;
  channel: Channel;
  format: Format;
  caption: string;
  scheduled_for?: string;
  external_container_id?: string | null;
  /**
   * Instagram trial Reel (shown to non-followers only). 'manual' = the owner
   * graduates it in the app; 'auto' = Instagram graduates it on performance.
   */
  trial?: 'manual' | 'auto' | null;
  /** A normal Reel that stays off the profile grid (Instagram `share_to_feed=false`, Reels tab only). Ignored for trial Reels and Stories. */
  reels_only?: boolean;
  /**
   * Instagram usernames invited as collaborators (up to 3, already cleaned). Sent for Reels, single images and the
   * carousel as a whole; never for Stories. Empty or missing means none.
   */
  collaborators?: string[];
  /**
   * Instagram usernames tagged in the post (up to 20, already cleaned): Instagram `user_tags`. Sent for Reels (no
   * position), Stories (mentions, no position), single images and a carousel's first slide (with a position).
   * Empty means none.
   */
  user_tags?: string[];
  /** Reels without a cover image: the frame to use as the cover, in milliseconds (Instagram `thumb_offset`). */
  thumb_offset_ms?: number | null;
  /** TikTok only: who can see it, comments, Duet, Stitch and the promotional labels. A TikTok post without them is refused. */
  tiktok?: TikTokPostOptions | null;
}

export interface AnalyticsSnapshot {
  external_post_id: string;
  pulled_at: string;
  reach?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  watch_time_sec?: number;
  video_views?: number;
  profile_visits?: number;
  follows_from_post?: number;
  raw_json: unknown;
}

export interface PublishResult {
  externalId: string;
  url: string;
  /** Set when the publish is async (e.g. an IG container still processing). */
  pending?: boolean;
  containerId?: string;
}

export interface PublishHooks {
  /** Called with the platform's id for the post as soon as it exists, before the media is sent, so it can be saved first. */
  onContainer?: (containerId: string) => Promise<void>;
}

/** How a post that was handed over is doing (platforms that finish the post themselves, i.e. TikTok). */
export type PublishCheck =
  | { state: 'uploading' | 'processing' }
  | { state: 'published'; externalId: string; url: string }
  /** `retry`: whether trying again can help. Either way nothing was posted. */
  | { state: 'failed'; reason: string; retry: boolean };

export interface Publisher {
  connect(brandId: string): Promise<ChannelConnection>;
  publish(post: Post, assets: Asset[], hooks?: PublishHooks): Promise<PublishResult>;
  /** Only on publishers whose platform finishes the post itself. */
  checkPublish?(brandId: string, containerId: string): Promise<PublishCheck>;
  /**
   * Pull insights for a single published media item. The connection must
   * carry the page-scoped access token (FB Page token also works for IG
   * insights when the IG Business Account is linked to that Page).
   */
  fetchAnalytics(
    externalId: string,
    connection: ChannelConnection,
  ): Promise<AnalyticsSnapshot>;
  refreshToken(connection: ChannelConnection): Promise<ChannelConnection>;
}

export class PublisherError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'not_implemented'
      | 'missing_config'
      | 'token_expired'
      | 'api_error'
      /** The platform may have the post although no id for it was kept: trying again could post it twice. */
      | 'unconfirmed'
      | 'unsupported_channel'
      | 'unknown',
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'PublisherError';
  }
}
