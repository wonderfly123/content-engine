"use client";

import type { Channel, ContentFormat, PostStatus } from "@/lib/db/enums";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";
import { CollabIcon, PLACE_MARKS, PlaceIcon, STATUS_LABELS, StatusIcon } from "@/components/organic/place-mark";
import { placeMark, type Planned } from "@/lib/reels/plan-layout";
import { planInstant } from "@/lib/reels/plan";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { postCaption, postCollaborators, postMark, postName, shortTime, statusMark, type PostCut } from "@/lib/calendar/post-view";

export interface CalendarPost {
  id: string;
  draftId: string;
  channel: Channel;
  format: ContentFormat;
  status: PostStatus;
  scheduledFor: string;
  publishedAt?: string | null;
  externalUrl?: string | null;
  caption?: string;
  /** The draft's settings: title, whether a Reel is a trial or stays off the grid, collaborators, people tagged. */
  metaJson?: Record<string, unknown> | null;
}

/** The bar down the tile's left edge: the channel's colour. */
export const channelColor: Partial<Record<Channel, string>> = {
  instagram: "#E1306C",
  facebook: "#1877F2",
  tiktok: "#25F4EE",
};

/**
 * One post on the Month or Week view: where it goes (an icon), its name and its time; a people mark when it has
 * collaborators and a status mark only when the status says something (failed, publishing, published). The caption
 * shows on hover. Clicking opens the post's panel.
 */
export function PostTile({
  post, cut, onOpen, draggable = false, onDragStart, compact = false,
}: {
  post: CalendarPost;
  cut?: PostCut | null;
  onOpen: (post: CalendarPost) => void;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent, postId: string) => void;
  compact?: boolean;
}) {
  const band = channelColor[post.channel] ?? "#9CA3AF";
  const mark = postMark(post, cut);
  const name = postName(post, cut);
  const status = statusMark(post.status);
  const collabs = postCollaborators(post, cut);
  const time = shortTime(post.scheduledFor);
  const said = [name, time, PLACE_MARKS[mark].label, collabs.length ? `collab with ${collabs.join(", ")}` : null, status ? STATUS_LABELS[status] : null].filter(Boolean).join(". ");

  return (
    <HoverTip content={postCaption(post, cut)} preserveLines>
      <button
        type="button"
        draggable={draggable}
        onDragStart={(e) => { e.stopPropagation(); onDragStart?.(e, post.id); }}
        onClick={(e) => { e.stopPropagation(); onOpen(post); }}
        aria-label={said}
        className={cn(
          "relative flex w-full min-w-0 items-center gap-1 overflow-hidden rounded-sm border bg-card py-1 pl-2 pr-1.5 text-left text-[11px] leading-tight hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          draggable && "cursor-grab active:cursor-grabbing",
          compact && "py-0.5",
          status === "failed" && "border-destructive/60",
        )}
        data-status={post.status}
        data-post-id={post.id}
      >
        <span aria-hidden="true" className="absolute left-0 top-0 h-full w-[3px]" style={{ backgroundColor: band }} />
        <PlaceIcon mark={mark} className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        {collabs.length > 0 && <CollabIcon className="text-muted-foreground" />}
        <StatusIcon status={status} />
        <span className="shrink-0 tabular-nums text-muted-foreground">{time}</span>
      </button>
    </HoverTip>
  );
}

/** A cut in Final review with a date that is not on Instagram yet. */
export type PlannedCut = Planned<ReelCutView>;

/**
 * A planned cut on the Month or Week view: a dashed outline, so it reads as not scheduled yet. Read-only here:
 * clicking opens the cut on the Plan page.
 */
export function PlannedTile({ cut, onOpen, compact = false }: { cut: PlannedCut; onOpen: (cut: PlannedCut) => void; compact?: boolean }) {
  const mark = placeMark(cut);
  const time = shortTime(planInstant(cut.plan));
  const said = [cut.title, time, PLACE_MARKS[mark].label, "Planned, not scheduled yet"].join(". ");
  return (
    <HoverTip content={(cut.caption ?? "").trim()} preserveLines>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onOpen(cut); }}
        aria-label={said}
        className={cn(
          "flex w-full min-w-0 items-center gap-1 overflow-hidden rounded-sm border border-dashed border-muted-foreground/60 bg-card px-1.5 py-1 text-left text-[11px] leading-tight hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          compact && "py-0.5",
        )}
        data-planned-ref={cut.ref}
      >
        <PlaceIcon mark={mark} className="text-muted-foreground" />
        <span className="shrink-0 tabular-nums text-muted-foreground">{time}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{cut.title}</span>
      </button>
    </HoverTip>
  );
}
