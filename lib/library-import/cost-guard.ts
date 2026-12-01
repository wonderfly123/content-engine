/**
 * The run's tagging budget. Reserve before a call, settle after it, so concurrent files can never overshoot:
 * a reservation is refused when what was spent, plus what other files have reserved, plus this call's
 * projection would pass the ceiling. A refusal is sticky, so the run winds down instead of flapping. Pure.
 */

/** Measured around $0.0046 for one Haiku 4.5 call on one image; the plan's estimate and the guard's reservation. */
export const ESTIMATED_IMAGE_TAG_USD = 0.004;
/** A contact sheet is a wider image: a little more input. */
export const ESTIMATED_VIDEO_TAG_USD = 0.0046;
/** What one run may spend on tagging unless --max-cost says otherwise. */
export const DEFAULT_MAX_COST_USD = 15;

/** One small text-only call per new event, for its client and type. */
export const ESTIMATED_EVENT_FACTS_USD = 0.0008;

/** Logos are brand files, not footage: they are never sent to the AI. */
export const estimateTagUsd = (kind: "image" | "video" | "logo" | "graphic"): number =>
  kind === "logo" ? 0 : kind === "video" ? ESTIMATED_VIDEO_TAG_USD : ESTIMATED_IMAGE_TAG_USD;

export class CostGuard {
  private spent = 0;
  private reserved = 0;
  private stopped = false;

  constructor(private readonly maxUsd: number) {
    if (!Number.isFinite(maxUsd) || maxUsd < 0) throw new Error("The cost ceiling must be a number of dollars, zero or more.");
  }

  get spentUsd(): number {
    return this.spent;
  }
  get hitCeiling(): boolean {
    return this.stopped;
  }

  /** True and the amount is held until settle or release; false once the ceiling would be passed. */
  tryReserve(projectedUsd: number): boolean {
    if (this.stopped) return false;
    if (this.spent + this.reserved + projectedUsd > this.maxUsd) {
      this.stopped = true;
      return false;
    }
    this.reserved += projectedUsd;
    return true;
  }

  /** The call finished: drop the reservation and count what it really cost. */
  settle(projectedUsd: number, actualUsd: number): void {
    this.reserved = Math.max(0, this.reserved - projectedUsd);
    this.spent += actualUsd;
  }

  /** The file ended before any call: drop the reservation, count nothing. */
  release(projectedUsd: number): void {
    this.reserved = Math.max(0, this.reserved - projectedUsd);
  }

  /** Whether one more call of this size fits (asked before retrying a bad answer, which is billed again). */
  canSpend(usd: number): boolean {
    return !this.stopped && this.spent + this.reserved + usd <= this.maxUsd;
  }
}
