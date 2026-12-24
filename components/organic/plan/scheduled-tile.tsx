"use client";

import { CutCover } from "@/components/organic/cut-cover";
import { postCaption, postCollaborators, postName, statusMark } from "@/lib/calendar/post-view";
import type { ScheduledItem } from "@/lib/instagram/grid";
import type { PlaceMark } from "@/lib/reels/plan-layout";
import { TimelineTile } from "./plan-tile";

/** A post already scheduled, on the Plan timeline: marked "Scheduled", and it cannot be dragged. */
export function ScheduledTile({
  item, mark, time, fallbackThumb, selected, onSelect,
}: {
  item: ScheduledItem;
  mark: PlaceMark;
  time: string;
  /** The draft's picture, for a post with no cut behind it. */
  fallbackThumb?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const { post, cut } = item;
  return (
    <TimelineTile
      cover={<CutCover cut={cut} fallbackThumb={fallbackThumb} />}
      name={postName(post, cut)}
      mark={mark}
      time={time}
      caption={postCaption(post, cut) || undefined}
      collabs={postCollaborators(post, cut).length}
      status={statusMark(post.status)}
      chip="Scheduled"
      selected={selected}
      onSelect={onSelect}
    />
  );
}
