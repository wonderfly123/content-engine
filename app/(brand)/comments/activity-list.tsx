"use client";

import { Card, CardContent } from "@/components/ui/card";
import type { CommentReplyActivity } from "@/lib/comment-replies/types";
import { ActivityRow } from "./activity-row";
import { groupActivity } from "./status";

interface Props {
  brandId: string;
  activity: CommentReplyActivity[];
  canEdit: boolean;
  /** When the list was last fetched: times ago are counted from it. */
  now: number;
}

/** The brand's recent comments, the ones waiting for a person first. */
export function ActivityList({ brandId, activity, canEdit, now }: Props) {
  const { waiting, earlier } = groupActivity(activity);
  const rows = (items: CommentReplyActivity[]) => (
    <ul className="flex flex-col divide-y">
      {items.map((item) => (
        <ActivityRow key={item.id} brandId={brandId} item={item} canEdit={canEdit} now={now} />
      ))}
    </ul>
  );
  const heading = (text: string) => <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{text}</h4>;

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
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
      </CardContent>
    </Card>
  );
}
