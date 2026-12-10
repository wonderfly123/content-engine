/**
 * Pure helpers for the Organic social page: the light metrics row and the content pipeline board.
 * Everything here is built from data Content Engine already loads (the topline analytics route, the reel
 * review manifests behind /instagram/[stage], and the posts behind /calendar); nothing is invented.
 */
import type { ToplineMetrics } from "@/components/analytics/topline-cards";
import { isPictureKind, type ReelCutView } from "@/lib/reels/stores/types";

export interface PipelineCard {
  id: string;
  title: string;
  detail: string;
  /** The existing page that item lives on. */
  href: string;
  tone?: "default" | "warning" | "danger";
  /** Reel cuts only: the cut itself, so the board can open it in the drawer instead of following `href`. */
  cut?: ReelCutView;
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
  return {
    id: `${cut.job}/${cut.id}`,
    title: cut.title,
    detail: `${cut.job} · ${size(cut)}${withEditor ? " · with the editor" : ""}`,
    href,
    cut,
    length: size(cut),
    ...(cut.plan?.date ? { plannedDate: cut.plan.date } : {}),
  };
}

/** A cut the reviewer sent back from the first review: it is in Claude's queue until the changes are made. */
const isSentBack = (c: ReelCutView) => (c.stage === "cut_review" || c.stage === "voiceover") && Boolean(c.changesRequested);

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
  return [
    {
      key: "claude",
      label: "Claude queue",
      hint: "Sent back, Claude is making the changes",
      href: "/instagram/claude",
      available,
      cards: all.filter(isSentBack).sort(byJob).map((c) => cutCard(c, "/instagram/claude")),
    },
    {
      key: "review",
      label: "Review and edit",
      hint: "Cuts and posts waiting on you",
      href: "/instagram/cuts",
      available,
      cards: all.filter((c) => (c.stage === "cut_review" || c.stage === "voiceover") && !isSentBack(c)).sort(byJob).map((c) => cutCard(c, "/instagram/cuts")),
    },
    {
      key: "final",
      label: "Final review",
      hint: "Finished posts to approve",
      href: "/instagram/final",
      available,
      planned: all.filter((c) => c.stage === "final_review" && c.plan).length,
      cards: all.filter((c) => c.stage === "final_review" || c.stage === "editing").sort(byJob).sort(byPlan).map((c) => cutCard(c, "/instagram/final")),
    },
  ];
}

/** Scheduled (queued, publishing, failed) and Published posts (the data behind /calendar). */
export function postColumns(posts: PipelinePost[] | null): PipelineColumn[] {
  const available = posts !== null;
  const all = posts ?? [];
  const byTime = (a: PipelinePost, b: PipelinePost) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor);
  const scheduled = all.filter((p) => p.status !== "published").sort(byTime);
  const published = all.filter((p) => p.status === "published").sort((a, b) => -byTime(a, b));
  return [
    {
      key: "scheduled",
      label: "Scheduled",
      hint: "Queued on the calendar",
      href: "/instagram/scheduled",
      available,
      cards: scheduled.map((p) => ({
        id: p.id,
        title: shortCaption(p.caption, `${channelName(p.channel)} ${p.format}`),
        detail: `${channelName(p.channel)} · ${when(p.scheduledFor)}${p.status === "failed" ? " · failed" : p.status === "publishing" ? " · publishing" : ""}`,
        href: `/instagram/scheduled?post=${p.id}`,
        tone: p.status === "failed" ? "danger" : "default",
      })),
    },
    {
      key: "published",
      label: "Published",
      hint: "Last 30 days",
      href: "/calendar",
      available,
      cards: published.map((p) => ({
        id: p.id,
        title: shortCaption(p.caption, `${channelName(p.channel)} ${p.format}`),
        detail: `${channelName(p.channel)} · ${when(p.publishedAt ?? p.scheduledFor)}`,
        href: `/analytics/post/${p.id}`,
      })),
    },
  ];
}

/** The five columns in pipeline order: Claude queue, Review and edit, Final review, Scheduled, Published. `cuts` or `posts` is null when that source could not be read. */
export function buildPipeline(cuts: ReelCutView[] | null, posts: PipelinePost[] | null): PipelineColumn[] {
  return [...reelColumns(cuts), ...postColumns(posts)];
}
