/**
 * Meta Graph API Publisher (Instagram Business/Creator + Facebook Pages).
 *
 * SCOPE NOTE — Task 4: This adapter defines the interface, validates env vars,
 * and stubs the network surface. Real publish/analytics/token-refresh land in
 * Task 6. JSDoc on each method documents the planned Graph endpoint sequence
 * per Section 6 Pipeline 5a of the foundation spec.
 *
 * Testability: constructor accepts an optional `httpClient` (fetch-shaped) so
 * tests can inject a stub once real calls land in Task 6.
 */

import {
  PublisherError,
  type Asset,
  type ChannelConnection,
  type AnalyticsSnapshot,
  type Post,
  type PublishResult,
  type Publisher,
} from './types';
import {
  MetaGraphError,
  fetchFacebookPostInsights,
  fetchInstagramPostInsights,
  refreshLongLivedToken,
} from './meta-graph';
import { storyProblem, STORY_MAX_PICTURE_BYTES, STORY_PICTURE_TOO_BIG } from './story-limits';
import { USER_TAG_PROBLEM, isUserTagError, userTagsParam } from './user-tags';

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface MetaPublisherOptions {
  channel: 'instagram' | 'facebook';
  appId?: string;
  appSecret?: string;
  redirectUri?: string;
  httpClient?: FetchLike;
  /** Graph API version. Bump in one place when Meta deprecates. */
  graphVersion?: string;
  /** Looks up the brand's channel connection. Defaults to the database; inject in tests. */
  loadConnection?: ConnectionLoader;
}

export type ConnectionLoader = (
  brandId: string,
  channel: 'instagram' | 'facebook',
) => Promise<ChannelConnection | null>;

const loadConnectionFromDb: ConnectionLoader = async (brandId, channel) => {
  const { db, schema } = await import('@/lib/db');
  const { and, eq } = await import('drizzle-orm');
  const rows = await db
    .select()
    .from(schema.channelConnections)
    .where(
      and(
        eq(schema.channelConnections.brandId, brandId),
        eq(schema.channelConnections.channel, channel),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    brand_id: row.brandId,
    channel: row.channel,
    external_account_id: row.externalAccountId ?? '',
    access_token: row.accessToken,
    refresh_token: row.refreshToken,
    token_expires_at: row.tokenExpiresAt ? row.tokenExpiresAt.toISOString() : null,
    status: row.status,
    meta_json: row.metaJson,
  };
};

export class MetaPublisher implements Publisher {
  readonly channel: 'instagram' | 'facebook';
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly redirectUri: string;
  private readonly http: FetchLike;
  private readonly graphVersion: string;
  private readonly loadConnection: ConnectionLoader;

  constructor(opts: MetaPublisherOptions) {
    this.channel = opts.channel;
    const appId = opts.appId ?? process.env.META_APP_ID;
    const appSecret = opts.appSecret ?? process.env.META_APP_SECRET;
    const redirectUri = opts.redirectUri ?? process.env.META_REDIRECT_URI;
    if (!appId || !appSecret || !redirectUri) {
      throw new PublisherError(
        'Meta Publisher requires META_APP_ID, META_APP_SECRET, and META_REDIRECT_URI to be set in the environment.',
        'missing_config',
      );
    }
    this.appId = appId;
    this.appSecret = appSecret;
    this.redirectUri = redirectUri;
    this.http = opts.httpClient ?? ((globalThis.fetch as unknown) as FetchLike);
    // v27.0: trial Reels (`trial_params`) need a recent Graph version.
    this.graphVersion = opts.graphVersion ?? 'v27.0';
    this.loadConnection = opts.loadConnection ?? loadConnectionFromDb;
  }

  /**
   * Task 4 stub. Real OAuth flow lands in Task 5 (onboarding step 6) and Task 6.
   *
   * Planned Graph endpoints:
   *   - GET https://www.facebook.com/{version}/dialog/oauth
   *       ?client_id={appId}&redirect_uri={redirectUri}
   *       &scope=instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,instagram_manage_insights
   *   - POST /oauth/access_token (exchange code → short-lived token)
   *   - GET  /oauth/access_token?grant_type=fb_exchange_token (→ long-lived ~60d)
   *   - GET  /me/accounts (list FB pages + IG accounts)
   *
   * Returns a stub ChannelConnection with status='error' so callers fail loud
   * if they accidentally use it before Task 6 lands.
   */
  async connect(brandId: string): Promise<ChannelConnection> {
    return {
      brand_id: brandId,
      channel: this.channel,
      external_account_id: '',
      access_token: '',
      refresh_token: null,
      token_expires_at: null,
      status: 'error',
      meta_json: {
        stub: true,
        note: 'OAuth flow lands in Task 5/6. Use this object as a typecheck only.',
      },
    };
  }

  /**
   * Instagram publishing. Every path creates UNPUBLISHED media containers that Instagram fills by fetching our
   * public https URLs, and returns `{ pending: true, containerId }`. The cron pipeline (lib/pipelines/publish.ts)
   * then polls `GET /{container_id}?fields=status_code` and calls `POST /{ig-user-id}/media_publish` with
   * `creation_id` once it reports FINISHED, so nothing is public until that last step.
   *
   * Reel (format='reel'): POST /{ig-user-id}/media with media_type=REELS, video_url, caption, cover_url (a
   * `cover` asset) or thumb_offset, trial_params for trial Reels, and share_to_feed=false for a Reel that stays off
   * the profile grid (Reels tab only; Meta: "When false, it can only appear in the Reels tab"). A normal Reel sends no
   * share_to_feed, exactly as before.
   *
   * Story (format='story'): the same endpoint with media_type=STORIES and video_url; no caption, cover, trial or
   * collaborators. A photo Story (an image asset and no video) sends image_url instead: a JPEG of at most 8 MB.
   * Either kind may mention people with `user_tags` (below); publishing stickers (link, poll, location) is not supported.
   *
   * Collaborators: `collaborators` on the Reel, image and carousel parent container is a JSON array of usernames
   * (form-encoded, e.g. ["a","b"]). It is left out when there are none, and never sent on a carousel's children.
   *
   * People tagged: `user_tags` is a JSON array. A Reel takes [{"username":"a"}] (no position); a single image takes
   * [{"username":"a","x":0.5,"y":0.5}]; a carousel sends them on its first slide's child container (with x and y),
   * not on the parent. A Story takes [{"username":"a"}] (no position). A container Instagram refuses because of a
   * tag fails in plain words.
   *
   * Image (format='image'): POST /{ig-user-id}/media with image_url and caption (no media_type: a plain image
   * container).
   *
   * Carousel (format='carousel'), 2 to 10 images in `slot_index` order:
   *   1. For each image, POST /{ig-user-id}/media with image_url and is_carousel_item=true (no caption).
   *   2. POST /{ig-user-id}/media with media_type=CAROUSEL, children=<child ids, comma-separated> and caption.
   *   The parent container is the one returned. If a child fails, the error names the slide and the parent is
   *   never created, so nothing is published.
   *
   * Hosted-URL route on purpose for video: direct (resumable) upload was rejected by Instagram for videos of
   * about 45 s or longer during testing (Nov 2026).
   *
   * Not implemented yet (throws `not_implemented`): Facebook, and every other format.
   */
  async publish(post: Post, assets: Asset[]): Promise<PublishResult> {
    const supported =
      this.channel === 'instagram' &&
      (post.format === 'reel' || post.format === 'story' || post.format === 'image' || post.format === 'carousel');
    if (!supported) {
      throw new PublisherError(
        `MetaPublisher.publish only supports Instagram Reels, Stories, images and carousels so far (got ${this.channel}/${post.format}).`,
        'not_implemented',
      );
    }
    // Pictures are checked before any network call: a bad slide must not leave child containers behind.
    const pictures = post.format === 'image' || post.format === 'carousel' ? this.pictureAssets(post.format, assets) : [];
    const video =
      assets.find((a) => a.kind === 'video' && (a.role ?? 'primary') === 'primary') ??
      assets.find((a) => a.kind === 'video');
    const storyPicture = post.format === 'story' && !video ? this.storyPicture(assets) : null;
    if (pictures.length === 0 && !storyPicture && !(video && /^https:\/\//.test(video.storage_url))) {
      throw new PublisherError(
        'Reel publish needs a video asset with a public https storage_url.',
        'missing_config',
      );
    }
    const conn = await this.loadConnection(post.brand_id, 'instagram');
    if (!conn || !conn.access_token) {
      throw new PublisherError(
        `No connected Instagram account for brand ${post.brand_id}.`,
        'missing_config',
      );
    }
    const igUserId =
      (conn.meta_json?.igBusinessId as string | undefined) ??
      conn.external_account_id;
    if (!igUserId) {
      throw new PublisherError(
        'Instagram connection has no account id.',
        'missing_config',
      );
    }

    if (post.format === 'image') {
      return this.createContainer(
        igUserId,
        this.withUserTags(
          this.withCollaborators(new URLSearchParams({ image_url: pictures[0].storage_url, caption: post.caption, access_token: conn.access_token }), post),
          post,
          'image',
        ),
        post,
      );
    }
    if (post.format === 'carousel') {
      const children: string[] = [];
      for (const [i, pic] of pictures.entries()) {
        try {
          const childBody = new URLSearchParams({ image_url: pic.storage_url, is_carousel_item: 'true', access_token: conn.access_token });
          // The tags go on the first slide only.
          const child = i === 0
            ? await this.createContainer(igUserId, this.withUserTags(childBody, post, 'image'), post)
            : await this.createContainer(igUserId, childBody);
          children.push(child.containerId!);
        } catch (err) {
          if (err instanceof PublisherError) {
            throw new PublisherError(`Carousel slide ${i + 1} of ${pictures.length} failed: ${err.message}`, err.code, err);
          }
          throw err;
        }
      }
      return this.createContainer(
        igUserId,
        this.withCollaborators(
          new URLSearchParams({
            media_type: 'CAROUSEL',
            children: children.join(','),
            caption: post.caption,
            access_token: conn.access_token,
          }),
          post,
        ),
      );
    }

    // A photo Story: an image container with media_type=STORIES and nothing else.
    if (storyPicture) {
      const story = new URLSearchParams({ media_type: 'STORIES', image_url: storyPicture.storage_url, access_token: conn.access_token });
      return this.createContainer(igUserId, this.withUserTags(story, post, 'story'), post);
    }

    // Past the checks above, a non-picture post has a video with an https url.
    const videoUrl = video?.storage_url ?? '';

    // A Story: a video container with media_type=STORIES. Stories take no caption, cover or trial.
    if (post.format === 'story') {
      const tooLong = storyProblem({ seconds: video?.duration_sec, sizeBytes: video?.size_bytes });
      if (tooLong) throw new PublisherError(tooLong, 'missing_config');
      const story = new URLSearchParams({
        media_type: 'STORIES',
        video_url: videoUrl,
        access_token: conn.access_token,
      });
      return this.createContainer(igUserId, this.withUserTags(story, post, 'story'), post);
    }

    const body = new URLSearchParams({
      media_type: 'REELS',
      video_url: videoUrl,
      caption: post.caption,
      access_token: conn.access_token,
    });
    const cover = assets.find((a) => a.role === 'cover' && a.kind !== 'video');
    if (cover) body.set('cover_url', cover.storage_url);
    else if (post.thumb_offset_ms != null && post.thumb_offset_ms >= 0) body.set('thumb_offset', String(Math.round(post.thumb_offset_ms)));
    // Trial Reels are never on the grid already, so they send no share_to_feed.
    if (post.reels_only && !post.trial) body.set('share_to_feed', 'false');
    if (post.trial) {
      body.set(
        'trial_params',
        JSON.stringify({
          graduation_strategy: post.trial === 'auto' ? 'SS_PERFORMANCE' : 'MANUAL',
        }),
      );
    }

    return this.createContainer(igUserId, this.withUserTags(this.withCollaborators(body, post), post, 'video'), post);
  }

  /** A photo Story's picture, or null when the post has none; a PublisherError for one Instagram would refuse (no network call has been made yet). */
  private storyPicture(assets: Asset[]): Asset | null {
    const pic = assets.find((a) => a.kind === 'image' && (a.role ?? 'primary') === 'primary');
    if (!pic) return null;
    if (!/^https:\/\//.test(pic.storage_url)) throw new PublisherError('The Story picture has no public https storage_url.', 'missing_config');
    if (typeof pic.size_bytes === 'number' && pic.size_bytes > STORY_MAX_PICTURE_BYTES) {
      throw new PublisherError(STORY_PICTURE_TOO_BIG, 'missing_config');
    }
    return pic;
  }

  /** Adds the people tagged to a container body when there are any (never call it for a carousel parent). */
  private withUserTags(body: URLSearchParams, post: Post, media: 'video' | 'image' | 'story'): URLSearchParams {
    const tags = userTagsParam(post.user_tags, media);
    if (tags) body.set('user_tags', tags);
    return body;
  }

  /** Adds the collaborators to a container body when there are any (never call it for a Story or a carousel child). */
  private withCollaborators(body: URLSearchParams, post: Post): URLSearchParams {
    const names = post.collaborators?.filter((n) => n.trim() !== '') ?? [];
    if (names.length > 0) body.set('collaborators', JSON.stringify(names));
    return body;
  }

  /** The images of an image or carousel post in slot order, or a PublisherError (no network call has been made yet). */
  private pictureAssets(format: 'image' | 'carousel', assets: Asset[]): Asset[] {
    const ordered = [...assets].sort((x, y) => (x.slot_index ?? 0) - (y.slot_index ?? 0));
    if (ordered.some((a) => a.kind !== 'image')) {
      throw new PublisherError(`A ${format} post can only hold images, but one attached asset is not an image.`, 'missing_config');
    }
    if (format === 'image' && ordered.length === 0) {
      throw new PublisherError('An image post needs one image asset.', 'missing_config');
    }
    if (format === 'carousel' && (ordered.length < 2 || ordered.length > 10)) {
      throw new PublisherError(`A carousel needs 2 to 10 images (got ${ordered.length}).`, 'missing_config');
    }
    const bad = ordered.findIndex((a) => !/^https:\/\//.test(a.storage_url));
    if (bad >= 0) {
      throw new PublisherError(`Image ${bad + 1} has no public https storage_url.`, 'missing_config');
    }
    // An image post is one picture: extra attached assets are not posted.
    return format === 'image' ? ordered.slice(0, 1) : ordered;
  }

  /** Creates an unpublished media container; the publish cron polls it and calls media_publish. */
  private async createContainer(igUserId: string, body: URLSearchParams, post?: Post): Promise<PublishResult> {
    const res = await this.http(this.graphUrl(`${igUserId}/media`), {
      method: 'POST',
      body,
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string; code?: number; type?: string };
    };
    if (!res.ok || !json.id) {
      const message = json.error?.message ?? `Graph API ${res.status}`;
      const expired = json.error?.code === 190 || json.error?.type === 'OAuthException';
      // A refused tag (private or missing account) is said in plain words, with Instagram's own message after it.
      // When the message does not name the tags, a hint is still added: Instagram's wording for a private account varies.
      const hasTags = !expired && body.has('user_tags') && (post?.user_tags?.length ?? 0) > 0;
      const text = hasTags && isUserTagError(message)
        ? `${USER_TAG_PROBLEM} (Instagram said: ${message})`
        : `Instagram container creation failed: ${message}${hasTags ? ' If it keeps failing, check the tagged people are public accounts, or remove the tags.' : ''}`;
      throw new PublisherError(
        text,
        expired ? 'token_expired' : 'api_error',
      );
    }
    return { externalId: '', url: '', pending: true, containerId: json.id };
  }

  async fetchAnalytics(
    externalId: string,
    connection: ChannelConnection,
  ): Promise<AnalyticsSnapshot> {
    if (!connection.access_token) {
      throw new PublisherError(
        'fetchAnalytics requires a connection with access_token',
        'missing_config',
      );
    }
    try {
      if (this.channel === 'instagram') {
        return await fetchInstagramPostInsights({
          externalPostId: externalId,
          accessToken: connection.access_token,
        });
      }
      return await fetchFacebookPostInsights({
        externalPostId: externalId,
        accessToken: connection.access_token,
      });
    } catch (err) {
      if (err instanceof MetaGraphError) {
        if (err.code === 'oauth_exception') {
          throw new PublisherError(err.message, 'token_expired', err);
        }
        throw new PublisherError(err.message, 'api_error', err);
      }
      throw err;
    }
  }

  /**
   * Task 4 stub. Real implementation lands in Task 6.
   *
   * Planned Graph endpoint:
   *   GET /oauth/access_token
   *     ?grant_type=fb_exchange_token&client_id={appId}
   *     &client_secret={appSecret}&fb_exchange_token={current_access_token}
   *
   * Long-lived tokens are ~60d. Refresh proactively when token_expires_at is
   * within 7 days. On 401 / OAuthException, mark connection 'expired' and
   * surface in system_alerts (Pipeline 5a token-expiry handling).
   */
  async refreshToken(
    connection: ChannelConnection,
  ): Promise<ChannelConnection> {
    if (!connection.access_token) {
      throw new PublisherError(
        'refreshToken requires a connection with access_token',
        'missing_config',
      );
    }
    try {
      const refreshed = await refreshLongLivedToken({
        appId: this.appId,
        appSecret: this.appSecret,
        currentAccessToken: connection.access_token,
      });
      return {
        ...connection,
        access_token: refreshed.accessToken,
        token_expires_at: refreshed.expiresAt
          ? refreshed.expiresAt.toISOString()
          : null,
        status: 'connected',
      };
    } catch (err) {
      if (err instanceof MetaGraphError && err.code === 'oauth_exception') {
        return { ...connection, status: 'expired' };
      }
      if (err instanceof MetaGraphError) {
        throw new PublisherError(err.message, 'api_error', err);
      }
      throw err;
    }
  }

  /** Exposed for Task 6 — base URL for all Graph calls. */
  protected graphUrl(path: string): string {
    return `https://graph.facebook.com/${this.graphVersion}/${path.replace(/^\//, '')}`;
  }

  /** Wired but unused in Task 4 — keeps the http injection point honest. */
  protected getHttp(): FetchLike {
    return this.http;
  }

  /** Wired but unused in Task 4 — exercised by Task 6. */
  protected getAppCreds(): { appId: string; appSecret: string; redirectUri: string } {
    return { appId: this.appId, appSecret: this.appSecret, redirectUri: this.redirectUri };
  }
}
