"use client";

import { useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { embedUrl } from "@/lib/inspiration/embed";
import type { InspirationReelView } from "@/lib/inspiration/types";
import { short } from "./use-inspiration";

const screen = "aspect-[9/16] h-[60dvh] max-w-full rounded-lg bg-black md:h-[min(80dvh,48rem)]";

/** The reel itself: its video file while the link works, Instagram's embed otherwise, or a plain message. */
function Screen({ reel }: { reel: InspirationReelView }) {
  // Instagram's file links expire, so remember which one failed.
  const [failed, setFailed] = useState<string | null>(null);
  if (reel.mediaUrl && failed !== reel.mediaUrl) {
    const src = reel.mediaUrl;
    return <video src={src} poster={reel.thumbnailUrl ?? undefined} controls autoPlay playsInline loop onError={() => setFailed(src)} className={`${screen} object-contain`} />;
  }
  const embed = embedUrl(reel.permalink);
  if (embed) {
    return <iframe src={embed} aria-label={`Instagram player for a reel by @${reel.handle}`} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen className={`${screen} border-0 bg-white`} />;
  }
  return <p className={`${screen} flex items-center justify-center p-6 text-center text-sm text-white`}>This reel can&apos;t be played here.</p>;
}

interface Props {
  /** The reels as shown on the tab, in their current order. */
  reels: InspirationReelView[];
  playingId: string | null;
  onPlay: (id: string | null) => void;
}

/** One reel in a dialog, with previous and next through the list on screen. */
export function ReelPlayer({ reels, playingId, onPlay }: Props) {
  const index = reels.findIndex((r) => r.id === playingId);
  const reel = reels[index];
  if (!reel) return null;
  const previous = reels[index - 1];
  const next = reels[index + 1];
  const date = reel.postedAt ? new Date(reel.postedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Date unknown";
  const stats = [
    [reel.viewCount, "views"],
    [reel.likeCount, "likes"],
    [reel.commentsCount, "comments"],
  ] as const;

  function onKey(e: KeyboardEvent) {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Stops a focused video from also seeking.
    e.preventDefault();
    e.stopPropagation();
    const to = e.key === "ArrowLeft" ? previous : next;
    if (to) onPlay(to.id);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onPlay(null)}>
      <DialogContent onKeyDownCapture={onKey} className="flex max-h-[calc(100dvh-2rem)] flex-col items-center overflow-y-auto pt-12 sm:max-w-[calc(100%-2rem)] md:w-max md:flex-row md:items-stretch md:pt-6">
        <Screen key={reel.id} reel={reel} />
        <div className="flex w-full min-w-0 flex-col gap-3 md:w-72">
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="truncate">@{reel.handle}</DialogTitle>
            <DialogDescription>{date}</DialogDescription>
          </DialogHeader>
          <p className="flex flex-wrap gap-x-3 text-sm tabular-nums">
            {stats.map(([value, label]) =>
              value === null ? null : (
                <span key={label}>
                  {short(value)} {label}
                </span>
              ),
            )}
          </p>
          {reel.caption && (
            <p key={reel.id} tabIndex={0} className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm text-muted-foreground md:max-h-[45dvh]">
              {reel.caption}
            </p>
          )}
          {reel.permalink && (
            <a href={reel.permalink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              Open on Instagram <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          )}
          {/* aria-disabled, not disabled: a disabled button drops focus and the arrow keys with it. */}
          <div className="mt-auto flex justify-between gap-2">
            <Button variant="outline" size="sm" aria-disabled={!previous} className="aria-disabled:opacity-50" onClick={() => previous && onPlay(previous.id)}>
              <ChevronLeft className="h-4 w-4" aria-hidden /> Previous
            </Button>
            <Button variant="outline" size="sm" aria-disabled={!next} className="aria-disabled:opacity-50" onClick={() => next && onPlay(next.id)}>
              Next <ChevronRight className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
