"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Player, cutIds, send } from "@/components/reels/shared";
import { SlideViewer } from "@/components/reels/slide-viewer";
import { isPicture } from "@/components/reels/picture-logic";
import { useCan } from "@/lib/stores/brand-store";
import { truncateCaption, type ScheduledItem } from "@/lib/instagram/grid";

/** The selected scheduled post as it would look on Instagram, with its time and the Unschedule action. */
export function PhonePreview({ item, handle, brandName, fallbackThumb, onChanged }: {
  item: ScheduledItem;
  handle: string | null;
  brandName: string;
  fallbackThumb?: string;
  onChanged: () => void;
}) {
  const { post, cut } = item;
  const [open, setOpen] = useState(false);
  const canApprove = useCan("approve");
  const unschedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cut ? cutIds(cut) : {}) }),
    onSuccess: () => { toast.success("Unscheduled. It's back in Final review."); onChanged(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const caption = (cut?.caption ?? post.caption ?? "").trim();
  const short = truncateCaption(caption);
  const name = handle ?? brandName.toLowerCase().replace(/\s+/g, "");
  const when = new Date(post.scheduledFor);

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <div className="flex items-center gap-2 p-3">
          <Avatar className="h-8 w-8">
            <AvatarFallback>{name.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="truncate text-sm font-semibold">{name}</span>
        </div>
        {cut ? (
          isPicture(cut) ? <SlideViewer cut={cut} /> : <Player cut={cut} file={cut.final ?? cut.preview} />
        ) : fallbackThumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={fallbackThumb} alt="" className="aspect-[4/5] w-full object-cover" />
        ) : (
          <div className="flex aspect-[4/5] w-full items-center justify-center bg-muted px-6 text-center text-xs text-muted-foreground">No preview for this post.</div>
        )}
        <div className="flex flex-col gap-1 p-3 text-sm">
          {caption ? (
            <p className="whitespace-pre-wrap">
              <span className="mr-1 font-semibold">{name}</span>
              {open || !short.truncated ? caption : short.text}
              {short.truncated && (
                <button type="button" onClick={() => setOpen((o) => !o)} className="ml-1 text-muted-foreground hover:text-foreground">
                  {open ? "less" : "... more"}
                </button>
              )}
            </p>
          ) : (
            <p className="text-muted-foreground">No caption.</p>
          )}
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Scheduled for {format(when, "MMM d, h:mm a")}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {post.status === "failed" && <Badge variant="destructive">Failed</Badge>}
        {post.status === "publishing" && <Badge variant="outline">Publishing now</Badge>}
        {item.offGrid && <Badge variant="outline">{item.offGrid}</Badge>}
      </div>
      {cut && canApprove && post.status === "queued" && (
        <>
          <Button variant="outline" className="w-fit" onClick={() => unschedule.mutate()} disabled={unschedule.isPending}>
            {unschedule.isPending ? "Unscheduling…" : "Unschedule"}
          </Button>
          <p className="text-xs text-muted-foreground">Takes it off the calendar and back to Final review.</p>
        </>
      )}
      {!cut && <p className="text-xs text-muted-foreground">This post wasn't made in Review. Change it on the <Link href="/calendar" className="underline underline-offset-2">Calendar</Link>.</p>}
    </div>
  );
}
