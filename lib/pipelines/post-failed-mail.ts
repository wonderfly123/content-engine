/**
 * The email for a scheduled post that failed for the last time (it will not be retried). Pure: no database, no sending.
 * The caller (publish.ts) sends it with `sendAlertEmail`. Only the brand, time, caption opening and the recorded error
 * go in; alert-mail removes any signed link from the text.
 */

export const POST_FAILED_TIME_ZONE = "America/Los_Angeles";
const CAPTION_CHARS = 80;

export interface PostFailedInput {
  brandName: string;
  scheduledFor: Date | null;
  caption?: string | null;
  error: string;
  attempts: number;
  /** IANA zone the time is shown in. */
  timeZone?: string;
}

export interface PostFailedEmail {
  subject: string;
  lines: string[];
  link: string;
}

/** "Mon, Dec 14, 2026, 9:00 AM EST" in the given zone. */
export function formatScheduledTime(when: Date, timeZone: string = POST_FAILED_TIME_ZONE): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(when);
}

/** The first ~80 characters of a caption on one line, or null when there is none. */
export function captionOpening(caption: string | null | undefined): string | null {
  const flat = (caption ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length > CAPTION_CHARS ? `${flat.slice(0, CAPTION_CHARS).trimEnd()}...` : flat;
}

export function postFailedEmail(i: PostFailedInput): PostFailedEmail {
  const opening = captionOpening(i.caption);
  return {
    subject: `A post didn't go out: ${i.brandName}`,
    lines: [
      `Brand: ${i.brandName}`,
      ...(i.scheduledFor && !Number.isNaN(i.scheduledFor.getTime()) ? [`Scheduled for: ${formatScheduledTime(i.scheduledFor, i.timeZone)}`] : []),
      ...(opening ? [`Caption: ${opening}`] : []),
      `Error: ${i.error}`,
      `It was tried ${i.attempts} ${i.attempts === 1 ? "time" : "times"} and won't be retried.`,
    ],
    // Where the dashboard alerts card sends a failed post.
    link: "/calendar",
  };
}
