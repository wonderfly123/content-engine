/**
 * Small display rules for the review pages, pure so they can be tested: how a job slug reads as a heading, how long a cut
 * is said to be, which words count as the reviewer's own opening text, and the open cut in the page address.
 */

const digits = (t: string) => /^\d+$/.test(t);

/** A trailing run of tokens that reads as a date: 12-5, 2026-12-05, 12-5-2026, 20261205. */
function isDateRun(run: string[]): boolean {
  if (run.length === 1) return run[0].length === 6 || run[0].length === 8;
  return run.length <= 3 && run.every((t) => t.length <= 2 || t.length === 4);
}

/** "bloomingdales-christmas-hot-cocoa-12-5" as "Bloomingdales christmas hot cocoa": no trailing date, spaces, sentence case. */
export function humanizeJob(slug: string): string {
  const tokens = slug.split(/[-_]+/).filter(Boolean);
  let end = tokens.length;
  while (end > 1 && digits(tokens[end - 1])) end--;
  const run = tokens.slice(end);
  const kept = run.length > 0 && isDateRun(run) ? tokens.slice(0, end) : tokens;
  const text = kept.join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : slug;
}

/** Whole seconds, "21s", never "21.067s". */
export const secondsLabel = (seconds: number): string => `${Math.round(Number.isFinite(seconds) ? seconds : 0)}s`;

/** What goes in the "Or write your own" box: nothing when the chosen text is one of the options (or empty). */
export function ownHookText(options: readonly string[], value: string): string {
  const t = value.trim();
  return !t || options.includes(t) ? "" : value;
}

export const CUT_PARAM = "cut";

/** The open cut named by the page address, or null. */
export function cutFromParams(params: URLSearchParams | string): string | null {
  const p = typeof params === "string" ? new URLSearchParams(params) : params;
  return p.get(CUT_PARAM) || null;
}

/** The query string with the open cut set (or removed when null); every other parameter (brand=...) is kept. */
export function withCut(params: URLSearchParams | string, key: string | null): string {
  const p = new URLSearchParams(typeof params === "string" ? params : params.toString());
  if (key) p.set(CUT_PARAM, key);
  else p.delete(CUT_PARAM);
  return p.toString();
}

/** The query string for a new brand on the same page: the brand set, page-specific parameters dropped. */
export function withBrand(params: URLSearchParams | string, slug: string): string {
  const p = new URLSearchParams(typeof params === "string" ? params : params.toString());
  p.delete(CUT_PARAM);
  p.set("brand", slug);
  return p.toString();
}

/** What a video cut's sound is, for its badge and subtitle. */
interface VoiceFacts { mode: "music" | "voice"; recorded: boolean; script?: string }

/**
 * A voice-over is something the reviewer records: only a cut the editor wrote a voice-over script for asks for one.
 * A "talking" cut (mode voice, no script) already has the speaker's own audio and needs nothing recorded.
 */
export const asksForVoiceOver = (cut: VoiceFacts): boolean => cut.mode === "voice" && !cut.recorded && Boolean(cut.script?.trim());

/** "voice-over" when one is recorded or asked for, "talking" for a cut with its own speech, "no voice-over" otherwise. */
export function soundLabel(cut: VoiceFacts): string {
  if (cut.recorded || asksForVoiceOver(cut)) return "voice-over";
  return cut.mode === "voice" ? "talking" : "no voice-over";
}
