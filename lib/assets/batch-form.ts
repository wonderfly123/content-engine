/** The upload panel's batch form (set once for the whole batch): what it holds and the payloads it builds. Pure, no React. */
import { normaliseName } from "./event-names";

export interface BatchForm {
  eventName: string;
  client: string;
  eventType: string;
  /** YYYY-MM-DD or "". */
  eventDate: string;
  source: "" | "iphone" | "pro_camera";
  /** Terms of the brand's fixed tag list that apply to every file. */
  tags: string[];
}

export const emptyForm = (): BatchForm => ({ eventName: "", client: "", eventType: "", eventDate: "", source: "", tags: [] });

export interface EventFacts {
  id: string;
  name: string;
  client: string | null;
  eventType: string | null;
  eventDate: string | null;
}

/** The event with this name (case, punctuation and spacing aside), or null. */
export function findEvent(events: readonly EventFacts[], name: string): EventFacts | null {
  const n = normaliseName(name);
  return n ? (events.find((e) => normaliseName(e.name) === n) ?? null) : null;
}

/** The form's event fields filled from an existing event's current values (the person can then edit them). */
export function withEventValues(form: BatchForm, e: EventFacts | null): BatchForm {
  return e ? { ...form, eventName: e.name, client: e.client ?? "", eventType: e.eventType ?? "", eventDate: e.eventDate ?? "" } : form;
}

/** The fields of an existing event the person changed in the form (sent to PATCH /api/assets/events/[id], which marks them human-edited). Empty when nothing changed. */
export function eventChanges(e: EventFacts, form: BatchForm): Partial<Record<"client" | "eventType" | "eventDate", string | null>> {
  const out: Partial<Record<"client" | "eventType" | "eventDate", string | null>> = {};
  const pairs = [["client", e.client, form.client.trim()], ["eventType", e.eventType, form.eventType], ["eventDate", e.eventDate, form.eventDate]] as const;
  for (const [key, before, now] of pairs) if ((before ?? "") !== now) out[key] = now === "" ? null : now;
  return out;
}

/**
 * The extra fields of the upload's start call. An existing event's facts are edited through its own PATCH, so only a NEW
 * event carries them here (the server applies them when it creates the event, marked as the person's). The source and the
 * batch tags apply to every file.
 */
export function startFields(form: BatchForm, existing: boolean): { eventName: string | null; eventFacts?: { client?: string; eventType?: string; eventDate?: string }; source?: "iphone" | "pro_camera"; tags?: string[] } {
  const name = form.eventName.trim();
  const facts: { client?: string; eventType?: string; eventDate?: string } = {};
  if (name && !existing) {
    if (form.client.trim()) facts.client = form.client.trim();
    if (form.eventType) facts.eventType = form.eventType;
    if (form.eventDate) facts.eventDate = form.eventDate;
  }
  return {
    eventName: name || null,
    ...(Object.keys(facts).length ? { eventFacts: facts } : {}),
    ...(form.source ? { source: form.source } : {}),
    ...(form.tags.length ? { tags: form.tags } : {}),
  };
}

export type NameCheck =
  | { state: "idle" }
  | { state: "checking"; name: string }
  | { state: "duplicate"; name: string; match: string }
  | { state: "suggestion"; name: string; suggested: string; reason: string; client: string | null; eventType: string | null }
  | { state: "done"; name: string };

/** True when a typed, not-yet-existing name still needs the near-duplicate / cleaner check before uploading. */
export function needsNameCheck(form: BatchForm, events: readonly EventFacts[], check: NameCheck): boolean {
  const name = form.eventName.trim();
  if (!name || findEvent(events, name)) return false;
  return !(check.state === "done" && check.name === name);
}
