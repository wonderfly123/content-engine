/**
 * Notes on a cut that was made on a teammate's computer (lib/editor/external-cut.ts).
 *
 * That cut sits in the thread as a finished job with `model` = "external" and no clips of its own in
 * the thread, so the cloud editor has nothing to cut from. A change request typed there is meant for
 * whoever made the cut: it is saved as an ordinary thread message (their local Claude Code reads
 * thread notes through lib/editor/cut-list.ts) and answered once with `EXTERNAL_NOTE_REPLY`.
 * Once the reviewer uploads clips of their own to the thread, a note starts a cloud edit as usual.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { EXTERNAL_MODEL } from "./external-marks";
import { latestFinishedJob } from "./jobs";

export const EXTERNAL_NOTE_REPLY = "Got it. Your note is saved for whoever made this cut; they'll send a new version.";

/** True when the thread's newest finished cut was uploaded from someone's computer and the thread holds no raw clips of its own. */
export async function isNoteForExternalCut(threadId: string): Promise<boolean> {
  const latest = await latestFinishedJob(threadId);
  if (!latest || latest.model !== EXTERNAL_MODEL) return false;
  const [clip] = await db
    .select({ id: schema.mediaObjects.id })
    .from(schema.mediaObjects)
    .where(and(eq(schema.mediaObjects.conversationId, threadId), eq(schema.mediaObjects.kind, "raw"), isNull(schema.mediaObjects.deletedAt)))
    .limit(1);
  return !clip;
}
