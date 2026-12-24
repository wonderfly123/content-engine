"use client";

import { useState } from "react";
import { Eye, Heart, MessageCircle, Play } from "lucide-react";
import { overperformance } from "@/lib/inspiration/rank";
import type { InspirationReelView } from "@/lib/inspiration/types";
import { short } from "./use-inspiration";

const media = "absolute inset-0 h-full w-full object-cover";

/** The reel's still, the video's first frame when there is no still, or a plain placeholder when neither loads. */
function Thumbnail({ reel }: { reel: InspirationReelView }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = reel.thumbnailUrl ?? reel.mediaUrl;
  if (!src || failed === src) {
    return (
      <span className="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground">
        <Play className="h-8 w-8" aria-hidden />
      </span>
    );
  }
  if (!reel.thumbnailUrl) return <video src={`${src}#t=0.1`} muted playsInline preload="metadata" onError={() => setFailed(src)} className={media} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} className={media} />;
}

const stat = (icon: typeof Eye, value: number | null, label: string) => {
  if (value === null) return null;
  const Icon = icon;
  return (
    <span className="inline-flex items-center gap-1">
      <Icon className="h-3 w-3" aria-hidden />
      {short(value)}
      <span className="sr-only">{label}</span>
    </span>
  );
};

/** One 9:16 reel. Opens the reel on Instagram in a new tab. */
export function ReelTile({ reel }: { reel: InspirationReelView }) {
  const ratio = overperformance(reel);
  const date = reel.postedAt ? new Date(reel.postedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  const inner = (
    <>
      <Thumbnail reel={reel} />
      {ratio !== null && (
        <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs font-medium tabular-nums text-white">
          {ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}× followers
        </span>
      )}
      <span className="absolute inset-x-0 bottom-0 block space-y-0.5 bg-gradient-to-t from-black/85 to-transparent p-2 pt-8 text-xs text-white">
        <span className="block truncate font-medium">@{reel.handle}</span>
        <span className="flex flex-wrap items-center gap-x-2 tabular-nums">
          {stat(Eye, reel.viewCount, "views")}
          {stat(Heart, reel.likeCount, "likes")}
          {stat(MessageCircle, reel.commentsCount, "comments")}
        </span>
        {date && <span className="block text-white/75">{date}</span>}
      </span>
    </>
  );
  const box = "relative block aspect-[9/16] overflow-hidden rounded-lg border bg-muted";
  return reel.permalink ? (
    <a href={reel.permalink} target="_blank" rel="noopener noreferrer" className={`${box} transition-opacity hover:opacity-90`}>
      {inner}
    </a>
  ) : (
    <div className={box}>{inner}</div>
  );
}
