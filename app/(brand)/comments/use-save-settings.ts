"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { CommentRepliesChange } from "@/lib/comment-replies/types";
import { commentRepliesRequest } from "./api";
import { firstPage, withSaved, withSettings, type CommentPages } from "./cache";
import { commentRepliesKey } from "./use-comment-replies";

/** Saves a switch at once: shown right away, put back with a message if the save fails. */
export function useSaveSettings(brandId: string) {
  const qc = useQueryClient();
  const key = commentRepliesKey(brandId);
  const patch = (next: CommentRepliesChange) =>
    qc.setQueryData<CommentPages>(key, (old) => old && withSettings(old, next));

  return useMutation({
    mutationFn: (change: CommentRepliesChange) => commentRepliesRequest(brandId, change),
    onMutate: async (change) => {
      await qc.cancelQueries({ queryKey: key });
      const cached = qc.getQueryData<CommentPages>(key);
      const settings = cached && firstPage(cached).settings;
      const previous: CommentRepliesChange | undefined =
        settings && (change.enabled !== undefined ? { enabled: settings.enabled } : { mode: settings.mode });
      patch(change);
      return { previous };
    },
    onSuccess: (next, change) => {
      qc.setQueryData<CommentPages>(key, (old) => old && withSaved(old, next));
      if (change.enabled === undefined) return;
      // The brand list feeds the sidebar, so Comments appears or goes without a reload.
      qc.setQueryData<{ brands: Array<{ id: string; commentRepliesEnabled?: boolean }> }>(["brands"], (list) =>
        list && { ...list, brands: list.brands.map((b) => (b.id === brandId ? { ...b, commentRepliesEnabled: next.settings.enabled } : b)) },
      );
      void qc.invalidateQueries({ queryKey: ["brands"] });
      void qc.invalidateQueries({ queryKey: ["alerts"] });
    },
    onError: (e, _change, context) => {
      if (context?.previous) patch(context.previous);
      toast.error((e as Error).message);
    },
  });
}
