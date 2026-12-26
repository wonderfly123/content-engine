"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { BarChart3, ExternalLink, FileText, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PostSummary, PostTabs } from "@/components/reels/post-tabs";
import { DownloadCut, DownloadPictures } from "@/components/reels/download-cut";
import { Player, cutIds, send } from "@/components/reels/shared";
import { SlideViewer } from "@/components/reels/slide-viewer";
import { isPicture, pictureSubtitle } from "@/components/reels/picture-logic";
import { PlaceIcon, STATUS_LABELS, StatusIcon } from "@/components/organic/place-mark";
import { cn } from "@/lib/utils";
import { localDayOf, postCaption, postCollaborators, postMark, postName, postTags, statusMark, type PostLike } from "@/lib/calendar/post-view";
import { summaryLine, type PostTab } from "@/lib/reels/post-summary";
import type { PlaceMark } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** A post as the panel reads it: the calendar's posts and the Scheduled page's both fit. */
export type PanelPost = PostLike & { draftId: string; externalUrl?: string | null };

const pad = (n: number) => String(n).padStart(2, "0");
const timeOf = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function whereText(mark: PlaceMark, post: PanelPost, cut: ReelCutView | null): string {
  if (mark === "carousel") return (cut ? cut.kind === "image" : post.format === "image") ? "Single picture" : "Carousel";
  return { grid: "Reels and grid", reels: "Reels tab only", trial: "Trial Reel", story: "Story", tiktok: "TikTok" }[mark];
}

/**
 * A scheduled (or published) post in the Plan panel's style: its video or pictures, name, where it goes, date and
 * time (a brand admin can move a queued post), caption, collaborators and tags, and Unschedule for a post made from a
 * reel cut. A post with no cut behind it shows what its draft has.
 */
export function ScheduledPanel({
  post, cut, fallbackThumb, canApprove, onChanged, className,
}: {
  post: PanelPost;
  cut: ReelCutView | null;
  fallbackThumb?: string;
  canApprove: boolean;
  /** After a change here (moved, unscheduled): read the lists again. */
  onChanged: () => void;
  className?: string;
}) {
  const mark = postMark(post, cut);
  const name = postName(post, cut);
  const caption = postCaption(post, cut);
  const collabs = postCollaborators(post, cut);
  const tags = postTags(post, cut);
  const status = statusMark(post.status);
  const queued = post.status === "queued";
  const canMove = canApprove && queued;
  // A TikTok post that failed can go back to Final review too.
  const canUnschedule = canApprove && (queued || (post.status === "failed" && mark === "tiktok"));
  const story = mark === "story";
  const tiktok = mark === "tiktok";
  const id = (n: string) => `post-${n}-${post.id}`;

  const [date, setDate] = useState(localDayOf(post.scheduledFor));
  const [time, setTime] = useState(timeOf(post.scheduledFor));
  useEffect(() => { setDate(localDayOf(post.scheduledFor)); setTime(timeOf(post.scheduledFor)); }, [post.scheduledFor]);
  const [tab, setTab] = useState<PostTab>("post");

  const move = useMutation({
    mutationFn: async (when: Date) => {
      const res = await fetch(`/api/posts/${post.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ scheduledFor: when.toISOString() }) });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        throw new Error(j?.error?.code === "past_target" ? "Pick a time in the future." : j?.error?.message ?? "Could not move it.");
      }
    },
    onSuccess: () => { toast.success("Moved"); onChanged(); },
    onError: (e) => { toast.error((e as Error).message); setDate(localDayOf(post.scheduledFor)); setTime(timeOf(post.scheduledFor)); },
  });
  const saveWhen = (d: string, t: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return;
    const when = new Date(`${d}T${t}:00`);
    if (Number.isNaN(when.getTime()) || when.getTime() === Date.parse(post.scheduledFor)) return;
    move.mutate(when);
  };

  const unschedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cut ? cutIds(cut) : {}) }),
    onSuccess: () => { toast.success("Unscheduled. It's back in Final review."); onChanged(); },
    onError: (e) => toast.error((e as Error).message),
  });

  const postTab = (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("date")}>
          Date
          <Input id={id("date")} type="date" value={date} disabled={!canMove || move.isPending} className="min-h-10"
            onChange={(e) => { setDate(e.target.value); saveWhen(e.target.value, time); }} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("time")}>
          Time
          <Input id={id("time")} type="time" value={time} disabled={!canMove || move.isPending} className="min-h-10"
            onChange={(e) => { setTime(e.target.value); saveWhen(date, e.target.value); }} />
        </label>
      </div>
      <p className="flex items-center gap-1.5 text-sm"><PlaceIcon mark={mark} className="h-4 w-4 text-muted-foreground" />{whereText(mark, post, cut)}</p>
      {!queued && <p className="text-xs text-muted-foreground">{post.status === "published" ? "Already posted: the time can't change." : post.status === "failed" ? "It didn't go out, so it can't be moved here." : "Going out now."}</p>}
      {queued && !canApprove && <p className="text-xs text-muted-foreground">A brand admin can move it.</p>}
    </>
  );

  const captionTab = !story && (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">Caption</span>
      {caption ? <p className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-2 text-sm">{caption}</p> : <p className="text-sm text-muted-foreground">No caption.</p>}
      {cut && queued && <p className="text-xs text-muted-foreground">To change the caption, unschedule it: it goes back to Final review.</p>}
    </div>
  );

  const peopleTab = story ? (
    tags.length > 0 ? <p className="text-sm">Mentions {tags.map((n) => `@${n}`).join(", ")}</p> : <p className="text-xs text-muted-foreground">Nobody mentioned.</p>
  ) : (
    <>
      {collabs.length > 0 ? <p className="text-sm">Collab with {collabs.map((n) => `@${n}`).join(", ")}</p> : <p className="text-xs text-muted-foreground">No collaborators.</p>}
      {tags.length > 0 ? <p className="text-sm">Tagged {tags.map((n) => `@${n}`).join(", ")}</p> : <p className="text-xs text-muted-foreground">No people tagged.</p>}
    </>
  );

  const line = summaryLine({ when: post.scheduledFor, where: whereText(mark, post, cut), collabs: collabs.length, tags: tags.length });
  const analytics = post.status === "published" && !story && !tiktok;

  return (
    <section className={cn("flex flex-col gap-3 rounded-lg border bg-card p-3", className)} aria-label={`Post: ${name}`}>
      <div className="mx-auto w-full max-w-[15rem]">
        {cut ? (
          isPicture(cut) ? <SlideViewer cut={cut} /> : <Player cut={cut} file={cut.final ?? cut.preview} />
        ) : fallbackThumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={fallbackThumb} alt="" className="aspect-[4/5] w-full rounded-md object-cover" />
        ) : (
          <div className="flex aspect-[4/5] w-full items-center justify-center rounded-md bg-muted px-6 text-center text-xs text-muted-foreground">No preview for this post.</div>
        )}
      </div>
      <div>
        <h2 className="break-words text-sm font-semibold">{name}</h2>
        {cut && isPicture(cut) && <p className="text-xs text-muted-foreground">{pictureSubtitle(cut)}</p>}
        {status && <p className={cn("mt-0.5 flex items-center gap-1 text-xs", status === "failed" ? "text-destructive" : "text-muted-foreground")}><StatusIcon status={status} />{STATUS_LABELS[status]}</p>}
      </div>

      <PostTabs tab={tab} onTab={setTab} post={postTab} caption={captionTab} people={tiktok ? null : peopleTab} />

      <div className="flex flex-col gap-2 border-t pt-3">
        <PostSummary line={line} />
        <div className="flex flex-wrap gap-2">
          {analytics && (
            <Button asChild variant="outline" size="sm" className="min-h-9">
              <Link href={`/analytics/post/${post.id}`}><BarChart3 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Analytics</Link>
            </Button>
          )}
          {cut && (isPicture(cut) ? <DownloadPictures cut={cut} className="min-h-9" /> : <DownloadCut cut={cut} file={cut.final ?? cut.preview} className="min-h-9" />)}
          {post.externalUrl && (
            <Button asChild variant="outline" size="sm" className="min-h-9">
              <a href={post.externalUrl} target="_blank" rel="noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{tiktok ? "On TikTok" : "On Instagram"}</a>
            </Button>
          )}
          {!cut && (
            <Button asChild variant="outline" size="sm" className="min-h-9">
              <Link href={`/drafts/${post.draftId}`}><FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Open draft</Link>
            </Button>
          )}
          {cut && canUnschedule && (
            <Button variant="outline" size="sm" className="min-h-9" onClick={() => unschedule.mutate()} disabled={unschedule.isPending}>
              <Undo2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{unschedule.isPending ? "Unscheduling…" : "Unschedule"}
            </Button>
          )}
        </div>
        {cut && canUnschedule && <p className="text-xs text-muted-foreground">Unschedule takes it off the calendar and back to Final review.</p>}
      </div>
    </section>
  );
}
