"use client";

import { useQuery } from "@tanstack/react-query";
import { ScheduledPanel, type PanelPost } from "@/components/organic/scheduled-panel";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cutsByPost, postName } from "@/lib/calendar/post-view";
import { fetchPosts, gridQueryOptions, postsKey } from "@/lib/instagram/grid-client";
import type { PipelinePost } from "@/lib/organic/pipeline";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useCan } from "@/lib/stores/brand-store";

/**
 * A scheduled or published post in the same side drawer the Calendar uses, opened over the board (?post=<id>).
 * The post comes from the board's own list; one outside that list (an old link) is looked up with the Calendar's query.
 */
export function PostDrawer({
  brandId, postId, posts, cuts, onClose, onChanged,
}: {
  brandId: string;
  postId: string | null;
  posts: PipelinePost[];
  cuts: readonly ReelCutView[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const canApprove = useCan("approve");
  const inList = postId ? posts.find((p) => p.id === postId) ?? null : null;
  const queuedQ = useQuery({ queryKey: postsKey(brandId), queryFn: () => fetchPosts(brandId), enabled: Boolean(postId && !inList) });
  const open = (inList ?? (postId ? queuedQ.data?.find((p) => p.id === postId) : null) ?? null) as PanelPost | null;
  // The draft's own pictures, for a post with no cut behind it.
  const gridQ = useQuery({ ...gridQueryOptions(brandId), enabled: Boolean(brandId && open) });
  const cut = open ? cutsByPost(cuts).get(open.id) ?? null : null;

  return (
    <Sheet open={Boolean(open)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-md">
        <SheetTitle className="sr-only">{open ? postName(open, cut) : "Post"}</SheetTitle>
        <SheetDescription className="sr-only">The post, its time, caption and people.</SheetDescription>
        {open && (
          <ScheduledPanel
            key={open.id}
            post={open}
            cut={cut}
            fallbackThumb={gridQ.data?.draftThumbs?.[open.draftId]}
            canApprove={canApprove}
            onChanged={onChanged}
            className="rounded-none border-0 pt-12"
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
