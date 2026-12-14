/**
 * Pure helpers for the Organic social page: the light metrics row and the content pipeline board.
 * Everything here is built from data Content Engine already loads (the topline analytics route, the reel
 * review manifests behind /instagram/[stage], and the posts behind /calendar); nothing is invented.
 */
import type { ToplineMetrics } from "@/components/analytics/topline-cards";
import { cutsByPost } from "@/lib/calendar/post-view";
import { finishingInBackground, inFirstReview, sentBack } from "@/lib/reels/review-lists";
import { isPictureKind, type ReelCutView } from "@/lib/reels/stores/types";

export interface PipelineCard {
  id: string;
  title: string;
  detail: string;
  /** The existing page that item lives on. */
  href: string;
  tone?: "default" | "warning" | "danger";
  /** A reel cut card: the cut itself, so the board can open it in the cut drawer. A post card also carries the cut it came from, for its thumbnail only. */
  cut?: ReelCutView;
  /** Scheduled and Published posts only: the post's id. The board opens the post drawer (`?post=`) instead of following `href`. */
  postId?: string;
  /** Reel cuts only: the video's length or the picture count ("30s", "5 slides"). */
  length?: string;
  /** Reel cuts only: the planned posting date (YYYY-MM-DD) when the cut has a plan. */
  plannedDate?: string;
}

export interface PipelineColumn {
  key: "review" | "claude" | "final" | "scheduled" | "published";
  label: string;
  hint: string;
  /** The existing page the column header links to. */
  href: string;
  cards: PipelineCard[];
  /** Scheduled and Published only: how many posts there are in all, when `cards` is capped. The header shows this, not `cards.length`. */
  total?: number;
  /** Final review only: how many of its cuts already have a plan (the Plan tab on that page). */
  planned?: number;
  /** False when the data behind the column could not be read (for example reels on a machine without the review files). */
  available: boolean;
}

/** A post row as /api/posts returns it. */
export interface PipelinePost {
  id: string;
  draftId: string;
  channel: string;
  format: string;
  status: "queued" | "publishing" | "published" | "failed";
  scheduledFor: string;
  publishedAt?: string | null;
  caption?: string | null;
  /** The rest of the row /api/posts returns, which the post drawer reads (where it goes, collaborators, tags). */
  metaJson?: Record<string, unknown> | null;
  externalUrl?: string | null;
}

export interface Metric {
  label: string;
  value: string;
  note?: string;
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString()}`;
const rate = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));

/**
 * The topline numbers that have real data behind them (last 30 days). A number the account cannot report
 * (null) is left out rather than shown as zero. Returns an empty list when there is nothing to show.
 */
export function lightMetrics(t: ToplineMetrics | null | undefined): Metric[] {
  if (!t) return [];
  const out: Metric[] = [];
  const f = t.followers;
  if (f.total != null) out.push({ label: "Followers", value: f.total.toLocaleString() });
  if (f.net != null) {
    out.push({
      label: "Net new followers",
      value: signed(f.net),
      note: f.gained != null && f.lost != null ? `${f.gained.toLocaleString()} gained · ${f.lost.toLocaleString()} lost` : undefined,
    });
  }
  if (t.postsPublished > 0 || t.views > 0) out.push({ label: "Views", value: t.views.toLocaleString() });
  if (t.postsPublished > 0) out.push({ label: "Posts published", value: t.postsPublished.toLocaleString() });
  if (t.sharesPer1kViews != null) out.push({ label: "Shares per 1K views", value: rate(t.sharesPer1kViews) });
  if (t.savesPer1kViews != null) out.push({ label: "Saves per 1K views", value: rate(t.savesPer1kViews) });
  if (t.stayedPast3sPct != null) out.push({ label: "Stayed past 3 sec", value: `${t.stayedPast3sPct.toFixed(0)}%` });
  return out;
}

const shortCaption = (caption: string | null | undefined, fallback: string) => {
  const line = (caption ?? "").trim().split("\n")[0] ?? "";
  if (!line) return fallback;
  return line.length > 60 ? `${line.slice(0, 57)}...` : line;
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const channelName = (c: string) => c.charAt(0).toUpperCase() + c.slice(1);

/** A video's length, or how many pictures a carousel or single picture post has. */
const size = (cut: ReelCutView): string => {
  if (!isPictureKind(cut.kind)) return `${cut.seconds}s`;
  const n = cut.slides?.length ?? 0;
  return n === 1 ? "1 picture" : `${n} slides`;
};

function cutCard(cut: ReelCutView, href: string): PipelineCard {
  const withEditor = cut.stage === "editing";
  const finishing = finishingInBackground(cut);
  return {
    id: `${cut.job}/${cut.id}`,
    title: cut.title,
    detail: `${cut.job} · ${size(cut)}${withEditor ? " · with the editor" : ""}${finishing ? " · finishing your video" : ""}`,
    href,
    cut,
    length: size(cut),
    ...(cut.plan?.date ? { plannedDate: cut.plan.date } : {}),
  };
}

/** Reels in the Claude queue, "Review and edit" and "Final review" (the data behind /instagram/cuts and /instagram/final; plans live on the Final review page's Plan tab). */
export function reelColumns(cuts: ReelCutView[] | null): PipelineColumn[] {
  const available = cuts !== null;
  const all = cuts ?? [];
  const byJob = (a: ReelCutView, b: ReelCutView) => a.job.localeCompare(b.job);
  // Planned cuts first by date then time; unplanned after, keeping their current (job) order (sort is stable).
  const byPlan = (a: ReelCutView, b: ReelCutView) => {
    if (!a.plan?.date || !b.plan?.date) return a.plan?.date ? -1 : b.plan?.date ? 1 : 0;
    return a.plan.date.localeCompare(b.plan.date) || (a.plan.time ?? "").localeCompare(b.plan.time ?? "");
  };
  // A cut being finished goes first (as on the review page); the rest keep the plan order (sort is stable).
  const byFinishing = (a: ReelCutView, b: ReelCutView) => Number(finishingInBackground(b)) - Number(finishingInBackground(a));
  return [
    {
      key: "claude",
      label: "Claude queue",
      hint: "Sent back, Claude is making the changes",
      href: "/instagram/claude",
      available,
      cards: all.filter(sentBack).sort(byJob).map((c) => cutCard(c, "/instagram/claude")),
    },
    {
      key: "review",
      label: "Review and edit",
      hint: "Cuts and posts waiting on you",
      href: "/instagram/cuts",
      available,
      cards: all.filter((c) => inFirstReview(c) && !sentBack(c) && !c.finishing).sort(byJob).map((c) => cutCard(c, "/instagram/cuts")),
    },
    {
      key: "final",
      label: "Final review",
      hint: "Finished posts to approve",
      href: "/instagram/final",
      available,
      planned: all.filter((c) => c.stage === "final_review" && c.plan).length,
      cards: all.filter((c) => c.stage === "final_review" || c.stage === "editing" || finishingInBackground(c)).sort(byJob).sort(byPlan).sort(byFinishing).map((c) => cutCard(c, "/instagram/final")),
    },
  ];
}

/** The true post counts behind the capped lists (the `total` /api/posts returns for each query). */
export interface PostTotals {
  scheduled?: number;
  published?: number;
}

/** Scheduled (queued, publishing, failed) and Published posts (the data behind /calendar). */
export function postColumns(posts: PipelinePost[] | null, totals: PostTotals = {}, cuts: readonly ReelCutView[] = []): PipelineColumn[] {
  const available = posts !== null;
  // The cut each post came from, so its card shows the same thumbnail as in review (as the Calendar does).
  const byPost = cutsByPost(cuts);
  const all = posts ?? [];
  const byTime = (a: PipelinePost, b: PipelinePost) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor);
  const scheduled = all.filter((p) => p.status !== "published").sort(byTime);
  const published = all.filter((p) => p.status === "published").sort((a, b) => -byTime(a, b));
  return [
    {
      key: "scheduled",
      label: "Scheduled",
      hint: "Queued on the calendar",
      href: "/calendar",
      available,
      total: totals.scheduled,
      cards: scheduled.map((p) => ({
        id: p.id,
        title: shortCaption(p.caption, `${channelName(p.channel)} ${p.format}`),
        detail: `${channelName(p.channel)} · ${when(p.scheduledFor)}${p.status === "failed" ? " · failed" : p.status === "publishing" ? " · publishing" : ""}`,
        href: `/calendar?post=${p.id}`,
        postId: p.id,
        cut: byPost.get(p.id),
        tone: p.status === "failed" ? "danger" : "default",
      })),
    },
    {
      key: "published",
      label: "Published",
      hint: "Last 30 days",
      href: "/calendar",
      available,
      total: totals.published,
      cards: published.map((p) => ({
        id: p.id,
        title: shortCaption(p.caption, `${channelName(p.channel)} ${p.format}`),
        detail: `${channelName(p.channel)} · ${when(p.publishedAt ?? p.scheduledFor)}`,
        href: `/analytics/post/${p.id}`,
        postId: p.id,
        cut: byPost.get(p.id),
      })),
    },
  ];
}

/** The five columns in pipeline order: Claude queue, Review and edit, Final review, Scheduled, Published. `cuts` or `posts` is null when that source could not be read. */
export function buildPipeline(cuts: ReelCutView[] | null, posts: PipelinePost[] | null, totals?: PostTotals): PipelineColumn[] {
  return [...reelColumns(cuts), ...postColumns(posts, totals, cuts ?? [])];
}
