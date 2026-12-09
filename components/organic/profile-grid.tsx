"use client";

import { format } from "date-fns";
import { Film, Images } from "lucide-react";
import { Cover } from "@/components/organic/cut-cover";
import { cn } from "@/lib/utils";
import { padTiles, refOfPlanId, type GridTile, type LiveTile } from "@/lib/instagram/grid";

/** Instagram's profile grid: three columns of 3:4 tiles. Scheduled posts are outlined; real posts are not. */
export function ProfileGrid({
  tiles, selectedId, onSelect, draftThumbs, liveNote, scheduledCount, maxTiles, handle, legend = "Outlined = scheduled, not posted yet",
}: {
  tiles: GridTile[];
  selectedId: string | null;
  onSelect: (postId: string) => void;
  draftThumbs: Record<string, string>;
  /** One line about the live posts when they could not be loaded (shown instead of an error). */
  liveNote: string | null;
  scheduledCount: number;
  /** Show only the first this many tiles (a compact grid); all of them when left out. */
  maxTiles?: number;
  /** The account's handle, shown in a slim header like Instagram's. */
  handle?: string | null;
  /** The line under the grid explaining the outlined tiles. */
  legend?: string;
}) {
  const shown = maxTiles ? tiles.slice(0, maxTiles) : tiles;
  const blanks = padTiles(shown.length, maxTiles);
  return (
    <div className="flex flex-col gap-2">
      {handle && (
        <div className="flex items-center gap-2">
          <span className="h-6 w-6 shrink-0 rounded-full bg-muted ring-1 ring-border" aria-hidden="true" />
          <span className="text-sm font-bold">@{handle}</span>
        </div>
      )}
      <div className="grid grid-cols-3 gap-0.5 overflow-hidden rounded-md bg-border">
        {shown.map((t) => {
          if (t.kind === "live") return <LiveCell key={t.key} m={t.live} />;
          const { post } = t.item;
          const selected = post.id === selectedId;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onSelect(post.id)}
              aria-label={`${refOfPlanId(post.id) ? "Planned" : "Scheduled"} ${format(new Date(post.scheduledFor), "MMM d")}${t.item.cut ? `: ${t.item.cut.title}` : ""}`}
              aria-pressed={selected}
              className={cn(
                "relative aspect-[3/4] overflow-hidden bg-muted",
                selected
                  ? "z-10 outline outline-[3px] -outline-offset-[3px] outline-primary ring-2 ring-primary/40"
                  : "outline outline-2 -outline-offset-2 outline-dashed outline-primary/70 hover:outline-primary",
              )}
            >
              <Cover item={t.item} fallbackThumb={draftThumbs[post.draftId]} />
              <span className="absolute left-1 top-1 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary-foreground">
                {format(new Date(post.scheduledFor), "MMM d")}
              </span>
            </button>
          );
        })}
        {Array.from({ length: blanks }, (_, i) => <div key={`blank-${i}`} className="aspect-[3/4] bg-muted" aria-hidden="true" />)}
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="inline-block h-3 w-3 rounded-sm outline outline-2 -outline-offset-2 outline-dashed outline-primary" aria-hidden="true" />
        {legend}
      </p>
      {scheduledCount === 0 && <p className="text-xs text-muted-foreground">Nothing scheduled will show on the grid.</p>}
      {liveNote && <p className="text-xs text-muted-foreground">{liveNote} Showing scheduled posts only.</p>}
    </div>
  );
}

function LiveCell({ m }: { m: LiveTile }) {
  return (
    <a href={m.permalink || undefined} target="_blank" rel="noreferrer" className="relative block aspect-[3/4] overflow-hidden bg-muted" aria-label="Open on Instagram">
      {m.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={m.imageUrl} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-muted-foreground"><Film className="h-5 w-5" aria-hidden="true" /></div>
      )}
      {m.mediaType === "CAROUSEL_ALBUM" && <Images className="absolute right-1 top-1 h-3.5 w-3.5 text-white drop-shadow" aria-hidden="true" />}
      {m.mediaType === "VIDEO" && <Film className="absolute right-1 top-1 h-3.5 w-3.5 text-white drop-shadow" aria-hidden="true" />}
    </a>
  );
}
