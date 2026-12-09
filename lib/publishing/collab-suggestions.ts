/**
 * Who to suggest in "Collab with": the accounts of the events the cut's footage came from, then the people on screen.
 * Pure and safe for the browser: the server loads the facts (lib/assets/instagram-accounts.ts loadCutSuggestions) and this orders them.
 */
import { MAX_COLLABORATORS, cleanUsername, isUsername, splitCollaborators } from "./collaborators";

/** The most Instagram accounts one event holds. */
export const MAX_EVENT_HANDLES = 10;

export type HandlesResult = { ok: true; handles: string[] } | { ok: false; problem: string };

/**
 * What a person typed into an "Instagram accounts" (event) or "Instagram" (person) field, as clean usernames in the order
 * typed: commas, spaces or new lines between them, a leading "@" allowed, repeats dropped. The problem in plain words when
 * one is not a username or there are too many. Blank is fine (none).
 */
export function parseHandles(input: string | readonly string[] | null | undefined, max = MAX_EVENT_HANDLES): HandlesResult {
  const raw = typeof input === "string" ? splitCollaborators(input) : [...(input ?? [])];
  const handles: string[] = [];
  for (const item of raw) {
    const name = cleanUsername(item);
    if (!name || handles.includes(name)) continue;
    if (!isUsername(name)) {
      return { ok: false, problem: `"${item.trim()}" is not an Instagram username. Use letters, numbers, periods and underscores, up to 30, with no period at the start or end.` };
    }
    handles.push(name);
  }
  if (handles.length > max) return { ok: false, problem: `Add up to ${max} accounts.` };
  return { ok: true, handles };
}

/** An event whose footage the cut uses: its accounts in the saved order (client's first) and how many of the cut's clips came from it. */
export interface SuggestionEvent {
  name: string;
  client: string | null;
  instagramHandles: readonly string[];
  clipCount: number;
}

/** A person tagged on the cut's footage, with how much of the cut they are in (clips, or seconds on screen). */
export interface SuggestionPerson {
  name: string;
  instagramHandle: string | null;
  clipCount: number;
  seconds?: number;
}

export interface CollabSuggestion {
  /** Clean username, no "@". */
  handle: string;
  /** Why it is suggested: "Client · Event name", "Event name" or "On screen · Person name". */
  reason: string;
}

/**
 * The ordered, de-duplicated suggestions. Event accounts first: events with the most of the cut's clips first, and inside
 * an event the saved order (the first account is the client's). Then people's accounts, the most on screen first. Invalid
 * handles and people without one are skipped; an account that shows up twice keeps its first (best) place.
 */
export function buildSuggestions(events: readonly SuggestionEvent[], people: readonly SuggestionPerson[]): CollabSuggestion[] {
  const out: CollabSuggestion[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined, reason: string) => {
    const handle = cleanUsername(raw ?? "");
    if (!handle || !isUsername(handle) || seen.has(handle)) return;
    seen.add(handle);
    out.push({ handle, reason });
  };
  const byClips = events.map((e, i) => ({ e, i })).sort((a, b) => b.e.clipCount - a.e.clipCount || a.i - b.i);
  for (const { e } of byClips) {
    e.instagramHandles.forEach((h, idx) => add(h, idx === 0 ? `Client · ${e.name}` : e.name));
  }
  const byScreen = people.map((p, i) => ({ p, i })).sort((a, b) => b.p.clipCount - a.p.clipCount || (b.p.seconds ?? 0) - (a.p.seconds ?? 0) || a.i - b.i);
  for (const { p } of byScreen) add(p.instagramHandle, `On screen · ${p.name}`);
  return out;
}

/**
 * What the "Collab with" field starts with. `current` is the cut's saved collaborators: undefined or null means nobody has
 * chosen yet, so the first 3 suggestions fill it. An empty list or any list is Jordan's choice and is never overwritten.
 */
export function autofill(current: readonly string[] | null | undefined, suggestions: readonly CollabSuggestion[]): string[] {
  if (current != null) return [...current];
  return suggestions.slice(0, MAX_COLLABORATORS).map((s) => s.handle);
}
