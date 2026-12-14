"use client";

import Link from "next/link";
import { Check, Heart, Loader2, Play, RectangleHorizontal, RectangleVertical, Square } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { AssetKind } from "@/lib/db/enums";
import type { AssetAiMeta } from "@/lib/db/types";
import { ORIENTATION_LABEL, labelOf, monthLabel } from "@/app/(brand)/assets/filters";
import { isFinishedAsset, isPostedAsset } from "@/lib/assets/posted";
import { KindIcon } from "./kind-icon";
import { useCan } from "@/lib/stores/brand-store";
import { usePick } from "./use-pick";
import { HoverTip } from "@/components/ui/hover-tip";

export interface AssetRow {
  id: string;
  brandId: string;
  kind: AssetKind;
  label: string;
  tags: string[];
  storageUrl: string;
  thumbnailUrl: string | null;
  /** A JPEG to show instead of the original when the browser cannot display it (HEIC); only on the detail request. */
  previewUrl?: string | null;
  /** Only while searching: "similar" = found by meaning, not by the words typed. */
  match?: "exact" | "similar";
  durationSec: number | null;
  width: number | null;
  height: number | null;
  archived: boolean;
  usageCount?: number;
  /** The description (the AI's, unless edited): what the clip shows. */
  description?: string | null;
  /** null (never asked), "pending", "done" or "failed". */
  describeStatus?: string | null;
  describeError?: string | null;
  eventName?: string | null;
  /** "YYYY-MM". */
  eventMonth?: string | null;
  eventId?: string | null;
  /** The event's day, YYYY-MM-DD. */
  eventDate?: string | null;
  client?: string | null;
  eventType?: string | null;
  /** public, needs_client_ok or internal_only; null when not set. */
  usageRights?: string | null;
  /** vertical, horizontal or square. */
  orientation?: string | null;
  capturedAt?: string | null;
  /** iphone, pro_camera or unknown. */
  captureSource?: string | null;
  /** events, finished_edits or brand_kit. */
  section?: string | null;
  /** uploaded, imported_from_post, ... "imported_from_post" = a Posted asset. */
  source?: string | null;
  /** When a person picked it; null when not picked. */
  pickedAt?: string | null;
  sourcePath?: string | null;
  taggedAt?: string | null;
  notes?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  aiJson?: AssetAiMeta | null;
}

interface Props {
  asset: AssetRow;
  /** Called just before the link opens, so the grid can remember the list for previous/next. */
  onOpen?: (asset: AssetRow) => void;
  selected?: boolean;
  /** Something in the library is selected, so every card shows its checkbox. */
  selecting?: boolean;
  /** Small tiles: thumbnail only, the title and subtitle are dropped (the title stays in the link's tooltip). */
  compact?: boolean;
  /** Tick or untick; `shift` extends from the last one ticked. Never navigates. */
  onSelect?: (asset: AssetRow, shift: boolean) => void;
}

/** Tagging failed, or finished with no AI tags. Logos, imports (no status) and assets still tagging are never "needs review". */
export function needsReview(a: Pick<AssetRow, "describeStatus" | "aiJson">): boolean {
  return a.describeStatus === "failed" || (a.describeStatus === "done" && Array.isArray(a.aiJson?.aiTags) && a.aiJson.aiTags.length === 0);
}

export function AssetCard({ asset, onOpen, selected = false, selecting = false, compact = false, onSelect }: Props) {
  const tagging = asset.describeStatus === "pending";
  const posted = isPostedAsset(asset);
  const finished = isFinishedAsset(asset);
  const failed = !posted && !finished && needsReview(asset);
  const title = asset.label || asset.eventName || "Untitled";
  const [picked, togglePick] = usePick(asset);
  // A Viewer looks and downloads: no heart, no checkbox (the server refuses both either way).
  const canEdit = useCan("edit", asset.brandId);
  // Logos and graphics are shown whole on a neutral background; photos and clips fill the frame.
  const contain = asset.kind === "logo" || asset.kind === "graphic";
  const Orient = asset.orientation === "vertical" ? RectangleVertical : asset.orientation === "horizontal" ? RectangleHorizontal : Square;

  return (
    <div className={`group relative flex flex-col overflow-hidden rounded-lg border bg-card text-card-foreground ${selected ? "ring-2 ring-primary" : ""} [content-visibility:auto] [contain-intrinsic-size:auto_330px]`}>
      <div className="relative">
      <HoverTip content={compact ? title : undefined}><Link
        href={`/assets/${asset.id}`}
        onClick={() => onOpen?.(asset)}
        aria-label={`Open ${title}`}
        className={`relative block aspect-[4/5] w-full overflow-hidden focus-visible:outline-2 focus-visible:outline-ring ${contain ? "bg-muted/60" : "bg-muted"}`}
      >
        {asset.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.thumbnailUrl} alt={asset.label || "asset"} loading="lazy" decoding="async" className={`h-full w-full ${contain ? "object-contain p-3" : "object-cover"}`} />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
            <KindIcon kind={asset.kind} className="h-10 w-10" />
          </div>
        )}
        {asset.kind === "video" && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white">
              <Play className="h-5 w-5 fill-current" aria-hidden />
            </span>
          </span>
        )}
        {(asset.durationSec != null || asset.orientation) && (
          <span className="absolute bottom-2 right-2 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">
            {asset.orientation && <Orient className="h-3 w-3" aria-label={labelOf(ORIENTATION_LABEL, asset.orientation)} />}
            {asset.durationSec != null && formatDuration(asset.durationSec)}
          </span>
        )}
        {tagging && !finished && !posted && (
          <Badge variant="secondary" className="absolute left-2 top-2 max-w-[calc(100%-3.5rem)] gap-1 bg-background/90 text-xs">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Tagging…
          </Badge>
        )}
        {failed && (
          // Short and never cut off: the card can be ~95px wide and the heart takes the right 36px, so no icon and small text.
          <HoverTip content={asset.describeError ? `Needs review: ${asset.describeError}` : "Needs review"}><Badge variant="secondary" className="absolute left-2 top-2 whitespace-nowrap bg-amber-100 px-1.5 py-0.5 text-[10px] leading-4 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <span className="sr-only">Needs </span>Review
          </Badge></HoverTip>
        )}
        {posted && (
          <Badge variant="secondary" className="absolute left-2 top-2 whitespace-nowrap bg-sky-100 px-1.5 py-0.5 text-[10px] leading-4 text-sky-900 dark:bg-sky-950 dark:text-sky-200">
            Posted
          </Badge>
        )}
        {finished && !posted && (
          <Badge variant="secondary" className="absolute left-2 top-2 whitespace-nowrap bg-emerald-100 px-1.5 py-0.5 text-[10px] leading-4 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
            Finished
          </Badge>
        )}
        {!tagging && !failed && !finished && !posted && (asset.usageCount ?? 0) > 0 && (
          <Badge variant="secondary" className="absolute left-2 top-2 text-xs">
            used {asset.usageCount}×
          </Badge>
        )}
      </Link></HoverTip>
      {canEdit && <HoverTip content={picked ? "In my picks" : "Add to my picks"}><button
        type="button"
        onClick={togglePick}
        aria-pressed={picked}
        aria-label={picked ? `Remove ${title} from my picks` : `Add ${title} to my picks`}
        className={`absolute flex items-center ${compact ? "right-1 top-1 h-5 w-5" : "right-2 top-2 h-7 w-7"} justify-center rounded-full bg-background/90 shadow-sm transition-opacity hover:bg-background focus-visible:opacity-100 ${picked ? "opacity-100" : compact ? "opacity-0 group-hover:opacity-100" : "opacity-70 group-hover:opacity-100"}`}
      >
        <Heart className={`${compact ? "h-3 w-3" : "h-4 w-4"} ${picked ? "fill-rose-500 text-rose-500" : "text-muted-foreground"}`} aria-hidden />
      </button></HoverTip>}
      {onSelect && canEdit && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${title}`}
          onClick={(e) => onSelect(asset, e.shiftKey)}
          className={`absolute bottom-2 left-2 flex h-6 w-6 items-center justify-center rounded border-2 shadow-sm transition-opacity focus-visible:opacity-100 ${selected ? "border-primary bg-primary text-primary-foreground opacity-100" : `border-white bg-black/40 text-transparent hover:bg-black/60 ${selecting ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}`}
        >
          <Check className="h-4 w-4" aria-hidden />
        </button>
      )}
      </div>
      {!compact && (
      <div className="flex flex-col gap-1 px-3 py-2">
        <HoverTip content={title}><Link href={`/assets/${asset.id}`} onClick={() => onOpen?.(asset)} className="block h-5 truncate text-sm font-medium leading-5 hover:underline">
          {title}
        </Link></HoverTip>
        <HoverTip content={asset.eventName ?? undefined}><p className="h-5 truncate text-xs leading-5 text-muted-foreground">
          {tagging ? "Waiting for the AI" : asset.eventName ? `${asset.eventName}${asset.eventMonth ? ` · ${monthLabel(asset.eventMonth)}` : ""}` : ""}
        </p></HoverTip>
      </div>
      )}
    </div>
  );
}

export function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
}
