"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { bulkReplyRequest } from "./api";
import { bulkSummary, sendInBatches, type BulkProgress, type BulkTarget } from "./send-batches";
import { commentRepliesKey } from "./use-comment-replies";

/** Posts many drafted replies, with where it has got to and a line about how it ended. */
export function useBulkSend(brandId: string) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<BulkProgress | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: async (target: BulkTarget) => {
      let sentSoFar = "";
      try {
        return await sendInBatches(
          target,
          (action) => bulkReplyRequest(brandId, action),
          (next, tally) => {
            setProgress(next);
            if (next.done) sentSoFar = bulkSummary(tally);
          },
        );
      } catch (err) {
        if (sentSoFar) setResult(`${sentSoFar}. Sending stopped.`);
        throw err;
      }
    },
    onMutate: () => {
      setResult(null);
      setProgress(null);
    },
    onSuccess: (tally) => setResult(bulkSummary(tally)),
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: commentRepliesKey(brandId) });
      void qc.invalidateQueries({ queryKey: ["alerts"] });
    },
  });

  return { send: send.mutate, sending: send.isPending, progress, result };
}
