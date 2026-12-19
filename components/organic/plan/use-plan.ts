"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { cutsKey } from "@/lib/instagram/grid-client";
import type { CutPlan } from "@/lib/reels/plan";
import { localDay, newPlan, nextFreeFeedDay, type Planned } from "@/lib/reels/plan-layout";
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

/**
 * "Add to plan" for one cut: puts it on the next feed day nobody has taken yet. Used by the strip on the Plan page; a
 * refusal (for example a cut that cannot be planned) shows the reason instead.
 */
export function useAddToPlan(slug: string | undefined) {
  const setPlan = useSetPlan(slug);
  return (cut: ReelCutView, planned: readonly Planned[]) => {
    const p = newPlan(cut, nextFreeFeedDay(planned, localDay()), "feed");
    if (!p.ok) { toast.error(p.problem); return; }
    setPlan.mutate({ ref: cut.ref, plan: p.plan });
    toast.success(`Planned for ${p.plan.date}`);
  };
}
