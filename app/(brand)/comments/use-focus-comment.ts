"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { CommentReplyActivity } from "@/lib/comment-replies/types";
import { COMMENT_PARAM, commentTarget, focusStep, withoutComment } from "./focus";
import { pinComment } from "./pinned";

const HIGHLIGHT_MS = 4_000;

export interface CommentFocus {
  id: string;
}

/**
 * Follows ?comment=<replyId>: loads far enough to have the comment, says which row to scroll to and highlight, and
 * takes the parameter off the address. A comment that cannot be found is let go.
 */
export function useFocusComment(
  brandId: string,
  activity: CommentReplyActivity[] | undefined,
  reload: () => Promise<{ data?: { activity: CommentReplyActivity[] } }>,
): CommentFocus | null {
  const router = useRouter();
  const params = useSearchParams();
  const target = commentTarget(params.get(COMMENT_PARAM));
  const address = params.toString();
  const [focus, setFocus] = useState<CommentFocus | null>(null);
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (!target) {
      asked.current = null;
      return;
    }
    const clear = () => router.replace(withoutComment(address), { scroll: false });
    const step = focusStep(target, activity?.map((a) => a.id), asked.current);
    if (step === "show") {
      pinComment(brandId, target);
      setFocus({ id: target });
      clear();
    } else if (step === "load") {
      asked.current = target;
      pinComment(brandId, target);
      // Found: the longer list arrives and the step above shows it.
      void reload().then((result) => {
        if (!result.data?.activity.some((a) => a.id === target)) clear();
      });
    }
  }, [target, address, activity, brandId, reload, router]);

  useEffect(() => {
    if (!focus) return;
    const timer = setTimeout(() => setFocus(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [focus]);

  return focus;
}
