"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { cutsKey } from "@/lib/instagram/grid-client";
import type { CutPlan } from "@/lib/reels/plan";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { send } from "@/components/reels/shared";

const SET_PLAN = ["set-plan"] as const;

/**
 * Sets or clears one cut's plan, optimistically: the cut moves in the cached list at once (so a drag lands where it
 * was dropped), the request runs, and a refusal puts it back with the server's sentence. The list is read again once
 * the last of several quick changes has settled, so an older answer cannot pull a tile back mid-drag.
 */
export function useSetPlan(slug: string | undefined) {
  const qc = useQueryClient();
  const key = cutsKey(slug);
  return useMutation({
    mutationKey: SET_PLAN,
    mutationFn: ({ ref, plan }: { ref: string; plan: CutPlan | null }) =>
      send("/api/reels", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref, action: "set_plan", plan }) }),
    onMutate: async ({ ref, plan }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ReelCutView[]>(key);
      qc.setQueryData<ReelCutView[]>(key, (cuts) => cuts?.map((c) => (c.ref === ref ? { ...c, plan: plan ?? undefined } : c)));
      return { before };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
      toast.error((err as Error).message);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: SET_PLAN }) <= 1) void qc.invalidateQueries({ queryKey: ["reels"] });
    },
  });
}
