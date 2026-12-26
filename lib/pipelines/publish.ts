/**
 * Pipeline 5a — Publish (cron sweep, every 5 minutes). Section 6 of the spec.
 *
 * For each due post:
 *   - `queued` → call publisher.publish → either `published` (immediate) or
 *     `publishing` with `external_container_id` (long-running IG Reel).
 *   - `publishing` w/ container → poll Meta container status; finalize when
 *     FINISHED, mark failed when ERROR, leave alone when IN_PROGRESS.
 *   - Failures bump `publish_attempts`. After 3 attempts → terminal-failed.
 *     The jobs-retry cron re-queues failed posts with exponential backoff
 *     (1min / 5min / 30min from `last_error_at`) via `requeueFailedPosts`.
 *   - The failure that uses up the last attempt (it will not be retried) also
 *     emails the owner (`postFailedEmail` + `sendAlertEmail`). The email is
 *     best effort: it never blocks or undoes marking the post failed.
 *
 * TikTok posts take the same steps, but TikTok finishes the post itself: what a
 * `publishing` one does next is decided in ./publish-tiktok.ts.
 *
 * CONCERN (flagged in report):
 *   The `Publisher` interface (Task 4) does not expose `pollContainer`. To
 *   honour the "never block in cron" rule for IG Reel encoding we need to
 *   poll Meta's `/{container_id}?fields=status_code` directly. We implement
 *   a dedicated `pollIgContainer` helper here that calls Graph API via fetch
 *   using the channel_connection token. This is a one-off bypass of the
 *   adapter pattern, scoped to container polling only. Follow-up: extend
 *   `Publisher` with `pollContainer(connection, containerId)` and remove
 *   this helper.
 */

import { and, eq, inArray, lte, lt, ne, sql, type SQL } from "drizzle-orm";
import { db as defaultDb, schema } from "@/lib/db";
import {
  getPublisher,
  PublisherError,
  type Publisher,
  type PublishResult,
  type SupportedChannel,
  type Asset as PubAsset,
  type Post as PubPost,
} from "@/lib/publishing";
import {
  PUBLISH_MAX_ATTEMPTS,
  PUBLISH_RETRY_DELAYS_SECONDS,
  assertPostTransition,
} from "./state";
import { checkCollaborators } from "@/lib/publishing/collaborators";
import { tiktokOptionsOf, type TikTokPostOptions } from "@/lib/publishing/tiktok-options";
import { userTagsOf } from "@/lib/publishing/user-tags";
import { nextTikTokStep, TIKTOK_CHECK_LIMIT, TIKTOK_SEND_LIMIT, TIKTOK_START_BUDGET_MS } from "./publish-tiktok";
import { recordEvent } from "./events";
import { closeThreadsForPost } from "@/lib/conversations/store";
import { resolveStorageUrl } from "@/lib/storage/r2";
import { notifyPostPublished } from "./published-hooks";
import { sendAlertEmail } from "@/lib/mail/alert-mail";
import { postFailedEmail } from "./post-failed-mail";

export type DbOrTx = typeof defaultDb;

/**
 * IG container status fetcher. Either the live Graph API (default) or an
 * injected stub for tests. Returning the raw `status_code` from Meta keeps
 * the caller honest about the three-state response.
 */
export type ContainerPoller = (args: {
  containerId: string;
  accessToken: string;
  graphVersion?: string;
}) => Promise<"FINISHED" | "IN_PROGRESS" | "ERROR" | "EXPIRED">;

export type ContainerPublisher = (args: {
  containerId: string;
  igUserId: string;
  accessToken: string;
  graphVersion?: string;
}) => Promise<{ mediaId: string; permalink?: string }>;

export interface PublishDueDeps {
  db?: DbOrTx;
  getPublisherFor?: (
    channel: SupportedChannel,
  ) => Publisher;
  pollContainer?: ContainerPoller;
  publishContainer?: ContainerPublisher;
  now?: () => Date;
  /** Sends the final-failure email; defaults to `sendAlertEmail`. Tests inject a stub. */
  sendAlert?: typeof sendAlertEmail;
  /** Max Instagram and Facebook posts processed per sweep (TikTok has its own limits, ./publish-tiktok.ts). */
  limit?: number;
}

export interface PublishDueResult {
  processed: number;
  published: number;
  pending: number;
  failed: number;
}

/**
 * Main cron entrypoint. Picks up to `limit` due posts and advances each one
 * state machine step. Never blocks waiting for a container — pending IG
 * Reels are left in `publishing` and re-checked next cycle.
 */
export async function publishDuePosts(
  deps: PublishDueDeps = {},
): Promise<PublishDueResult> {
  const db = deps.db ?? defaultDb;
  const limit = deps.limit ?? 20;
  const now = deps.now ?? (() => new Date());

  const dueWhere = (statuses: PostRow["status"][], channel: SQL) =>
    and(inArray(schema.posts.status, statuses), lte(schema.posts.scheduledFor, now()), channel);
  const take = (where: SQL | undefined, n: number) =>
    db.select().from(schema.posts).where(where).orderBy(schema.posts.scheduledFor).limit(n);
  const totals: PublishDueResult = { processed: 0, published: 0, pending: 0, failed: 0 };
  const sweep = async (due: PostRow[], stopAt = Infinity) => {
    for (const post of due) {
      if (Date.now() >= stopAt) break;
      totals.processed++;
      totals[await advancePost(post, deps, now())]++;
    }
  };

  // Instagram and Facebook first: a TikTok post never takes one of their places or makes them wait.
  const startedAt = Date.now();
  const isTikTok = (p: PostRow) => p.channel === "tiktok";
  const meta = await take(dueWhere(["queued", "publishing"], ne(schema.posts.channel, "tiktok")), limit);
  await sweep(meta.filter((p) => !isTikTok(p)));

  const tiktok = eq(schema.posts.channel, "tiktok");
  const stopAt = startedAt + TIKTOK_START_BUDGET_MS;
  const waiting = await take(dueWhere(["publishing"], tiktok), TIKTOK_CHECK_LIMIT);
  await sweep(waiting.filter((p) => isTikTok(p) && p.status === "publishing"), stopAt);
  const toSend = await take(dueWhere(["queued"], tiktok), TIKTOK_SEND_LIMIT);
  await sweep(toSend.filter((p) => isTikTok(p) && p.status === "queued"), stopAt);

  return totals;
}

type PostRow = typeof schema.posts.$inferSelect;
type StepResult = "published" | "pending" | "failed";

/** Takes one due post a step further. Never throws. */
async function advancePost(listed: PostRow, deps: PublishDueDeps, now: Date): Promise<StepResult> {
  const db = deps.db ?? defaultDb;
  // The posts before this one can take minutes: it may have been taken by another sweep, moved or cancelled since.
  let post: PostRow | undefined;
  try {
    const rows = await db.select().from(schema.posts).where(eq(schema.posts.id, listed.id));
    post = rows.find((r) => r.id === listed.id);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[publish] post=${listed.id} brand=${listed.brandId} could not be read again: ${(err as Error).message}`);
    return "pending";
  }
  if (!post || post.status !== listed.status || post.scheduledFor > now) return "pending";

  const wasPublishing = post.status === "publishing";
  /** Set once the post is handed to the publisher: from then on the platform may have it. */
  const handed = { over: false };
  try {
    if (!wasPublishing) return await publishQueuedPost(post, deps, handed);
    if (post.channel === "tiktok") return await advanceTikTokPost(post, deps);
    if (!post.externalContainerId) {
      // Stuck without a container id — treat as a soft failure.
      await markPostFailed(post, "publishing without external_container_id", deps);
      return "failed";
    }
    return await finalizePublishingPost(post, deps);
  } catch (err) {
    // TikTok posts a video by itself, so an error here (a database write) says nothing about the post. Marking it
    // failed would send the video again; it stays as it is and the next sweep asks TikTok.
    if (post.channel === "tiktok" && (wasPublishing || handed.over)) {
      // eslint-disable-next-line no-console
      console.error(`[publish] tiktok post=${post.id} brand=${post.brandId} left for the status check: ${(err as Error).message}`);
      return "pending";
    }
    // Recording the failure can itself fail (a database write for this post).
    // That must not stop the posts after it, which may be other brands'.
    try {
      await markPostFailed(post, (err as Error).message, deps);
    } catch (markErr) {
      // eslint-disable-next-line no-console
      console.error(
        `[publish] post=${post.id} brand=${post.brandId} could not be marked failed: ${(markErr as Error).message}`,
      );
    }
    return "failed";
  }
}

async function publishQueuedPost(
  post: PostRow,
  deps: PublishDueDeps,
  handed: { over: boolean },
): Promise<StepResult> {
  const db = deps.db ?? defaultDb;
  const getPub = deps.getPublisherFor ?? getPublisher;

  // queued → publishing. Only one sweep may take the post: another one can overlap while videos upload.
  // A TikTok post's id from an earlier try is dropped, so it is never asked about again.
  assertPostTransition(post.status, "publishing");
  const claimed = await db
    .update(schema.posts)
    .set({ status: "publishing", updatedAt: new Date(), ...(post.channel === "tiktok" ? { externalContainerId: null } : {}) })
    .where(and(eq(schema.posts.id, post.id), eq(schema.posts.status, "queued")))
    .returning({ id: schema.posts.id });
  if (claimed.length === 0) return "pending";
  await recordEvent(
    {
      entityType: "post",
      entityId: post.id,
      brandId: post.brandId,
      fromStatus: "queued",
      toStatus: "publishing",
    },
    db,
  );

  if (post.channel !== "instagram" && post.channel !== "facebook" && post.channel !== "tiktok") {
    await markPostFailed(
      post,
      `unsupported channel ${post.channel}`,
      deps,
    );
    return "failed";
  }

  const publisher = getPub(post.channel);

  // Build adapter-shaped Post + Assets from the draft.
  const draft = await loadDraftWithAssets(db, post.draftId);
  // Saved collaborators that are no longer valid fail the post with the reason, rather than posting without them.
  if (draft.collaboratorsProblem) {
    await markPostFailed(post, draft.collaboratorsProblem, deps);
    return "failed";
  }
  if (draft.userTagsProblem) {
    await markPostFailed(post, draft.userTagsProblem, deps);
    return "failed";
  }
  const pubPost: PubPost = {
    id: post.id,
    brand_id: post.brandId,
    channel: post.channel,
    format: draft.format,
    caption: draft.caption,
    scheduled_for: post.scheduledFor.toISOString(),
    external_container_id: post.externalContainerId,
    trial: draft.trial,
    reels_only: draft.reelsOnly,
    collaborators: draft.collaborators,
    user_tags: draft.userTags,
    thumb_offset_ms: draft.thumbOffsetMs,
    tiktok: draft.tiktok,
  };
  const pubAssets: PubAsset[] = draft.assets.map((a) => ({
    id: a.id,
    brand_id: a.brandId,
    kind: a.kind,
    // Cloud-editor cuts live on private R2 (r2://<key>): a fresh presigned link is made here.
    storage_url: resolveStorageUrl(a.storageUrl),
    thumbnail_url: a.thumbnailUrl,
    mime_type: a.mimeType ?? undefined,
    width: a.width ?? undefined,
    height: a.height ?? undefined,
    duration_sec: a.durationSec ?? undefined,
    size_bytes: a.sizeBytes ?? undefined,
    slot_index: a.slotIndex,
    role: a.role,
  }));

  let savedId: string | null = null;
  const saveContainer = async (containerId: string): Promise<void> => {
    await db
      .update(schema.posts)
      .set({ externalContainerId: containerId, updatedAt: new Date() })
      .where(eq(schema.posts.id, post.id));
    savedId = containerId;
  };

  let result: PublishResult;
  handed.over = true;
  try {
    result = await publisher.publish(pubPost, pubAssets, { onContainer: saveContainer });
  } catch (err) {
    // The platform has this post under a saved id: only it can say whether the video arrived.
    if (savedId !== null) throw err;
    await markPostFailed(post, (err as Error).message, deps, err instanceof PublisherError && err.code === "unconfirmed");
    return "failed";
  }

  if (result.pending && result.containerId) {
    if (savedId !== result.containerId) await saveContainer(result.containerId);
    await recordEvent(
      {
        entityType: "post",
        entityId: post.id,
        brandId: post.brandId,
        toStatus: "publishing",
        note: `container=${result.containerId}`,
      },
      db,
    );
    return "pending";
  }

  await markPostPublished(post, result.externalId, result.url, deps);
  return "published";
}

async function advanceTikTokPost(
  post: PostRow,
  deps: PublishDueDeps,
): Promise<"published" | "pending" | "failed"> {
  const getPub = deps.getPublisherFor ?? getPublisher;
  const step = await nextTikTokStep(post, () => getPub("tiktok"), (deps.now ?? (() => new Date()))());
  if (step.kind === "published") await markPostPublished(post, step.externalId, step.url, deps);
  else if (step.kind === "failed") await markPostFailed(post, step.reason, deps, !step.retry);
  return step.kind;
}

async function finalizePublishingPost(
  post: PostRow,
  deps: PublishDueDeps,
): Promise<"published" | "pending" | "failed"> {
  const db = deps.db ?? defaultDb;
  const poll = deps.pollContainer ?? defaultPollContainer;
  const pub = deps.publishContainer ?? defaultPublishContainer;

  const conn = await db
    .select()
    .from(schema.channelConnections)
    .where(
      and(
        eq(schema.channelConnections.brandId, post.brandId),
        eq(schema.channelConnections.channel, post.channel),
      ),
    )
    .limit(1);
  const channel = conn[0];
  if (!channel) {
    await markPostFailed(
      post,
      `no channel_connection for brand=${post.brandId} channel=${post.channel}`,
      deps,
    );
    return "failed";
  }
  const igUserId =
    channel.metaJson.igBusinessId ?? channel.externalAccountId ?? "";

  const status = await poll({
    containerId: post.externalContainerId!,
    accessToken: channel.accessToken,
  });

  if (status === "IN_PROGRESS") {
    // Leave the row as-is; next cron cycle re-polls.
    return "pending";
  }
  if (status === "ERROR" || status === "EXPIRED") {
    await markPostFailed(
      post,
      `container ${post.externalContainerId} ${status.toLowerCase()}`,
      deps,
    );
    return "failed";
  }

  // FINISHED → media_publish.
  try {
    const published = await pub({
      containerId: post.externalContainerId!,
      igUserId,
      accessToken: channel.accessToken,
    });
    await markPostPublished(
      post,
      published.mediaId,
      published.permalink ?? "",
      deps,
    );
    return "published";
  } catch (err) {
    await markPostFailed(post, (err as Error).message, deps);
    return "failed";
  }
}

async function markPostPublished(
  post: PostRow,
  externalId: string,
  externalUrl: string,
  deps: PublishDueDeps,
): Promise<void> {
  const db = deps.db ?? defaultDb;
  await db
    .update(schema.posts)
    .set({
      status: "published",
      externalPostId: externalId,
      externalUrl,
      publishedAt: new Date(),
      publishError: null,
      updatedAt: new Date(),
    })
    .where(eq(schema.posts.id, post.id));
  await recordEvent(
    {
      entityType: "post",
      entityId: post.id,
      brandId: post.brandId,
      fromStatus: post.status,
      toStatus: "published",
      note: `external_id=${externalId}`,
    },
    db,
  );
  // Who to tell it's live: the conversations that made this post (read before closing them).
  const threads = await db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(eq(schema.conversations.postId, post.id));
  // The conversation that made this post is finished (closed_reason "published").
  await closeThreadsForPost(post.id, db);
  await notifyPostPublished({
    postId: post.id,
    brandId: post.brandId,
    externalUrl,
    conversationIds: threads.map((t) => t.id),
  });
}

async function markPostFailed(
  post: PostRow,
  errorMessage: string,
  deps: PublishDueDeps,
  /** Trying again cannot help (or is not safe): the attempts are used up at once. */
  final = false,
): Promise<void> {
  const db = deps.db ?? defaultDb;
  const tried = post.publishAttempts + 1;
  const attempts = final ? Math.max(tried, PUBLISH_MAX_ATTEMPTS) : tried;
  await db
    .update(schema.posts)
    .set({
      status: "failed",
      publishError: errorMessage,
      publishAttempts: attempts,
      lastErrorAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.posts.id, post.id));
  await recordEvent(
    {
      entityType: "post",
      entityId: post.id,
      brandId: post.brandId,
      fromStatus: post.status,
      toStatus: "failed",
      note: `attempt=${attempts} error=${errorMessage}`,
    },
    db,
  );
  if (attempts >= PUBLISH_MAX_ATTEMPTS) {
    await mailFinalFailure(post, errorMessage, tried, deps);
  }
}

/** Emails the owner that a post failed for the last time. Never throws: a mail problem must not undo the failed mark. */
async function mailFinalFailure(
  post: PostRow,
  errorMessage: string,
  attempts: number,
  deps: PublishDueDeps,
): Promise<void> {
  try {
    const db = deps.db ?? defaultDb;
    const send = deps.sendAlert ?? sendAlertEmail;
    const [brand] = await db
      .select({ name: schema.brands.name })
      .from(schema.brands)
      .where(eq(schema.brands.id, post.brandId))
      .limit(1);
    const [draft] = await db
      .select({ caption: schema.drafts.caption })
      .from(schema.drafts)
      .where(eq(schema.drafts.id, post.draftId))
      .limit(1);
    const mail = postFailedEmail({
      brandName: brand?.name ?? "your brand",
      scheduledFor: post.scheduledFor,
      caption: draft?.caption,
      error: errorMessage,
      attempts,
    });
    await send(mail);
  } catch (err) {
    console.error(`[publish] post=${post.id} final-failure email not sent: ${(err as Error).message}`);
  }
}

interface DraftWithAssets {
  format: typeof schema.drafts.$inferSelect.format;
  caption: string;
  /** Instagram trial Reel mode, from `drafts.meta_json.trialReel`. */
  trial: "manual" | "auto" | null;
  /** A Reel that stays off the profile grid, from `drafts.meta_json.reelsOnly`. */
  reelsOnly: boolean;
  /** Instagram collaborators, from `drafts.meta_json.collaborators`, cleaned. Empty when none. */
  collaborators: string[];
  /** Why the saved collaborators cannot be used (checked again here), in plain words; null when they are fine. */
  collaboratorsProblem: string | null;
  /** Instagram usernames tagged in the post, from `drafts.meta_json.userTags`, cleaned. Empty when none. */
  userTags: string[];
  /** Why the saved tags cannot be used (checked again here), in plain words; null when they are fine. */
  userTagsProblem: string | null;
  /** Cover frame for a Reel with no cover image, from `drafts.meta_json.coverAtMs`. */
  thumbOffsetMs: number | null;
  /** The TikTok choices, from `drafts.meta_json.tiktok`; null when there are none that can be used. */
  tiktok: TikTokPostOptions | null;
  assets: Array<{
    id: string;
    brandId: string;
    kind: "video" | "image" | "audio" | "graphic" | "logo";
    storageUrl: string;
    thumbnailUrl: string | null;
    mimeType: string | null;
    width: number | null;
    height: number | null;
    durationSec: number | null;
    sizeBytes: number | null;
    slotIndex: number;
    role: "primary" | "cover" | "b_roll";
  }>;
}

/** Reads `meta_json.collaborators` (a list of usernames) and checks it again: the clean list, or why it cannot be used. */
function collaboratorsOf(saved: unknown): { collaborators: string[]; collaboratorsProblem: string | null } {
  if (saved === undefined || saved === null) return { collaborators: [], collaboratorsProblem: null };
  if (!Array.isArray(saved) || saved.some((n) => typeof n !== "string")) {
    return { collaborators: [], collaboratorsProblem: "The saved collaborators are not a list of usernames." };
  }
  const checked = checkCollaborators(saved as string[]);
  return checked.ok ? { collaborators: checked.names, collaboratorsProblem: null } : { collaborators: [], collaboratorsProblem: checked.problem };
}

async function loadDraftWithAssets(
  db: DbOrTx,
  draftId: string,
): Promise<DraftWithAssets> {
  const draftRows = await db
    .select({
      format: schema.drafts.format,
      caption: schema.drafts.caption,
      metaJson: schema.drafts.metaJson,
    })
    .from(schema.drafts)
    .where(eq(schema.drafts.id, draftId))
    .limit(1);
  const draft = draftRows[0];
  if (!draft) throw new Error(`Draft ${draftId} not found`);

  const assetRows = await db
    .select({
      id: schema.assets.id,
      brandId: schema.assets.brandId,
      kind: schema.assets.kind,
      storageUrl: schema.assets.storageUrl,
      thumbnailUrl: schema.assets.thumbnailUrl,
      mimeType: schema.assets.mimeType,
      width: schema.assets.width,
      height: schema.assets.height,
      durationSec: schema.assets.durationSec,
      sizeBytes: schema.assets.sizeBytes,
      slotIndex: schema.draftAssets.slotIndex,
      role: schema.draftAssets.role,
    })
    .from(schema.draftAssets)
    .innerJoin(
      schema.assets,
      eq(schema.draftAssets.assetId, schema.assets.id),
    )
    .where(eq(schema.draftAssets.draftId, draftId));

  return {
    format: draft.format,
    caption: draft.caption,
    trial:
      draft.metaJson?.trialReel === 'manual' || draft.metaJson?.trialReel === 'auto'
        ? draft.metaJson.trialReel
        : null,
    reelsOnly: draft.metaJson?.reelsOnly === true,
    ...collaboratorsOf(draft.metaJson?.collaborators),
    ...userTagsOf(draft.metaJson?.userTags),
    thumbOffsetMs:
      typeof draft.metaJson?.coverAtMs === "number" && Number.isFinite(draft.metaJson.coverAtMs)
        ? draft.metaJson.coverAtMs
        : null,
    tiktok: tiktokOptionsOf(draft.metaJson?.tiktok),
    assets: assetRows.map((r) => ({ ...r })),
  };
}

/**
 * Re-queue failed posts whose backoff window has elapsed. Driven by the
 * `/api/cron/jobs-retry` handler. Posts that have exceeded
 * `PUBLISH_MAX_ATTEMPTS` are left terminal-failed and surfaced in alerts.
 */
export async function requeueFailedPosts(
  deps: PublishDueDeps = {},
): Promise<{ requeued: number }> {
  const db = deps.db ?? defaultDb;
  const now = deps.now ?? (() => new Date());

  const rows = await db
    .select()
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.status, "failed"),
        lt(schema.posts.publishAttempts, PUBLISH_MAX_ATTEMPTS),
      ),
    );

  let requeued = 0;
  for (const post of rows) {
    if (!post.lastErrorAt) continue;
    // Belt + suspenders: the SQL filter already caps this, but enforce in JS
    // too so the cron is correct even if the row mutation pattern changes.
    if (post.publishAttempts >= PUBLISH_MAX_ATTEMPTS) continue;
    // attempts==1 → 60s, 2 → 300s, 3 → 1800s.
    const delaySec =
      PUBLISH_RETRY_DELAYS_SECONDS[
        Math.min(
          post.publishAttempts - 1,
          PUBLISH_RETRY_DELAYS_SECONDS.length - 1,
        )
      ] ?? 60;
    const eligibleAt = new Date(post.lastErrorAt.getTime() + delaySec * 1000);
    if (eligibleAt > now()) continue;
    // One post's failed write must not stop the posts after it (other brands').
    try {
      await db
        .update(schema.posts)
        .set({ status: "queued", updatedAt: new Date() })
        .where(eq(schema.posts.id, post.id));
      await recordEvent(
        {
          entityType: "post",
          entityId: post.id,
          brandId: post.brandId,
          fromStatus: "failed",
          toStatus: "queued",
          note: `retry after ${delaySec}s backoff`,
        },
        db,
      );
      requeued++;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[publish] requeue post=${post.id} brand=${post.brandId} failed: ${(err as Error).message}`,
      );
    }
  }

  return { requeued };
}

// ---------------------------------------------------------------------------
// Default Meta Graph callers (bypass — see file header CONCERN note)
// ---------------------------------------------------------------------------

const defaultPollContainer: ContainerPoller = async ({
  containerId,
  accessToken,
  graphVersion = "v27.0",
}) => {
  const url = `https://graph.facebook.com/${graphVersion}/${containerId}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`pollContainer ${containerId}: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { status_code?: string };
  const code = body.status_code ?? "IN_PROGRESS";
  if (
    code === "FINISHED" ||
    code === "IN_PROGRESS" ||
    code === "ERROR" ||
    code === "EXPIRED"
  ) {
    return code;
  }
  return "IN_PROGRESS";
};

const defaultPublishContainer: ContainerPublisher = async ({
  containerId,
  igUserId,
  accessToken,
  graphVersion = "v27.0",
}) => {
  const url = `https://graph.facebook.com/${graphVersion}/${igUserId}/media_publish`;
  const params = new URLSearchParams({
    creation_id: containerId,
    access_token: accessToken,
  });
  const res = await fetch(url, {
    method: "POST",
    body: params,
  });
  if (!res.ok) {
    throw new Error(`media_publish ${containerId}: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { id?: string; permalink?: string };
  if (!body.id) {
    throw new Error(`media_publish ${containerId}: no media id in response`);
  }
  // media_publish returns only the id; fetch the permalink so the calendar can link to the post.
  let permalink = body.permalink;
  if (!permalink) {
    try {
      const info = await fetch(
        `https://graph.facebook.com/${graphVersion}/${body.id}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
      );
      if (info.ok) {
        permalink = ((await info.json()) as { permalink?: string }).permalink;
      }
    } catch {
      // The post is live either way; a missing link is not a publish failure.
    }
  }
  return { mediaId: body.id, permalink };
};

export const __internals = { sql };
