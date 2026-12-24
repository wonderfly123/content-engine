/** Meta's Instagram messaging payload turned into the events we store. Pure: no database, no network. */
import { z } from "zod";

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

/** Ids go into a Graph URL later, so only id characters are accepted. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const envelope = z.object({ object: z.literal("instagram"), entry: z.array(z.unknown()) });
const entrySchema = z.object({ id, messaging: z.array(z.unknown()) });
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

/** `ignored` counts messaging events that are not messages (reads, reactions, postbacks) or are unreadable. */
export function parseInstagramPayload(payload: unknown): { events: InstagramMessageEvent[]; ignored: number } {
  const events: InstagramMessageEvent[] = [];
  let ignored = 0;
  const body = envelope.safeParse(payload);
  if (!body.success) return { events, ignored };
  for (const rawEntry of body.data.entry) {
    const entry = entrySchema.safeParse(rawEntry);
    if (!entry.success) continue;
    for (const raw of entry.data.messaging) {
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
        // Postgres text cannot hold NUL.
        text: (message.text ?? "").replaceAll("\u0000", ""),
        attachmentTypes: (message.attachments ?? []).flatMap((a) => {
          const ok = attachment.safeParse(a);
          return ok.success ? [ok.data.type] : [];
        }),
        deleted: message.is_deleted === true,
        sentAt: new Date(timestamp),
      });
    }
  }
  return { events, ignored };
}
