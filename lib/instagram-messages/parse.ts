/** Meta's Instagram messaging payload turned into the events we store. Pure: no database, no network. */
import { z } from "zod";
import { cleanText, id, readChange, type InstagramChangeEvents } from "./parse-changes";

export interface InstagramMessageEvent {
  /** The brand's Instagram account id (`entry.id`). */
  igAccountId: string;
  /** The other person's Instagram-scoped id. */
  participantId: string;
  mid: string;
  fromUs: boolean;
  text: string;
  /** Only the types ("image", "share", "story_mention"); URLs are dropped here. */
  attachmentTypes: string[];
  deleted: boolean;
  sentAt: Date;
}

const envelope = z.object({ object: z.literal("instagram"), entry: z.array(z.unknown()) });
const entrySchema = z.object({
  id,
  time: z.number().positive().max(8.64e12).optional().catch(undefined),
  messaging: z.array(z.unknown()).optional().catch(undefined),
  changes: z.array(z.unknown()).optional().catch(undefined),
});
const eventSchema = z.object({
  sender: z.object({ id }),
  recipient: z.object({ id }),
  timestamp: z.number().int().positive().max(8.64e15),
  message: z.object({
    mid: z.string().min(1).max(1000),
    text: z.string().optional(),
    is_echo: z.boolean().optional(),
    is_deleted: z.boolean().optional(),
    attachments: z.array(z.unknown()).optional(),
  }),
});
const attachment = z.object({ type: z.string().regex(/^[a-z0-9_]{1,40}$/i) });

export interface ParsedInstagramPayload extends InstagramChangeEvents {
  events: InstagramMessageEvent[];
  ignored: number;
}

/** `entry.time` is in seconds; a value already in milliseconds is taken as it is, and a missing one means now. */
const entryTime = (time: number | undefined): Date => (time === undefined ? new Date() : new Date(time > 1e11 ? time : time * 1000));

/** `ignored` counts messaging events that are not messages (reads, reactions, postbacks), changes to fields we do not keep, and anything unreadable. */
export function parseInstagramPayload(payload: unknown): ParsedInstagramPayload {
  const events: InstagramMessageEvent[] = [];
  const changes: InstagramChangeEvents = { comments: [], mentions: [], stories: [] };
  let ignored = 0;
  const body = envelope.safeParse(payload);
  if (!body.success) return { events, ...changes, ignored };
  for (const rawEntry of body.data.entry) {
    const entry = entrySchema.safeParse(rawEntry);
    if (!entry.success) continue;
    const receivedAt = entryTime(entry.data.time);
    for (const raw of entry.data.changes ?? []) {
      if (!readChange(raw, entry.data.id, receivedAt, changes)) ignored++;
    }
    for (const raw of entry.data.messaging ?? []) {
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) {
        ignored++;
        continue;
      }
      const { sender, recipient, timestamp, message } = parsed.data;
      const fromUs = message.is_echo === true || sender.id === entry.data.id;
      events.push({
        igAccountId: entry.data.id,
        participantId: fromUs ? recipient.id : sender.id,
        mid: message.mid,
        fromUs,
        text: cleanText(message.text ?? ""),
        attachmentTypes: (message.attachments ?? []).flatMap((a) => {
          const ok = attachment.safeParse(a);
          return ok.success ? [ok.data.type] : [];
        }),
        deleted: message.is_deleted === true,
        sentAt: new Date(timestamp),
      });
    }
  }
  return { events, ...changes, ignored };
}
