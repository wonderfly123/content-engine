/** Where the opening text sits on a cut and how long it stays: one rule for the review dialog, the clip editor and the accept route. */
export interface HookPlacement {
  /** How long the text shows from the start of the video. */
  seconds: number;
  /** Centre of the text as a percentage of the frame width. */
  x: number;
  /** Centre of the text as a percentage of the frame height. */
  y: number;
}

export const HOOK_MIN_SECONDS = 0.5;
export const HOOK_MAX_SECONDS = 10;
export const DEFAULT_HOOK_PLACEMENT: HookPlacement = { seconds: 3, x: 50, y: 20 };

const HOOK_X_RANGE = [10, 90] as const;
const HOOK_Y_RANGE = [5, 95] as const;

const round1 = (n: number) => Math.round(n * 10) / 10;
const within = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Snapped to 0.1 s, within 0.5 to 10 s, and never longer than the cut. */
export function clampHookSeconds(seconds: number, cutSeconds: number): number {
  const snapped = round1(Number.isFinite(seconds) ? seconds : DEFAULT_HOOK_PLACEMENT.seconds);
  const capped = Math.min(HOOK_MAX_SECONDS, Math.max(HOOK_MIN_SECONDS, snapped));
  return Number.isFinite(cutSeconds) && cutSeconds > 0 ? Math.min(round1(cutSeconds), capped) : capped;
}

/** Keeps the text's centre inside the frame (x 10 to 90, y 5 to 95), rounded to 0.1. */
export function clampHookPos(x: number, y: number): { x: number; y: number } {
  return {
    x: round1(within(Number.isFinite(x) ? x : DEFAULT_HOOK_PLACEMENT.x, ...HOOK_X_RANGE)),
    y: round1(within(Number.isFinite(y) ? y : DEFAULT_HOOK_PLACEMENT.y, ...HOOK_Y_RANGE)),
  };
}

/** A full placement from untrusted input: finite numbers only, otherwise null. Values are clamped. */
export function parseHookPlacement(input: unknown, cutSeconds: number): HookPlacement | null {
  if (typeof input !== "object" || input === null) return null;
  const { seconds, x, y } = input as Record<string, unknown>;
  if (![seconds, x, y].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { seconds: clampHookSeconds(seconds as number, cutSeconds), ...clampHookPos(x as number, y as number) };
}

/** The placement stored on a cut, with defaults for whatever was never set. */
export function placementOf(cut: { hookSeconds?: number; hookPos?: { x: number; y: number } }, cutSeconds: number): HookPlacement {
  return {
    seconds: clampHookSeconds(cut.hookSeconds ?? DEFAULT_HOOK_PLACEMENT.seconds, cutSeconds),
    ...clampHookPos(cut.hookPos?.x ?? DEFAULT_HOOK_PLACEMENT.x, cut.hookPos?.y ?? DEFAULT_HOOK_PLACEMENT.y),
  };
}

export const samePlacement = (a: HookPlacement, b: HookPlacement): boolean => a.seconds === b.seconds && a.x === b.x && a.y === b.y;
