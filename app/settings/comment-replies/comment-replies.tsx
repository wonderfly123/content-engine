"use client";

import Link from "next/link";
import { BlockerNotice } from "@/app/(brand)/comments/blocker-notice";
import { useCommentReplies } from "@/app/(brand)/comments/use-comment-replies";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { GuidanceCard } from "./guidance-card";
import { ReplySwitchCard } from "./reply-switch-card";

/** Settings > Comment replies: whether Nekter answers this brand's Instagram comments, and how. */
export function CommentReplies({ brandId, brandName }: { brandId: string; brandName: string }) {
  const { data, isLoading, refetch, isFetching } = useCommentReplies(brandId);

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">Comment replies</h3>
        <p className="text-sm text-muted-foreground">
          Nekter answers the comments on {brandName}&apos;s Instagram posts, in the brand&apos;s voice.
        </p>
      </div>

      {isLoading ? (
        <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading comment replies">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
        </div>
      ) : !data ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load comment replies.</p>
          <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {!data.canEdit && <p className="text-sm text-muted-foreground">Only a brand admin can change this.</p>}
          {data.blocker && <BlockerNotice blocker={data.blocker} />}
          <ReplySwitchCard brandId={brandId} settings={data.settings} canEdit={data.canEdit} />
          {data.settings.enabled && (
            <p className="text-sm text-muted-foreground">
              Comments and replies show up under{" "}
              <Link href="/comments" className="text-primary underline-offset-4 hover:underline">
                Comments
              </Link>{" "}
              in the sidebar.
            </p>
          )}
          <GuidanceCard brandId={brandId} brandName={brandName} saved={data.settings.guidance} canEdit={data.canEdit} />
        </>
      )}
    </div>
  );
}
