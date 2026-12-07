import { applySlideOrder } from "./slide-order";
import { updateUploadedCut } from "./stores/cloud";
import type { CutScope, ReelCutView } from "./stores/types";

/**
 * Saves a new slide order on the row under its lock. Like a caption edit it changes the cut in place: same version, no new
 * history entry. The rules are in ./slide-order.ts.
 */
export function reorderSlides(scope: CutScope, ref: string, order: string[], admin: boolean): Promise<ReelCutView> {
  return updateUploadedCut(scope, ref, (c) => applySlideOrder(c, order), admin);
}
