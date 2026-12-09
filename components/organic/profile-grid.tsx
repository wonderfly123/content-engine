"use client";

import type { CSSProperties } from "react";
import { format } from "date-fns";
import { Clapperboard, Film, Grid3x3, Images, SquareUser } from "lucide-react";
import { Cover } from "@/components/organic/cut-cover";
import { cn } from "@/lib/utils";
import { formatIgCount, padTiles, refOfPlanId, type GridTile, type IgProfile, type LiveTile } from "@/lib/instagram/grid";

/** Instagram's own font stack: the phone's system font. */
const IG_FONT: CSSProperties = {
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
};

/**
 * Instagram's profile as it looks on a phone: the header (picture, counts, name, bio), the tab bar, then three columns
 * of 3:4 tiles. Planned and scheduled posts carry a small date in the corner; real posts do not.
 */
export function ProfileGrid({
  tiles, selectedId, onSelect, draftThumbs, liveNote, scheduledCount, maxTiles, handle, profile, legend = "Dated tiles = scheduled, not posted yet",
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
  /** The account's handle, used when the profile has none. */
  handle?: string | null;
  /** The account's profile header; any field left out is not shown. */
  profile?: IgProfile | null;
  /** The line under the grid explaining the dated tiles. */
  legend?: string;
}) {
  const shown = maxTiles ? tiles.slice(0, maxTiles) : tiles;
  const blanks = padTiles(shown.length, maxTiles);
  const username = profile?.username ?? handle ?? null;
  return (
    <div className="flex w-full max-w-[420px] flex-col gap-2">
      <div
        className="overflow-hidden rounded-xl border border-black/10 bg-white text-black antialiased dark:border-white/15 dark:bg-black dark:text-white"
        style={IG_FONT}
      >
        {(username || profile) && <ProfileHeader username={username} profile={profile ?? null} />}
        <TabBar />
        <div className="grid grid-cols-3 gap-[2px]">
          {shown.map((t) => {
            if (t.kind === "live") return <LiveCell key={t.key} m={t.live} />;
            const { post } = t.item;
            const selected = post.id === selectedId;
            const date = format(new Date(post.scheduledFor), "MMM d");
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onSelect(post.id)}
                aria-label={`${refOfPlanId(post.id) ? "Planned" : "Scheduled"} ${date}${t.item.cut ? `: ${t.item.cut.title}` : ""}`}
                aria-pressed={selected}
                className={cn(
                  "group relative block aspect-[3/4] overflow-hidden bg-neutral-100 dark:bg-neutral-900",
                  selected && "z-10 outline outline-2 -outline-offset-2 outline-primary",
                )}
              >
                <Cover item={t.item} fallbackThumb={draftThumbs[post.draftId]} />
                {(t.item.cut?.kind === "carousel" || post.format === "carousel") && (
                  <Images className="absolute right-1.5 top-1.5 h-4 w-4 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)]" aria-hidden="true" />
                )}
                <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent px-1.5 pb-1 pt-4 text-left text-[10px] font-medium leading-none text-white/95">
                  {date}
                </span>
                {!selected && <span className="pointer-events-none absolute inset-0 bg-white/0 transition-colors group-hover:bg-white/10" aria-hidden="true" />}
              </button>
            );
          })}
          {Array.from({ length: blanks }, (_, i) => <div key={`blank-${i}`} className="aspect-[3/4] bg-neutral-100 dark:bg-neutral-900" aria-hidden="true" />)}
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="inline-flex h-3.5 items-end rounded-sm bg-gradient-to-t from-neutral-700 to-neutral-400 px-1 text-[8px] font-medium leading-none text-white" aria-hidden="true">
          <span className="pb-0.5">Dec 1</span>
        </span>
        {legend}
      </p>
      {scheduledCount === 0 && <p className="text-xs text-muted-foreground">Nothing scheduled will show on the grid.</p>}
      {liveNote && <p className="text-xs text-muted-foreground">{liveNote} Showing scheduled posts only.</p>}
    </div>
  );
}

function ProfileHeader({ username, profile }: { username: string | null; profile: IgProfile | null }) {
  const counts: Array<[number, string]> = [];
  for (const [n, label] of [[profile?.posts, "posts"], [profile?.followers, "followers"], [profile?.following, "following"]] as const) {
    if (typeof n === "number") counts.push([n, label]);
  }
  return (
    <div className="px-4 pb-3 pt-3">
      {username && <p className="mb-3 truncate text-[15px] font-bold leading-tight">{username}</p>}
      <div className="flex items-center gap-5">
        <div className="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
          {profile?.pictureUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={profile.pictureUrl} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {profile?.name && <p className="mb-1.5 truncate text-[13px] font-semibold leading-tight">{profile.name}</p>}
          {counts.length > 0 && (
            <dl className="flex gap-4">
              {counts.map(([n, label]) => (
                <div key={label} className="flex flex-col leading-tight">
                  <dt className="sr-only">{label}</dt>
                  <dd className="text-[15px] font-semibold tabular-nums">{formatIgCount(n)}</dd>
                  <dd className="text-[13px]" aria-hidden="true">{label}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
      {profile?.biography && <p className="mt-2.5 line-clamp-3 whitespace-pre-line text-[13px] leading-snug">{profile.biography}</p>}
    </div>
  );
}

/** Instagram's profile tabs: posts (the grid, active), Reels and Tagged. Only the grid is shown here. */
function TabBar() {
  const tab = "flex h-11 flex-1 items-center justify-center";
  return (
    <div className="flex border-b border-black/10 dark:border-white/15" role="tablist" aria-label="Profile tabs">
      <div className={cn(tab, "relative")} role="tab" aria-selected="true" aria-label="Posts">
        <Grid3x3 className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
        <span className="absolute inset-x-0 bottom-0 h-px bg-current" aria-hidden="true" />
      </div>
      <div className={cn(tab, "opacity-40")} role="tab" aria-selected="false" aria-disabled="true" aria-label="Reels">
        <Clapperboard className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
      </div>
      <div className={cn(tab, "opacity-40")} role="tab" aria-selected="false" aria-disabled="true" aria-label="Tagged">
        <SquareUser className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
      </div>
    </div>
  );
}

function LiveCell({ m }: { m: LiveTile }) {
  return (
    <a href={m.permalink || undefined} target="_blank" rel="noreferrer" className="relative block aspect-[3/4] overflow-hidden bg-neutral-100 dark:bg-neutral-900" aria-label="Open on Instagram">
      {m.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={m.imageUrl} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-neutral-400"><Film className="h-5 w-5" aria-hidden="true" /></div>
      )}
      {m.mediaType === "CAROUSEL_ALBUM" && <Images className="absolute right-1.5 top-1.5 h-4 w-4 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)]" aria-hidden="true" />}
      {m.mediaType === "VIDEO" && <Clapperboard className="absolute right-1.5 top-1.5 h-4 w-4 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)]" aria-hidden="true" />}
    </a>
  );
}
