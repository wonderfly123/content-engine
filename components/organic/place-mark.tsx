"use client";

import { CheckCircle2, CircleAlert, CircleDot, Clapperboard, FlaskConical, Grid3x3, Images, Loader2, Music2, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import type { StatusMark } from "@/lib/calendar/post-view";
import type { PlaceMark } from "@/lib/reels/plan-layout";

/** Where a post goes, as the Plan page, the Scheduled page and the Calendar mark it. */
export const PLACE_MARKS: Record<PlaceMark, { icon: typeof Grid3x3; label: string }> = {
  grid: { icon: Grid3x3, label: "Reels and grid" },
  reels: { icon: Clapperboard, label: "Reels tab only" },
  carousel: { icon: Images, label: "Carousel or picture, on the grid" },
  story: { icon: CircleDot, label: "Story" },
  trial: { icon: FlaskConical, label: "Trial Reel" },
  tiktok: { icon: Music2, label: "TikTok" },
};
export const markLabel = (mark: PlaceMark): string => PLACE_MARKS[mark].label;

export function PlaceIcon({ mark, className }: { mark: PlaceMark; className?: string }) {
  const Icon = PLACE_MARKS[mark].icon;
  return <Icon className={cn("h-3 w-3 shrink-0", className)} aria-hidden="true" />;
}

/** The small people mark for a post with collaborators. */
export function CollabIcon({ className }: { className?: string }) {
  return <Users className={cn("h-3 w-3 shrink-0", className)} aria-hidden="true" />;
}

export const STATUS_LABELS: Record<StatusMark, string> = { failed: "Failed", publishing: "Publishing now", published: "Published" };

/** A status worth a mark: failed (red), publishing, published (a check). Nothing for an ordinary queued post. */
export function StatusIcon({ status, className }: { status: StatusMark | null; className?: string }) {
  if (!status) return null;
  const cls = cn("h-3 w-3 shrink-0", className);
  if (status === "failed") return <CircleAlert className={cn(cls, "text-destructive")} aria-hidden="true" />;
  if (status === "publishing") return <Loader2 className={cn(cls, "text-sky-600 motion-safe:animate-spin")} aria-hidden="true" />;
  return <CheckCircle2 className={cn(cls, "text-emerald-600")} aria-hidden="true" />;
}
