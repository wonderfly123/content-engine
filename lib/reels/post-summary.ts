import type { ReelMode } from "./placement";

/** The three tabs of Final review and the Plan panel. */
export type PostTab = "post" | "caption" | "people" | "changes";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jan 14, 11:00 AM" in local time, or null for an empty or invalid time. */
export function shortWhen(when: Date | string | null | undefined): string | null {
  if (!when) return null;
  const d = typeof when === "string" ? new Date(when) : when;
  if (Number.isNaN(d.getTime())) return null;
  const h = d.getHours();
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hour}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The short name of where a video goes, as the summary line says it. */
export function whereLabel(mode: ReelMode): string {
  switch (mode) {
    case "reels-only": return "Reels tab only";
    case "trial-manual":
    case "trial-auto": return "Trial Reel";
    case "story": return "Story";
    default: return "Reels and grid";
  }
}

/**
 * The one line above the actions: "Jan 14, 11:00 AM · Reels and grid · 1 collab · 2 tagged".
 * Collabs and tags are left out when there are none. A Story never has collabs, and its tags read as "mentioned".
 */
export function summaryLine({ when, where, collabs, tags }: { when: Date | string | null | undefined; where: string; collabs: number; tags: number }): string {
  const story = where === "Story";
  const parts = [shortWhen(when) ?? "No time yet", where];
  if (!story && collabs > 0) parts.push(`${collabs} collab${collabs === 1 ? "" : "s"}`);
  if (tags > 0) parts.push(`${tags} ${story ? "mentioned" : "tagged"}`);
  return parts.join(" · ");
}

/** Which tab a failed action's message points at (caption, or collaborators and tags), so that tab can be opened. */
export function problemTab(message: string): PostTab | null {
  if (/caption/i.test(message)) return "caption";
  if (/collab|\btag(s|ged|ging)?\b|user_?tags|username|mentions?\b/i.test(message)) return "people";
  return null;
}
