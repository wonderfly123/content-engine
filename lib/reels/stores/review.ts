/**
 * What a reviewer does to a cut on Review and edit and Final review: one set of rules for every cut, with
 * capability checks instead of two copies. A cut offers more when its files are on this server
 * (./local-files.ts): a voice-over made in the app and opening text need local files; Edit clips and notes
 * pinned to clips need its clip list too. Without them the same request gets a plain refusal.
 *
 * A connector upload stores `final` = the uploaded file and `hookBurned` = "", so a cut accepted with no trim
 * goes straight to Final review. A trim, a voice-over, new opening text or a moved placement goes to
 * `editing` for whoever made the cut. Send back leaves a note and marks changes requested.
 *
 * A cut uploaded with its shots by library asset (`cut.clips`, lib/reels/cloud-clips.ts) offers Edit clips and notes
 * pinned to clips without local files; while a saved edit of it is rendering it cannot be accepted.
 *
 * Errors are plain sentences; the routes answer them with 400. Access was checked before any of this runs;
 * `admin` is whether the caller passes `requireLocalReels()`.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { addClipNotes, addOverallNote, overallNotes, pinClipNotes, type ClipNote, type ClipNoteDraft } from "@/lib/reels/clip-notes";
import { parseEdl } from "@/lib/reels/clips";
import { clipAssets } from "@/lib/reels/cloud-assets";
import { hasCloudClips, liveRender, sameClips, toClip, RENDERING_NOW } from "@/lib/reels/cloud-clips";
import { keptSeconds, type ReelRange } from "@/lib/reels/edits";
import { parseHookPlacement, placementOf, samePlacement } from "@/lib/reels/hook-placement";
import { resolveInCuts } from "@/lib/reels/store";
import { getUploadedRow, removeUploadedCut, updateUploadedCut } from "./cloud";
import { capabilityOf, localFile } from "./local-files";
import { isPictureKind, type CloudClip, type CutScope, type ReelCutView } from "./types";

/** The refusals for actions a cut cannot offer here (no local files, or no clip list, on this server). */
export const NEEDS_LOCAL = {
  clips: "Edit clips is not available for this cut here: its clip list is not on this computer. Trim it, or send it back with a note.",
  clipNotes: "Notes pinned to clips are not available for this cut here. Use the overall note.",
  voice: "A voice-over cannot be added to this cut here: its files are not on this computer. Send it back with a note instead.",
  hook: "Opening text cannot be changed for this cut here: its files are not on this computer. Send it back with a note instead.",
  thumb: "This cut has no clips to show here.",
  pictureClips: "Notes pinned to clips are not available for a carousel or picture post. Use the overall note.",
  pictureEdit: "A carousel or picture post has no video, so it cannot be trimmed and takes no voice-over or opening text. Accept it as it is, or send it back with a note.",
  files: "This cut's files are not on this computer.",
} as const;

export const inFirstReview = (stage: string): boolean => stage === "cut_review" || stage === "voiceover";

export type PatchInput =
  | { action: "request_changes"; note?: string; clipNotes?: ClipNoteDraft[] }
  | { action: "remove_note"; remove?: { kind: "overall" | "clip"; index: number; text: string } }
  | { action: "save_caption"; caption?: string }
  | { action: "save_voice_script"; voiceScript?: string };

/**
 * Pins clip notes to a cloud-clips cut's current list: `file` is the asset id, and `label` its library title for the
 * screens. Refused while a saved edit is rendering (the list is about to change).
 */
async function pinCloudNotes(scope: CutScope, list: CloudClip[], drafts: ClipNoteDraft[]): Promise<ClipNote[]> {
  const notes = pinClipNotes(list.map(toClip), drafts);
  const assets = await clipAssets(scope, notes.map((n) => n.file));
  return notes.map((n) => {
    const label = assets.get(n.file.toLowerCase())?.label;
    return label ? { ...n, label } : n;
  });
}

export async function patchCut(scope: CutScope, ref: string, input: PatchInput, admin: boolean): Promise<ReelCutView> {
  // Clip notes are pinned to the cut's current clip list, so the editor gets the source file and timecodes of each.
  let pinned: ClipNote[] = [];
  let pinnedTo: string | undefined;
  let pinnedCloud: CloudClip[] | null = null;
  if (input.action === "request_changes" && input.clipNotes?.length) {
    const row = await getUploadedRow(scope, ref);
    if (!row) throw new Error("cut not found");
    if (isPictureKind(row.cut.kind)) throw new Error(NEEDS_LOCAL.pictureClips);
    if (hasCloudClips(row.cut)) {
      if (liveRender(row.cut, new Date())) throw new Error(RENDERING_NOW);
      pinnedCloud = row.cut.clips!.list;
      pinned = await pinCloudNotes(scope, pinnedCloud, input.clipNotes);
    } else {
      if (!(await capabilityOf(row, admin)).clips) throw new Error(NEEDS_LOCAL.clipNotes);
      pinnedTo = row.cut.local?.edl;
      pinned = pinClipNotes(parseEdl(await fs.readFile(localFile(row.job, row.cut.local, "edl"), "utf8")), input.clipNotes);
    }
  }
  return updateUploadedCut(scope, ref, (c, _row, cap) => {
    if (input.action === "request_changes") {
      if (pinnedCloud && !sameClips(c.clips?.list ?? [], pinnedCloud)) throw new Error("the clips changed; reload and try again");
      if (pinned.length && !pinnedCloud && c.local?.edl !== pinnedTo) throw new Error("the clips changed; reload and try again");
      if (!input.note?.trim() && pinned.length === 0) throw new Error("say what should change");
      // A cut already waiting on changes keeps what was asked for: this send-back adds to the list.
      const waiting = Boolean(c.changesRequested);
      c.note = addOverallNote(waiting ? c.note : "", input.note);
      const clips = addClipNotes(waiting ? c.clipNotes ?? [] : [], pinned);
      if (clips.length) c.clipNotes = clips;
      else delete c.clipNotes;
      c.changesRequested = true;
      if (c.stage === "final_review") c.stage = "editing";
    } else if (input.action === "remove_note") {
      const remove = input.remove;
      if (!remove) throw new Error("say which note to remove");
      if (!inFirstReview(c.stage)) throw new Error("this cut is with the editor");
      const changed = new Error("the notes changed; reload and try again");
      if (remove.kind === "overall") {
        const lines = overallNotes(c.note);
        if (lines[remove.index] !== remove.text) throw changed;
        lines.splice(remove.index, 1);
        c.note = lines.join("\n");
      } else {
        const clips = [...(c.clipNotes ?? [])];
        if (clips[remove.index]?.text !== remove.text) throw changed;
        clips.splice(remove.index, 1);
        if (clips.length) c.clipNotes = clips;
        else delete c.clipNotes;
      }
      // Nothing left to change: the cut is no longer waiting on the editor.
      if (!c.note && !c.clipNotes?.length) c.changesRequested = false;
    } else if (input.action === "save_caption") {
      c.caption = (input.caption ?? "").trim();
    } else {
      if (!cap.local) throw new Error(NEEDS_LOCAL.voice);
      if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
      c.voiceScript = input.voiceScript ?? "";
    }
  }, admin);
}

export interface AcceptInput {
  /** The trim; null when the reviewer changed nothing. */
  keep: ReelRange[] | null;
  voice: boolean;
  /** Opening text, trimmed; "" for none. Without local files it must be the text already on the video. */
  hook: string;
  /** Opening text timing and position as sent (clamped here); null when not sent. */
  placement: { seconds: number; x: number; y: number } | null;
  /** The voice-over recording and its file extension, when `voice`. */
  audio: { bytes: Uint8Array; ext: string } | null;
}

/** Saves a recording in the job's `_cuts/vo` folder as `<cut>-take<n>.<ext>`; returns its path relative to `_cuts`. */
async function saveTake(job: string, cutId: string, audio: { bytes: Uint8Array; ext: string }): Promise<string> {
  const dir = resolveInCuts(job, "vo");
  await fs.mkdir(dir, { recursive: true });
  const safeId = cutId.replace(/[^a-zA-Z0-9._-]/g, "-");
  const existing = (await fs.readdir(dir)).filter((f) => f.startsWith(`${safeId}-take`)).length;
  const name = `${safeId}-take${existing + 1}.${audio.ext}`;
  await fs.writeFile(path.join(dir, name), audio.bytes);
  return `vo/${name}`;
}

/**
 * Accept from Review and edit, in one go: the trim, the voice-over (or none) and the opening text. Straight to
 * Final review only when there is nothing for the editor to do: no trim, no recording to mix, the opening text
 * and its placement already on a finished file.
 */
export async function acceptCut(scope: CutScope, ref: string, input: AcceptInput, admin: boolean): Promise<ReelCutView> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  // "voiceover" is the old separate recording stage; cuts left there are accepted the same way.
  if (!inFirstReview(row.cut.stage)) throw new Error("this cut is not waiting for review");
  // A picture piece has nothing for the editor to do: any trim, recording or opening text that was sent is refused, and accepting it moves it straight to Final review.
  if (isPictureKind(row.cut.kind)) return acceptPicture(scope, ref, input, admin);
  // A saved clip edit is rendering: the video is about to change, so it cannot be accepted yet.
  if (liveRender(row.cut, new Date())) throw new Error(RENDERING_NOW);
  const cap = await capabilityOf(row, admin);
  if (input.voice && !cap.local) throw new Error(NEEDS_LOCAL.voice);
  if (!cap.local && input.hook !== (row.cut.hookBurned ?? "")) throw new Error(NEEDS_LOCAL.hook);
  if (input.voice && !input.audio) throw new Error("no recording received");
  const recording = input.voice && input.audio ? await saveTake(row.job, row.cutId, input.audio) : null;
  // Placement is optional; when sent it replaces the stored one, and a change means the editor has to redraw the text.
  const sent = cap.local && input.placement ? parseHookPlacement(input.placement, row.cut.seconds) : null;

  return updateUploadedCut(scope, ref, (c, _row, now) => {
    if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
    if (liveRender(c, new Date())) throw new Error(RENDERING_NOW);
    const { keep, voice, hook } = input;
    const placementChanged = Boolean(hook) && sent !== null && !samePlacement(sent, placementOf(c, c.seconds));
    if (now.local) {
      // The reviewer decides here; without local files the cut's sound is already in its file and its mode stays.
      c.mode = voice ? "voice" : "music";
      const local = { ...c.local };
      if (recording) local.voiceover = recording;
      else delete local.voiceover;
      c.local = local;
    }
    if (keep) c.edits = { keep, seconds: keptSeconds(keep) };
    else delete c.edits;
    c.hook = hook;
    if (sent) {
      c.hookSeconds = sent.seconds;
      c.hookPos = { x: sent.x, y: sent.y };
    }
    c.changesRequested = false;
    c.note = "";
    delete c.clipNotes;
    const editorWork = voice || Boolean(keep) || hook !== (c.hookBurned ?? "") || placementChanged || !c.final;
    c.stage = editorWork ? "editing" : "final_review";
  }, admin);
}

async function acceptPicture(scope: CutScope, ref: string, input: AcceptInput, admin: boolean): Promise<ReelCutView> {
  if (input.keep || input.voice || input.audio || input.hook.trim() || input.placement) throw new Error(NEEDS_LOCAL.pictureEdit);
  return updateUploadedCut(scope, ref, (c) => {
    if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
    c.changesRequested = false;
    c.note = "";
    delete c.clipNotes;
    c.stage = "final_review";
  }, admin);
}

export const deleteCut = (scope: CutScope, ref: string): Promise<void> => removeUploadedCut(scope, ref, ["cut_review", "voiceover"]);
