/**
 * Which cuts each review page lists (app/(brand)/instagram/[stage]/page.tsx), pure so it can be tested.
 *
 *   claude -> Claude queue: cuts sent back from the first review, read-only until a new version comes in.
 *   cuts   -> Review and edit: cuts waiting for the first review, not sent back and not already accepted.
 *   final  -> Final review: cuts in Final review, with the editor or scheduled; and accepted cuts still being finished in
 *             the background (`finishing`, lib/reels/accept-queue.ts), shown as tiles that cannot be opened yet.
 */
import type { ReelCutView } from "./stores/types";

export type ReviewPage = "claude" | "cuts" | "final";

type ListedCut = Pick<ReelCutView, "stage" | "changesRequested" | "finishing">;

/** The stages each page shows, in the order they are listed. */
export const PAGE_STAGES: Record<ReviewPage, readonly string[]> = {
  claude: ["cut_review", "voiceover"],
  // "voiceover" is the old separate recording stage; cuts left there finish in the same combined step.
  cuts: ["cut_review", "voiceover"],
  final: ["final_review", "editing", "scheduled"],
};

export const inFirstReview = (cut: Pick<ReelCutView, "stage">): boolean => cut.stage === "cut_review" || cut.stage === "voiceover";

/** Sent back from the first review: with the editor until the notes are cleared. */
export const sentBack = (cut: ListedCut): boolean => inFirstReview(cut) && Boolean(cut.changesRequested) && !cut.finishing;

/** Accepted on Review and edit and being finished in the background: listed in Final review, not openable yet. */
export const finishingInBackground = (cut: ListedCut): boolean => inFirstReview(cut) && Boolean(cut.finishing);

/** Whether a page lists the cut. */
export function listedOn(page: ReviewPage, cut: ListedCut): boolean {
  if (page === "claude") return sentBack(cut);
  if (page === "cuts") return inFirstReview(cut) && !sentBack(cut) && !cut.finishing;
  return PAGE_STAGES.final.includes(cut.stage) || finishingInBackground(cut);
}

/** Where a listed cut sorts on its page: by stage; a cut being finished goes first, with the Final review ones. */
export const stageOrder = (page: ReviewPage, cut: ListedCut): number => (finishingInBackground(cut) ? -1 : PAGE_STAGES[page].indexOf(cut.stage));

/** How many cuts the Claude queue holds (shown on Review and edit). */
export const claudeQueueCount = (cuts: readonly ListedCut[]): number => cuts.filter(sentBack).length;

/** Whether a listed cut may be opened: one being finished cannot be approved or scheduled until its video lands. */
export const canOpen = (cut: ListedCut): boolean => !cut.finishing;
