"use client";

import Link from "next/link";
import { STATUS_LABELS } from "@/app/(brand)/comments/status";
import { useOpenComments } from "@/components/alerts/use-open-comments";
import type { WaitingCommentPreview } from "@/lib/comment-replies/types";

interface Props {
  brandId: string | null;
  comments: WaitingCommentPreview[];
  /** All that wait, the listed ones included. */
  waiting: number;
  onNavigate?: () => void;
}

/** The newest waiting comments under their alert; each goes to its row on the Comments page. */
export function CommentPreviews({ brandId, comments, waiting, onNavigate }: Props) {
  const openComments = useOpenComments();
  return (
    <>
      <ul className="mt-1 flex flex-col" role="list">
        {comments.map((c) => (
          <li key={c.id}>
            <Link
              href={`/comments?comment=${encodeURIComponent(c.id)}`}
              className="-mx-2 block rounded-md px-2 py-1.5 text-xs hover:bg-accent"
              onClick={() => {
                openComments(brandId);
                onNavigate?.();
              }}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate font-medium">@{c.username}</span>
                <span className="shrink-0 text-muted-foreground">{STATUS_LABELS[c.status]}</span>
              </span>
              <span className="block truncate text-muted-foreground">{c.text}</span>
            </Link>
          </li>
        ))}
      </ul>
      {waiting > comments.length && <p className="mt-1 text-xs text-muted-foreground">and {waiting - comments.length} more</p>}
    </>
  );
}
