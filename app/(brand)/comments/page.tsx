"use client";

import { Suspense, useCallback, useEffect } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useBrandStore } from "@/lib/stores/brand-store";
import { ActivityList } from "./activity-list";
import { AutoReplyToggle } from "./auto-reply-toggle";
import { BlockerNotice } from "./blocker-notice";
import { firstPageOnly, type CommentPages } from "./cache";
import { unpinComment } from "./pinned";
import { commentRepliesKey, useCommentReplies } from "./use-comment-replies";
import { useFocusComment } from "./use-focus-comment";

/** Comments: what people wrote on the brand's Instagram posts and what Nekter answered. */
export default function CommentsPage() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  if (!brand) return <p className="text-sm text-muted-foreground">{brandsLoaded ? "No brand selected." : "Loading…"}</p>;
  // Keyed so a brand switch drops an open reply editor.
  // Suspense: the page reads ?comment= from the address.
  return (
    <Suspense>
      <Comments key={brand.id} brandId={brand.id} brandName={brand.name} />
    </Suspense>
  );
}

function Comments({ brandId, brandName }: { brandId: string; brandName: string }) {
  const { data, isLoading, isFetching, isFetchingNextPage, isFetchNextPageError, hasNextPage, fetchNextPage, dataUpdatedAt, refetch } =
    useCommentReplies(brandId, { poll: true });
  // cancelRefetch off: a 30-second refresh under way finishes first, then the next page is asked for.
  const loadMore = useCallback(() => void fetchNextPage({ cancelRefetch: false }), [fetchNextPage]);
  // The sidebar keeps reading this query after the page is left: go back to one page so it does not refresh them all.
  const qc = useQueryClient();
  const trim = useCallback(() => qc.setQueryData<CommentPages>(commentRepliesKey(brandId), (old) => old && firstPageOnly(old)), [qc, brandId]);
  // A linked comment that is not loaded: start again from a first page that reaches it.
  const reload = useCallback(() => {
    trim();
    return refetch();
  }, [trim, refetch]);
  const focus = useFocusComment(brandId, data?.activity, reload);
  useEffect(
    () => () => {
      unpinComment(brandId);
      trim();
    },
    [trim, brandId],
  );
  const settingsHref = `/settings?tab=comment-replies&brandId=${encodeURIComponent(brandId)}`;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Comments</h2>
          <p className="mt-1 text-sm text-muted-foreground">Comments on {brandName}&apos;s Instagram posts and what Nekter answered.</p>
        </div>
        <div className="flex items-center gap-3">
          {data?.settings.enabled && <AutoReplyToggle brandId={brandId} mode={data.settings.mode} canEdit={data.canEdit} />}
          <Button asChild size="sm" variant="ghost" className="text-muted-foreground">
            <Link href={settingsHref}>Settings</Link>
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading comments">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
      ) : !data ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load comments.</p>
          <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : !data.settings.enabled ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p>Comment replies are turned off for this brand.</p>
          {data.canEdit && (
            <Link href={settingsHref} className="mt-2 inline-block text-primary underline-offset-4 hover:underline">
              Turn them on in Settings
            </Link>
          )}
        </div>
      ) : (
        <>
          {data.blocker && <BlockerNotice blocker={data.blocker} />}
          <ActivityList
            brandId={brandId}
            activity={data.activity}
            canEdit={data.canEdit}
            ready={data.ready}
            asOf={data.asOf}
            now={dataUpdatedAt}
            focus={focus}
            more={{ hasMore: hasNextPage, busy: isFetching, loading: isFetchingNextPage, failed: isFetchNextPageError, load: loadMore }}
          />
        </>
      )}
    </div>
  );
}
