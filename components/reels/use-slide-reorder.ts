"use client";

import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useCan } from "@/lib/stores/brand-store";
import { cutIds, send } from "./shared";

/**
 * What a picture screen passes to SlideViewer as `onReorder`: undefined for someone who cannot edit (the server refuses
 * them too), otherwise a call that saves the new order, refreshes the cuts, and toasts a refusal before rethrowing so the
 * viewer puts the old order back. Only the screens for Review and edit and Final review use it; a scheduled cut gets none.
 */
export function useSlideReorder(cut: ReelCutView): ((order: string[]) => Promise<void>) | undefined {
  const canEdit = useCan("edit");
  const qc = useQueryClient();
  if (!canEdit || cut.kind !== "carousel" || cut.slides.length < 2) return undefined;
  return async (order) => {
    try {
      await send("/api/reels/slides", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cutIds(cut), order }) });
      await qc.invalidateQueries({ queryKey: ["reels"] });
    } catch (e) {
      toast.error((e as Error).message);
      void qc.invalidateQueries({ queryKey: ["reels"] });
      throw e;
    }
  };
}
