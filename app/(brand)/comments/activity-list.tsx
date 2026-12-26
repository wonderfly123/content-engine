"use client";

import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import type { CommentReplyActivity } from "@/lib/comment-replies/types";
import { ActivityRow } from "./activity-row";
import { BulkBar } from "./bulk-bar";
import { LoadMore, type MoreComments } from "./load-more";
import { groupActivity } from "./status";
import { useBulkSend } from "./use-bulk-send";
import type { CommentFocus } from "./use-focus-comment";

interface Props {
  brandId: string;
  activity: CommentReplyActivity[];
  canEdit: boolean;
  /** All drafted replies of the brand, and when they were counted. */
  ready: number;
  asOf: string;
  /** When the list was last fetched: times ago are counted from it. */
  now: number;
  more: MoreComments;
  /** The comment a link led to. */
  focus: CommentFocus | null;
}

/** The brand's comments, the ones waiting for a person first. */
export function ActivityList({ brandId, activity, canEdit, ready, asOf, now, more, focus }: Props) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const bulk = useBulkSend(brandId);
  const { waiting, earlier } = groupActivity(activity);
  const selectable = (item: CommentReplyActivity) => canEdit && item.status === "drafted" && Boolean(item.reply);
  // In the order they are on screen. A row that stopped being ready drops out of the selection by itself.
  const loadedIds = waiting.filter(selectable).map((item) => item.id);
  const selectedIds = loadedIds.filter((id) => picked.has(id));
  const pick = (id: string, on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const rows = (items: CommentReplyActivity[]) => (
    <ul className="flex flex-col divide-y">
      {items.map((item) => (
        <ActivityRow
          key={item.id}
          brandId={brandId}
          item={item}
          canEdit={canEdit}
          now={now}
          locked={bulk.sending}
          focus={focus?.id === item.id ? focus : undefined}
          select={selectable(item) ? { checked: picked.has(item.id), onChange: (on) => pick(item.id, on) } : undefined}
        />
      ))}
    </ul>
  );
  const heading = (text: string) => <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{text}</h4>;

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        {canEdit && (ready > 0 || bulk.sending || bulk.result) && (
          <BulkBar
            loadedIds={loadedIds}
            selectedIds={selectedIds}
            onSelectAll={(on) => setPicked(new Set(on ? loadedIds : []))}
            ready={ready}
            asOf={asOf}
            sending={bulk.sending}
            progress={bulk.progress}
            result={bulk.result}
            onSend={(target) => {
              setPicked(new Set());
              bulk.send(target);
            }}
          />
        )}
        {activity.length === 0 && (
          <p className="text-sm text-muted-foreground">No comments yet. New comments on this brand&apos;s posts show up here.</p>
        )}
        {waiting.length > 0 && (
          <section>
            {heading("Waiting for you")}
            {rows(waiting)}
          </section>
        )}
        {earlier.length > 0 && (
          <section>
            {waiting.length > 0 && heading("Earlier")}
            {rows(earlier)}
          </section>
        )}
        <LoadMore {...more} />
      </CardContent>
    </Card>
  );
}
