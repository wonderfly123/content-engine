/**
 * How a scheduled or published post reads at a glance on the Calendar and the Scheduled page: where it goes (the same
 * marks as the Plan page), its name, its time, the status worth showing, and the posts grouped by day and lane.
 * Pure and safe for the browser.
 */
import type { Lane, PlaceMark } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** The parts of a post the views read (a calendar post and a ScheduledPost both fit). */
export interface PostLike {
  id: string;
  format: string;
  status: string;
  scheduledFor: string;
  caption?: string | null;
  metaJson?: Record<string, unknown> | null;
}

/** The parts of the reel cut behind a post the views read. */
export type PostCut = Pick<ReelCutView, "title" | "kind" | "trial" | "placement" | "caption" | "collaborators" | "userTags" | "approval">;

const meta = (post: Pick<PostLike, "metaJson">): Record<string, unknown> => post.metaJson ?? {};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

/** Where the post goes, as one of the Plan page's marks. The cut's own record wins; else the draft's format and meta. */
export function postMark(post: Pick<PostLike, "format" | "metaJson">, cut?: Pick<PostCut, "kind" | "trial" | "placement"> | null): PlaceMark {
  if (meta(post).tiktok) return "tiktok";
  if (cut) {
    // A photo Story is a picture too, so the Story check comes first.
    if (cut.placement === "story") return "story";
    if (cut.kind === "carousel" || cut.kind === "image") return "carousel";
    if (cut.trial) return "trial";
    return cut.placement === "reels-only" ? "reels" : "grid";
  }
  if (post.format === "story") return "story";
  if (post.format === "carousel" || post.format === "image" || post.format === "post") return "carousel";
  const m = meta(post);
  if (m.trialReel) return "trial";
  return m.reelsOnly === true ? "reels" : "grid";
}

/** The Plan page's lane for a mark: trial Reels in Trial, everything else in Feed. */
export const laneOfMark = (mark: PlaceMark): Lane => (mark === "trial" ? "trial" : "feed");

/** The first `words` words of the caption's first line, with an ellipsis when cut short; "" for no caption. */
export function captionStart(caption: string | null | undefined, words = 6): string {
  const line = (caption ?? "").trim().split("\n")[0]?.trim() ?? "";
  const parts = line.split(/\s+/).filter(Boolean);
  if (parts.length <= words) return parts.join(" ");
  return `${parts.slice(0, words).join(" ")}…`;
}

const UNTITLED: Record<PlaceMark, string> = { grid: "Reel", reels: "Reel", trial: "Trial Reel", carousel: "Picture post", story: "Story", tiktok: "TikTok video" };

/** The post's name: the cut's title, else the draft's title, else the start of the caption, else what it is. */
export function postName(post: Pick<PostLike, "format" | "caption" | "metaJson">, cut?: PostCut | null): string {
  const title = cut?.title?.trim() || (typeof meta(post).title === "string" ? (meta(post).title as string).trim() : "");
  if (title) return title;
  const start = captionStart(cut?.caption ?? post.caption);
  return start || UNTITLED[postMark(post, cut)];
}

/** The post's caption: the cut's when there is one (it is what goes out), else the draft's. */
export const postCaption = (post: Pick<PostLike, "caption">, cut?: Pick<PostCut, "caption"> | null): string => (cut?.caption ?? post.caption ?? "").trim();

/** The collaborators invited on the post. */
export function postCollaborators(post: Pick<PostLike, "metaJson">, cut?: Pick<PostCut, "approval" | "collaborators"> | null): string[] {
  const fromCut = cut?.approval?.collaborators ?? cut?.collaborators;
  return fromCut?.length ? [...fromCut] : strings(meta(post).collaborators);
}

/** The people tagged on the post. */
export function postTags(post: Pick<PostLike, "metaJson">, cut?: Pick<PostCut, "approval" | "userTags"> | null): string[] {
  const fromCut = cut?.approval?.userTags ?? cut?.userTags;
  return fromCut?.length ? [...fromCut] : strings(meta(post).userTags);
}

/** A status worth a mark on a tile. An ordinary queued post gets none. */
export type StatusMark = "failed" | "publishing" | "published";
export function statusMark(status: string): StatusMark | null {
  return status === "failed" || status === "publishing" || status === "published" ? status : null;
}

/** The cut behind each post, by post id: a cut that is scheduled or posted and names the post. */
export function cutsByPost<T extends Pick<ReelCutView, "postId" | "stage">>(cuts: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const c of cuts) if (c.postId && (c.stage === "scheduled" || c.stage === "posted")) out.set(c.postId, c);
  return out;
}

/** The viewer's local day of an instant, as YYYY-MM-DD. */
export function localDayOf(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A short time: "9am", "5:30pm". */
export function shortTime(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const h = d.getHours();
  const m = d.getMinutes();
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
}

const byTime = <T extends Pick<PostLike, "scheduledFor" | "id">>(a: T, b: T) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor) || a.id.localeCompare(b.id);

/** The posts of each local day, by time. */
export function postsByDay<T extends Pick<PostLike, "scheduledFor" | "id">>(posts: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const p of posts) {
    const key = localDayOf(p.scheduledFor);
    const day = out.get(key) ?? [];
    day.push(p);
    out.set(key, day);
  }
  for (const day of out.values()) day.sort(byTime);
  return out;
}

/** The posts of each local day in each lane (Feed, Trial), by time: the Scheduled page's timeline. */
export function postLanes<T extends { post: Pick<PostLike, "scheduledFor" | "id">; mark: PlaceMark }>(items: readonly T[]): Map<string, Record<Lane, T[]>> {
  const out = new Map<string, Record<Lane, T[]>>();
  for (const it of items) {
    const key = localDayOf(it.post.scheduledFor);
    const day = out.get(key) ?? { feed: [], trial: [] };
    day[laneOfMark(it.mark)].push(it);
    out.set(key, day);
  }
  for (const day of out.values()) for (const lane of ["feed", "trial"] as const) day[lane].sort((a, b) => byTime(a.post, b.post));
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The Calendar's header line: "105 scheduled · through Feb 5". The year shows only when the last post is more than a
 * year out. Nothing scheduled: "Nothing scheduled".
 */
export function scheduledSummary(total: number, last: string | null | undefined, now: Date = new Date()): string {
  if (total <= 0) return "Nothing scheduled";
  const d = last ? new Date(last) : null;
  if (!d || Number.isNaN(d.getTime())) return `${total} scheduled`;
  const far = d.getTime() - now.getTime() > 365 * 86_400_000;
  return `${total} scheduled · through ${MONTHS[d.getMonth()]} ${d.getDate()}${far ? `, ${d.getFullYear()}` : ""}`;
}
