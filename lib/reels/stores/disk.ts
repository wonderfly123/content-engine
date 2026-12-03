/**
 * The owner's local cuts (`<jobs>/<job>/_cuts/review.json`) behind the same interface as uploaded cuts.
 * It only delegates to lib/reels/store.ts, which is unchanged; the platform-admin check stays in the
 * routes (`requireLocalReels`). A disk cut's `ref` here is "<job>/<cut id>".
 */
import { deleteCut, listCuts, readManifest, updateCut, type ReelCutView as DiskCutView } from "@/lib/reels/store";
import type { CutScope, ReelCutView, ReelStore } from "./types";

export const asDiskView = (cut: DiskCutView): ReelCutView => ({ ...cut, source: "disk" });

function split(ref: string): { job: string; id: string } {
  const at = ref.indexOf("/");
  if (at <= 0) throw new Error("cut not found");
  return { job: ref.slice(0, at), id: ref.slice(at + 1) };
}

export const diskStore: ReelStore = {
  list: async (scope: CutScope) => (await listCuts(scope.slug)).map(asDiskView),
  get: async (scope, ref) => {
    const { job, id } = split(ref);
    const m = await readManifest(job).catch(() => null);
    const cut = m && m.brand === scope.slug ? m.cuts.find((c) => c.id === id) : undefined;
    return cut && m ? asDiskView({ ...cut, job: m.job, brand: m.brand }) : null;
  },
  update: async (_scope, ref, change) => {
    const { job, id } = split(ref);
    return asDiskView(await updateCut(job, id, change));
  },
  remove: (_scope, ref, allowed) => {
    const { job, id } = split(ref);
    return deleteCut(job, id, allowed);
  },
  mediaUrl: async (_scope, ref, file) => {
    const { job } = split(ref);
    return `/api/reels/media?job=${encodeURIComponent(job)}&file=${encodeURIComponent(file)}`;
  },
};
