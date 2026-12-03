/**
 * What a reviewer does to an uploaded cut on Review and edit and Final review: the same rules as a disk
 * cut (app/api/reels routes), minus what an uploaded cut cannot offer: no clip list (Edit clips, notes
 * pinned to clips), no voice-over made in the app, and no opening text burned in (the teammate's skill
 * cannot add it yet), so the cut's text is always "none".
 *
 * At upload `final` is the uploaded file and `hookBurned` is "", so a cut accepted with no trim goes
 * straight to Final review. A trim goes to `editing` with the edits for the teammate's Claude to apply;
 * Send back leaves a note and marks changes requested. Either way the next upload replaces the file and
 * starts review again (lib/reels/uploads.ts).
 *
 * Errors are plain sentences; the routes answer them with 400. Access was checked before any of this runs.
 */
import { addOverallNote, overallNotes } from "@/lib/reels/clip-notes";
import { keptSeconds, type ReelRange } from "@/lib/reels/edits";
import { removeUploadedCut, updateUploadedCut } from "./cloud";
import type { CutScope, ReelCutView } from "./types";

export const NOT_FOR_UPLOADED = {
  clips: "Edit clips is not available for an uploaded cut. Trim it, or send it back with a note.",
  clipNotes: "Notes pinned to clips are not available for an uploaded cut. Use the overall note.",
  voice: "A voice-over cannot be added to an uploaded cut in the app. Send it back with a note instead.",
  hook: "Opening text cannot be added to an uploaded cut in the app yet. Send it back with a note instead.",
  thumb: "An uploaded cut has no clips to show.",
} as const;

const inFirstReview = (stage: string) => stage === "cut_review" || stage === "voiceover";

export type UploadedPatch =
  | { action: "request_changes"; note?: string; clipNotes?: unknown[] }
  | { action: "remove_note"; remove?: { kind: "overall" | "clip"; index: number; text: string } }
  | { action: "save_caption"; caption?: string }
  | { action: "save_voice_script" };

export function patchUploadedCut(scope: CutScope, ref: string, input: UploadedPatch): Promise<ReelCutView> {
  if (input.action === "save_voice_script") return Promise.reject(new Error(NOT_FOR_UPLOADED.voice));
  if (input.action === "request_changes" && input.clipNotes?.length) return Promise.reject(new Error(NOT_FOR_UPLOADED.clipNotes));
  return updateUploadedCut(scope, ref, (c) => {
    if (input.action === "request_changes") {
      if (!input.note?.trim()) throw new Error("say what should change");
      // A cut already waiting on changes keeps what was asked for: this send-back adds to the list.
      c.note = addOverallNote(c.changesRequested ? c.note : "", input.note);
      c.changesRequested = true;
      if (c.stage === "final_review") c.stage = "editing";
    } else if (input.action === "remove_note") {
      const remove = input.remove;
      if (!remove) throw new Error("say which note to remove");
      if (!inFirstReview(c.stage)) throw new Error("this cut is with the editor");
      if (remove.kind !== "overall") throw new Error("the notes changed; reload and try again");
      const lines = overallNotes(c.note);
      if (lines[remove.index] !== remove.text) throw new Error("the notes changed; reload and try again");
      lines.splice(remove.index, 1);
      c.note = lines.join("\n");
      if (!c.note) c.changesRequested = false;
    } else {
      c.caption = (input.caption ?? "").trim();
    }
  });
}

/**
 * Accept from Review and edit. `keep` is the trim (null when the reviewer changed nothing). The cut's own
 * mode stays as uploaded: its sound is already in the file.
 */
export function acceptUploadedCut(scope: CutScope, ref: string, input: { keep: ReelRange[] | null; voice: boolean; hook: string }): Promise<ReelCutView> {
  if (input.voice) return Promise.reject(new Error(NOT_FOR_UPLOADED.voice));
  if (input.hook.trim()) return Promise.reject(new Error(NOT_FOR_UPLOADED.hook));
  return updateUploadedCut(scope, ref, (c) => {
    if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
    if (input.keep) c.edits = { keep: input.keep, seconds: keptSeconds(input.keep) };
    else delete c.edits;
    c.hook = "";
    c.changesRequested = false;
    c.note = "";
    delete c.clipNotes;
    // Straight to final review only when there is nothing for the teammate to do: no trim, and a finished file.
    c.stage = input.keep || !c.final ? "editing" : "final_review";
  });
}

export const deleteUploadedCut = (scope: CutScope, ref: string) => removeUploadedCut(scope, ref, ["cut_review", "voiceover"]);
