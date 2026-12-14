"use client";

import Link from "next/link";
import { Circle, CircleDashed, CircleDot } from "lucide-react";
import type { Channel, ContentFormat, PostStatus } from "@/lib/db/enums";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";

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
  /** The draft's settings; says whether a Reel is a trial or stays off the grid. */
  metaJson?: { trialReel?: string | null; reelsOnly?: boolean; collaborators?: string[] } | null;
}

/** The small tag on a tile: a Story, a trial Reel and a Reel kept off the grid read differently from a normal Reel. */
export function tileLabel(post: Pick<CalendarPost, "format" | "metaJson">): string {
  if (post.format !== "reel") return post.format;
  if (post.metaJson?.trialReel) return "trial reel";
  return post.metaJson?.reelsOnly ? "reel, tab only" : "reel";
}

const channelColor: Partial<Record<Channel, string>> = {
  instagram: "#E1306C",
  facebook: "#1877F2",
};

function StatusIcon({ status }: { status: PostStatus }) {
  if (status === "published") return <Circle className="h-3 w-3 fill-current" />;
  if (status === "queued") return <CircleDashed className="h-3 w-3" />;
  return <CircleDot className="h-3 w-3" />;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function PostTile({
  post,
  draggable = false,
  onDragStart,
  compact = false,
}: {
  post: CalendarPost;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent, postId: string) => void;
  compact?: boolean;
}) {
  const band = channelColor[post.channel] ?? "#9CA3AF";
  const isPublished = post.status === "published";
  // A Story is gone after a day and has no numbers, so its tile opens the post, not the analytics page.
  const href = isPublished && post.format !== "story"
    ? `/analytics/post/${post.id}`
    : `/drafts/${post.draftId}`;

  return (
    <HoverTip content={post.caption} preserveLines><Link
      href={href}
      draggable={draggable}
      onDragStart={(e) => onDragStart?.(e, post.id)}
      className={cn(
        "group relative flex w-full items-center gap-1 overflow-hidden rounded-sm border bg-card px-1.5 py-1 text-[10px] hover:bg-accent",
        draggable && "cursor-grab active:cursor-grabbing",
        compact && "px-1 py-0.5",
      )}
      data-status={post.status}
      data-post-id={post.id}
    >
      <span
        aria-hidden="true"
        className="absolute left-0 top-0 h-full w-[3px]"
        style={{ backgroundColor: band }}
      />
      <span className="ml-1 inline-flex items-center text-muted-foreground">
        <StatusIcon status={post.status} />
      </span>
      <span className="rounded bg-muted px-1 py-px text-[9px] font-medium uppercase tracking-wide">
        {tileLabel(post)}
      </span>
      {(post.metaJson?.collaborators?.length ?? 0) > 0 && (
        <HoverTip content={`Collab with ${post.metaJson?.collaborators?.map((n) => `@${n}`).join(", ")}`}><span className="rounded bg-muted px-1 py-px text-[9px] font-medium uppercase tracking-wide">
          collab
        </span></HoverTip>
      )}
      <span className="ml-auto tabular-nums text-muted-foreground">
        {timeLabel(post.scheduledFor)}
      </span>
    </Link></HoverTip>
  );
}
