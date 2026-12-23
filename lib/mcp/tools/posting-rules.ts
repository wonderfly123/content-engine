/**
 * The pure rules of the posting tools (./posting.ts): why a cut is not accepted over a person's work, when a row says
 * to post (always with a time zone that is stated, never the server's own), and which errors are sentences written for
 * a person. Nothing here reads or writes anything.
 */
import { zonedInstant } from "@/lib/conversations/post-time";
import { RENDER_NOT_SET_UP } from "@/lib/media/render-worker";
import { ACCEPT_ALREADY_IN, RENDERING_NOW } from "@/lib/reels/cloud-clips";
import { COVER_CHANGED, COVER_PHOTO_GONE, COVER_PHOTO_NO_COPY } from "@/lib/reels/cover-photo";
import { PICTURES_ACCEPT_IN, PICTURES_FIT_NEEDS_NEW_SERVICE, PICTURES_FRAME_NEEDS_NEW_SERVICE, PICTURES_NEED_NEW_SERVICE, PICTURES_STORY_NEEDS_NEW_SERVICE, PICTURES_TEXT_CHANGED } from "@/lib/reels/picture-render-rules";
import { isPlanDate, isPlanTime, type CutPlan } from "@/lib/reels/plan";
import { PICTURES_ADDING } from "@/lib/reels/slide-pictures";
import { NEEDS_LOCAL, NO_CLIP_LIST_EXTRAS, inFirstReview } from "@/lib/reels/stores/refusals";
import type { UploadedCut } from "@/lib/reels/stores/types";

export const NOT_IN_REVIEW = "That cut is not in this brand's review.";
export const ROW_FAILED = "Something went wrong with this cut. Try again in a moment.";
export const CHANGES_ASKED =
  "A person asked for changes on this cut (a note, a clip note or a trim), and accepting would clear them. Make the changes and upload a new version, or have the person accept it in the app.";
export const VOICE_IN_APP = "This cut has a voice-over recorded in the app, and accepting it from here would remove it. The person accepts this one in the app.";
export const NOT_WAITING = "This cut is not waiting for review.";

/** Why Claude may not accept this cut, or null. Accept would silently clear each of these. */
export function acceptRefusal(cut: UploadedCut): string | null {
  if (cut.changesRequested) return CHANGES_ASKED;
  if (!inFirstReview(cut.stage)) return NOT_WAITING;
  if (cut.note?.trim() || cut.clipNotes?.length || cut.edits) return CHANGES_ASKED;
  if (cut.clips?.voice || cut.clips?.voiceUpload || cut.local?.voiceover) return VOICE_IN_APP;
  return null;
}

/** How far ahead "now" schedules: the app refuses a time less than a minute away. */
export const NOW_LEAD_MS = 2 * 60_000;

const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** ISO 8601 with an explicit offset or Z, on a real day; null otherwise (a time with no offset would be read as the server's). */
export function offsetInstant(value: string): Date | null {
  const m = INSTANT.exec(value.trim());
  if (!m || !isPlanDate(m[1]) || !isPlanTime(m[2])) return null;
  const at = new Date(value.trim());
  return Number.isNaN(at.getTime()) ? null : at;
}

/** An IANA zone name ("America/Chicago", "UTC"); abbreviations and bare offsets are refused. */
export function isTimeZone(value: string): boolean {
  if (value !== "UTC" && !value.includes("/")) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The wall clock of an instant in a zone, as a person reads it: "Tue, Jan 5, 2027, 9:00 AM CST". */
export const wallClock = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);

export interface TimingInput {
  when?: string;
  now?: boolean;
  use_plan?: boolean;
  time_zone?: string;
}

/** The instant a row asks to post at, or the problem in plain words. */
export function timingOf(row: TimingInput, plan: CutPlan | undefined, now: Date): { ok: true; at: Date } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem });
  if ([row.when !== undefined, row.now === true, row.use_plan === true].filter(Boolean).length !== 1) return bad("Give exactly one of when, now: true or use_plan: true.");
  if (row.time_zone !== undefined && !isTimeZone(row.time_zone)) return bad("time_zone must be an IANA time zone name, such as America/Chicago.");
  let at: Date | null;
  if (row.now) at = new Date(now.getTime() + NOW_LEAD_MS);
  else if (row.when !== undefined) {
    at = offsetInstant(row.when);
    if (!at) return bad("when must be ISO 8601 with an offset or Z, such as 2027-03-05T09:00:00-06:00.");
  } else {
    if (!row.time_zone) return bad("use_plan needs time_zone: ask the person which time zone the plan's times are in.");
    if (!plan) return bad("This cut has no posting plan. Give when, or plan it first with set_cut_plans.");
    at = zonedInstant(plan.date, plan.time, row.time_zone);
    if (!at) return bad(`The plan's time (${plan.date} ${plan.time}) does not exist in ${row.time_zone}: the clocks skip it that day. Pick another time.`);
  }
  if (at.getTime() < now.getTime() + 60_000) return bad("That time is in the past. Posts publish as soon as they are due.");
  return { ok: true, at };
}

/**
 * The sentences the accept and schedule code throws as plain Errors that are meant for the person. Anything not listed
 * (a database or storage error) is never shown: it is logged and answered with a general sentence.
 */
const SENTENCES = new Set<string>([
  "this cut is not waiting for review",
  "this cut is not ready for final approval",
  "the scheduled time is in the past",
  "the clips changed; reload and try again",
  "The captions changed meanwhile. Accept again.",
  "A newer recording was started. Accept again.",
  "The new video just finished. Press Accept again.",
  "This organization is out of storage, so the edit cannot be rendered. Archive or delete files, then try again.",
  "This organization is out of storage, so the text cannot be put on the pictures. Archive or delete files, then try again.",
  RENDERING_NOW, ACCEPT_ALREADY_IN, RENDER_NOT_SET_UP, NO_CLIP_LIST_EXTRAS,
  PICTURES_ACCEPT_IN, PICTURES_ADDING, PICTURES_TEXT_CHANGED, PICTURES_NEED_NEW_SERVICE, PICTURES_FRAME_NEEDS_NEW_SERVICE, PICTURES_FIT_NEEDS_NEW_SERVICE, PICTURES_STORY_NEEDS_NEW_SERVICE,
  COVER_CHANGED, COVER_PHOTO_GONE, COVER_PHOTO_NO_COPY,
  ...Object.values(NEEDS_LOCAL),
]);
/** Sentences with a part that varies: a missing clip, and the render service not taking a job. */
const PATTERNS = [/^(A clip|Clip \d+) is no longer in this brand's library, so the cut cannot be rendered\. /, /^The render service (refused|did not|could not)/];

export const isSentence = (message: string): boolean => SENTENCES.has(message) || PATTERNS.some((p) => p.test(message));

/** A domain sentence as Claude shows it: a capital first and a full stop. */
export function sentence(message: string): string {
  const s = message.charAt(0).toUpperCase() + message.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
