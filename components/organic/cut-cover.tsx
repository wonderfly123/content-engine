"use client";

import { useState } from "react";
import { Film } from "lucide-react";
import { coverPhotoUrl, isPicture, slideUrl, THUMB_NAME } from "@/components/reels/picture-logic";
import { mediaUrl } from "@/components/reels/shared";
import type { ScheduledItem } from "@/lib/instagram/grid";

/**
 * A scheduled post's cover, cropped to fill its frame: the cut's cover photo or cover frame for a video, the first picture for a
 * carousel or picture post, otherwise the picture attached to the draft.
 */
export function Cover({ item, fallbackThumb, className }: { item: ScheduledItem; fallbackThumb?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const cut = item.cut;
  const base = `h-full w-full object-cover ${className ?? ""}`;
  if (cut && isPicture(cut)) {
    const src = failed ? slideUrl(cut, cut.slides[0] ?? "slide-01.jpg") : slideUrl(cut, THUMB_NAME);
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} className={base} />;
  }
  const photo = cut ? coverPhotoUrl(cut) : null;
  if (photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" loading="lazy" draggable={false} className={base} />;
  }
  if (cut) {
    return <video src={`${mediaUrl(cut, cut.final ?? cut.preview)}#t=${(cut.coverAt ?? 1).toFixed(2)}`} muted playsInline preload="metadata" className={base} />;
  }
  if (fallbackThumb) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={fallbackThumb} alt="" loading="lazy" draggable={false} className={base} />;
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground">
      <Film className="h-5 w-5" aria-hidden="true" />
    </div>
  );
}
