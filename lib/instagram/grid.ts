/**
 * Pure helpers for the Scheduled view: which scheduled posts will show on the Instagram profile grid, in what
 * order, and how they sit above the account's real posts. Safe for the browser: no server imports.
 */
import { cutFieldsFor, type ReelMode } from "@/lib/reels/placement";
import { isPictureStory } from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** A scheduled post as /api/posts returns it (the draft's caption, format and meta are joined in). */
export interface ScheduledPost {
  id: string;
  draftId: string;
  status: "queued" | "publishing" | "published" | "failed";
  scheduledFor: string;
  format: string;
  caption?: string | null;
  metaJson?: Record<string, unknown> | null;
}

/** The cut fields that say where a video goes. */
type CutPlacement = Pick<ReelCutView, "trial" | "placement">;

export interface ScheduledItem {
  post: ScheduledPost;
  /** The reel cut that made this post (its `postId` is the post's id); null for a post made another way. */
  cut: ReelCutView | null;
  /** Why it will not appear on the profile grid (plain words), or null when it will. */
  offGrid: string | null;
}

/** A published post of the account, as /api/instagram/grid returns it. */
export interface LiveTile {
  id: string;
  permalink: string;
  imageUrl: string | null;
  timestamp: string;
  mediaType: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  productType: string;
}

/** The account's profile header, as /api/instagram/grid returns it. A field Instagram did not give is left out. */
export interface IgProfile {
  username?: string;
  name?: string;
  biography?: string;
  pictureUrl?: string;
  posts?: number;
  followers?: number;
  following?: number;
}

/** Reads Graph's account fields into an IgProfile, dropping anything missing, empty or of the wrong type. */
export function toIgProfile(raw: Record<string, unknown> | null | undefined): IgProfile {
  const r = raw ?? {};
  const str = (k: string): string | undefined => (typeof r[k] === "string" && (r[k] as string).trim() ? (r[k] as string).trim() : undefined);
  const num = (k: string): number | undefined => (typeof r[k] === "number" && Number.isFinite(r[k]) && (r[k] as number) >= 0 ? (r[k] as number) : undefined);
  const out: IgProfile = {
    username: str("username")?.replace(/^@/, ""),
    name: str("name"),
    biography: str("biography"),
    pictureUrl: str("profile_picture_url"),
    posts: num("media_count"),
    followers: num("followers_count"),
    following: num("follows_count"),
  };
  for (const k of Object.keys(out) as (keyof IgProfile)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** A count the way Instagram's profile shows it: 1,234 below 10,000, then 12.3K, 123K, 1.2M (no trailing ".0"). */
export function formatIgCount(n: number): string {
  if (n < 10_000) return Math.round(n).toLocaleString("en-US");
  const unit = n < 1_000_000 ? { d: 1_000, s: "K" } : n < 1_000_000_000 ? { d: 1_000_000, s: "M" } : { d: 1_000_000_000, s: "B" };
  const v = n / unit.d;
  const shown = v < 100 ? Math.floor(v * 10) / 10 : Math.floor(v);
  return `${shown.toString()}${unit.s}`;
}

export type GridTile =
  | { kind: "scheduled"; key: string; item: ScheduledItem }
  | { kind: "live"; key: string; live: LiveTile };

/** Max live posts shown under the scheduled ones. */
export const LIVE_TILE_CAP = 30;

/**
 * Whether a published post shows on the profile grid. A Story never does, and neither does a Reel Instagram reports
 * as not shared to the feed (kept to the Reels tab, or a trial Reel). A Reel Instagram says nothing about counts as on the grid.
 */
export function showsOnGrid(m: { productType: string; sharedToFeed?: boolean }): boolean {
  if (m.productType === "STORY") return false;
  return !(m.productType === "REELS" && m.sharedToFeed === false);
}

/**
 * Why a post stays off the profile grid: a Story, a Trial Reel (shown to non-followers only) or a Reel kept to the
 * Reels tab. The cut's own record wins; without a cut the draft's meta says the same thing. Null means it is on the grid.
 */
export function offGridReason(post: Pick<ScheduledPost, "format" | "metaJson">, cut?: CutPlacement | null): string | null {
  const meta = post.metaJson ?? {};
  const story = cut ? cut.placement === "story" : post.format === "story";
  if (story) return "Not on the grid (Story)";
  const trial = cut ? Boolean(cut.trial) : Boolean(meta.trialReel);
  if (trial) return "Not on the grid (trial reel)";
  const reelsOnly = cut ? cut.placement === "reels-only" : meta.reelsOnly === true;
  if (reelsOnly) return "Not on the grid (Reels tab only)";
  return null;
}

/** Posts that have not gone out yet, soonest first, each with the cut that made it (matched by the cut's postId). */
export function toScheduledItems(posts: ScheduledPost[], cuts: ReelCutView[]): ScheduledItem[] {
  const byPost = new Map<string, ReelCutView>();
  for (const c of cuts) if (c.postId && c.stage === "scheduled") byPost.set(c.postId, c);
  return posts
    .filter((p) => p.status !== "published")
    .map((post) => {
      const cut = byPost.get(post.id) ?? null;
      return { post, cut, offGrid: offGridReason(post, cut) };
    })
    .sort((a, b) => Date.parse(a.post.scheduledFor) - Date.parse(b.post.scheduledFor) || a.post.id.localeCompare(b.post.id));
}

/**
 * The scheduled items with one more: this cut as it would be once approved (a preview, nothing is saved). Any item
 * already made from this same cut is left out so it is not shown twice. Placed by time and mode like any other.
 * `coverAssetId` is the cover photo chosen on screen (null: the frame at `coverAt`); left out, the cut's own stays.
 */
export function withPendingCut(
  items: ScheduledItem[],
  cut: ReelCutView,
  { when, coverAt, mode, coverAssetId }: { when: string; coverAt: number | null; mode: ReelMode; coverAssetId?: string | null },
): { items: ScheduledItem[]; pending: ScheduledItem } {
  const { trial, placement } = cutFieldsFor(mode);
  const photo = coverAssetId === undefined ? cut.coverAssetId : coverAssetId ?? undefined;
  const pendingCut: ReelCutView = { ...cut, trial, placement: placement ?? undefined, coverAt: coverAt ?? undefined, coverAssetId: photo };
  const post: ScheduledPost = { id: `pending-${cut.ref}`, draftId: "", status: "queued", scheduledFor: new Date(when).toISOString(), format: "reel" };
  const pending: ScheduledItem = { post, cut: pendingCut, offGrid: offGridReason(post, pendingCut) };
  const others = items.filter((i) => i.post.id !== cut.postId && i.cut?.ref !== cut.ref);
  return {
    items: [...others, pending].sort((a, b) => Date.parse(a.post.scheduledFor) - Date.parse(b.post.scheduledFor) || a.post.id.localeCompare(b.post.id)),
    pending,
  };
}

/** The post to show: the one asked for, else the soonest. */
export function pickSelected(items: ScheduledItem[], wanted: string | null | undefined): ScheduledItem | null {
  return items.find((i) => i.post.id === wanted) ?? items[0] ?? null;
}

/**
 * The profile grid, newest first (top-left): scheduled posts that will land on it (latest time first, so the soonest
 * sits just above the live posts), then the account's real posts. Stories never show on a grid; a failed post is not going out.
 */
export function gridTiles(items: ScheduledItem[], live: LiveTile[], cap = LIVE_TILE_CAP): GridTile[] {
  const scheduled = items
    .filter((i) => i.offGrid === null && i.post.status !== "failed")
    .sort((a, b) => Date.parse(b.post.scheduledFor) - Date.parse(a.post.scheduledFor) || b.post.id.localeCompare(a.post.id));
  const published = live
    .filter((m) => m.productType !== "STORY")
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, cap);
  return [
    ...scheduled.map((item): GridTile => ({ kind: "scheduled", key: `s-${item.post.id}`, item })),
    ...published.map((m): GridTile => ({ kind: "live", key: `l-${m.id}`, live: m })),
  ];
}

/** How many empty cells finish the grid: up to `cap` when set, else up to the next full row of three. */
export function padTiles(count: number, cap?: number): number {
  if (cap) return Math.max(0, cap - Math.min(count, cap));
  return (3 - (count % 3)) % 3;
}

/** A caption cut to what Instagram shows before "more": at most `max` characters and two lines. */
export function truncateCaption(caption: string, max = 125): { text: string; truncated: boolean } {
  const trimmed = caption.trim();
  const lines = trimmed.split("\n");
  let text = lines.slice(0, 2).join("\n");
  let truncated = lines.length > 2;
  if (text.length > max) {
    text = text.slice(0, max).replace(/\s+\S*$/, "");
    truncated = true;
  }
  return { text, truncated };
}

/** The post id a planned cut gets in the grid (it has no real post yet). */
export const PLAN_ID_PREFIX = "plan-";
export const planPostId = (ref: string): string => `${PLAN_ID_PREFIX}${ref}`;
/** The cut ref behind a planned grid tile's id, or null for a scheduled post. */
export const refOfPlanId = (id: string): string | null => (id.startsWith(PLAN_ID_PREFIX) ? id.slice(PLAN_ID_PREFIX.length) : null);

/**
 * Planned cuts (Final review with a plan) as scheduled items at their planned time, placed like any other: a carousel
 * or picture post and a Reels-and-grid Reel are on the grid, the rest are not. `instant` turns a plan into its moment.
 */
export function plannedItems(cuts: readonly ReelCutView[], instant: (plan: NonNullable<ReelCutView["plan"]>) => Date): ScheduledItem[] {
  return cuts
    .filter((c) => c.stage === "final_review" && c.plan)
    .map((c) => {
      const plan = c.plan!;
      const picture = c.kind === "carousel" || c.kind === "image";
      const story = isPictureStory(c);
      const { trial, placement } = picture ? { trial: null, placement: story ? ("story" as const) : null } : cutFieldsFor(plan.mode);
      const cut: ReelCutView = { ...c, trial, placement: placement ?? undefined };
      const post: ScheduledPost = { id: planPostId(c.ref), draftId: "", status: "queued", scheduledFor: instant(plan).toISOString(), format: story ? "story" : picture ? (c.kind === "image" ? "image" : "carousel") : "reel" };
      return { post, cut, offGrid: offGridReason(post, cut) };
    });
}

/**
 * The profile grid as it would look at the end of `asOf` (a moment): the scheduled and planned posts due by then, newest
 * first, above the account's real posts. A planned cut that is also scheduled shows once, as scheduled.
 */
export function gridAsOf(scheduled: readonly ScheduledItem[], planned: readonly ScheduledItem[], live: LiveTile[], asOf: Date, cap = LIVE_TILE_CAP): GridTile[] {
  const by = asOf.getTime();
  const scheduledRefs = new Set(scheduled.map((i) => i.cut?.ref).filter(Boolean));
  const due = [...scheduled, ...planned.filter((p) => !scheduledRefs.has(p.cut?.ref))].filter((i) => Date.parse(i.post.scheduledFor) <= by);
  return gridTiles(due, live.filter((m) => Date.parse(m.timestamp) <= by), cap);
}
