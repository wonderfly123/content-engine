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
 * pinned to clips without local files; while a render of it is in flight Accept never waits: the render is marked
 * accepted when it already carries what the reviewer wants, otherwise the accept is queued on it and its own render starts
 * when the edit lands (acceptDuringRender, lib/reels/accept-queue.ts). Without local files
 * it offers a voice-over and opening text too: Accept renders them into the video in the cloud
 * (lib/reels/cloud-accept.ts). The recording goes from the browser straight to R2 first (POST /api/reels/voice), so the
 * accept form carries `voice=1` and no audio. The cut leaves Review and edit at once (`finishing`), shows in Final review
 * as a tile that cannot be opened while that renders, and is ready there when it lands; an accept that needs no render
 * goes on exactly as below.
 *
 * Errors are plain sentences; the routes answer them with 400. Access was checked before any of this runs;
 * `admin` is whether the caller passes `requireLocalReels()`.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { CAPTION_CONTROL, CAPTION_MAX_CHARS, captionStyleOf } from "@/lib/reels/captions";
import { addClipNotes, addOverallNote, overallNotes, pinClipNotes, type ClipNote, type ClipNoteDraft } from "@/lib/reels/clip-notes";
import { parseEdl } from "@/lib/reels/clips";
import { clipAssets } from "@/lib/reels/cloud-assets";
import { acceptCloudCut, acceptDuringRender } from "@/lib/reels/cloud-accept";
import { acceptPictures } from "@/lib/reels/picture-render";
import { acceptFinishing, hasCloudClips, liveRender, sameClips, toClip, ACCEPT_ALREADY_IN, RENDERING_NOW } from "@/lib/reels/cloud-clips";
import { keptSeconds, type ReelRange } from "@/lib/reels/edits";
import { parseHookPlacement, placementOf, samePlacement } from "@/lib/reels/hook-placement";
import { resolveInCuts } from "@/lib/reels/store";
import { isTextColor } from "@/lib/reels/text-style";
import { getUploadedRow, removeUploadedCut, updateUploadedCut } from "./cloud";
import { capabilityOf, localFile } from "./local-files";
import { NEEDS_LOCAL, inFirstReview } from "./refusals";
import { checkUserTags } from "@/lib/publishing/user-tags";
import { collaboratorsFor, cutFieldsFor, setCutUserTags, type ReelMode } from "@/lib/reels/placement";
import { checkPlan, type PlanInput } from "@/lib/reels/plan";
import { setCoverPhoto } from "@/lib/reels/cover-photo";
import { isPictureStory } from "../slide-frame";
import { isPictureKind, type CloudClip, type CutScope, type ReelCutView, type UploadedCut } from "./types";

export { NEEDS_LOCAL, inFirstReview };

export type PatchInput =
  | { action: "request_changes"; note?: string; clipNotes?: ClipNoteDraft[] }
  | { action: "remove_note"; remove?: { kind: "overall" | "clip"; index: number; text: string } }
  | { action: "save_caption"; caption?: string }
  | { action: "save_choices"; caption?: string; mode?: ReelMode; coverAt?: number | null; hook?: string; collaborators?: string[]; userTags?: string[] }
  | { action: "save_cover"; coverAt?: number | null }
  | { action: "save_hook"; hook?: string }
  | { action: "save_voice_script"; voiceScript?: string }
  | { action: "save_captions"; captions?: CaptionsEdit }
  | { action: "set_plan"; plan?: PlanInput | null }
  | { action: "save_cover_photo"; coverAssetId?: string | null };

/**
 * The reviewer's captions: on or off, one style, and the words of every stored line in stored order (an empty one is
 * not shown). The lines' timing is never sent: it stays as uploaded.
 */
export interface CaptionsEdit {
  on: boolean;
  /** `width` (the box, percent of the frame width) is optional: a page from before it sends none, and the stored one stays. */
  style: { y: number; size: number; color: string; width?: number };
  texts: string[];
}

export const NO_CAPTIONS = "This cut has no captions.";

/** Applies a captions edit to the stored cut, or throws a plain sentence. */
export function applyCaptionsEdit(c: UploadedCut, edit: CaptionsEdit | undefined): void {
  if (!edit) throw new Error("say what to change in the captions");
  const stored = c.captions;
  if (!stored?.lines.length) throw new Error(NO_CAPTIONS);
  if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
  if (edit.texts.length !== stored.lines.length) throw new Error("The captions changed. Reload and try again.");
  const texts = edit.texts.map((t) => t.trim());
  if (texts.some((t) => [...t].length > CAPTION_MAX_CHARS)) throw new Error(`Keep each caption line under ${CAPTION_MAX_CHARS} characters.`);
  if (texts.some((t) => CAPTION_CONTROL.test(t))) throw new Error("A caption line cannot hold a line break.");
  if (!isTextColor(edit.style.color)) throw new Error("Pick one of the colours shown.");
  const width = edit.style.width ?? stored.style?.width;
  c.captions = { lines: stored.lines.map((l, i) => ({ ...l, text: texts[i] })), on: edit.on, style: captionStyleOf({ ...edit.style, width }) };
}

/** Saves a frame of the video as the cover, confirmed by the reviewer; it replaces a library photo cover. */
export function applyCover(c: UploadedCut, coverAt: number | null | undefined): void {
  if (isPictureKind(c.kind)) throw new Error("A carousel or picture post has no cover frame: its first picture is the cover.");
  if (c.stage !== "final_review") throw new Error("this cut is not in Final review");
  if (typeof coverAt !== "number" || !Number.isFinite(coverAt) || coverAt < 0) throw new Error("say which frame to use");
  // Half a second of leeway, as scheduling allows: the player's length can run past the stored one.
  if (c.seconds && coverAt > c.seconds + 0.5) throw new Error("the cover frame is outside the video");
  c.coverAt = coverAt;
  c.coverConfirmedAt = new Date().toISOString();
  delete c.coverAssetId;
}

/** Sets (or with null clears) a cut's posting plan, or throws a plain sentence. Only a cut in Final review is planned. */
export function applyPlan(c: UploadedCut, plan: PlanInput | null | undefined): void {
  if (c.stage !== "final_review") throw new Error("Only a cut in Final review can be planned.");
  if (plan === undefined) throw new Error("say what the plan is");
  if (plan === null) {
    delete c.plan;
    return;
  }
  const checked = checkPlan(plan, isPictureKind(c.kind), isPictureStory(c));
  if (!checked.ok) throw new Error(checked.problem);
  c.plan = checked.plan;
}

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
  // A library photo as the cover (null: back to the frame), checked against the brand's library first (lib/reels/cover-photo.ts).
  if (input.action === "save_cover_photo") {
    if (input.coverAssetId === undefined) throw new Error("say which photo to use, or none");
    return setCoverPhoto(scope, ref, input.coverAssetId, admin);
  }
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
      delete c.choicesSavedAt;
      delete c.coverConfirmedAt;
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
    } else if (input.action === "save_choices") {
      if (c.stage !== "final_review") throw new Error("this cut is not in Final review");
      if (!input.mode) throw new Error("say where it goes");
      const collabs = collaboratorsFor(input.mode, input.collaborators);
      if (!collabs.ok) throw new Error(collabs.problem);
      const tags = checkUserTags(input.userTags);
      if (!tags.ok) throw new Error(tags.problem);
      c.caption = (input.caption ?? "").trim();
      Object.assign(c, cutFieldsFor(input.mode, collabs.names));
      // "Collab with" was part of this save: an empty list is the reviewer's choice (none), kept as [] so the field is never
      // filled with suggestions again. Absent (undefined) stays "never chosen". A Story has none.
      if (input.collaborators !== undefined && input.mode !== "story") c.collaborators = collabs.names;
      // "Tag people" ("Mention people" on a Story) was part of this save: the list replaces the saved one (empty clears it).
      if (input.userTags !== undefined) setCutUserTags(c, tags.names);
      const now = new Date().toISOString();
      if (input.coverAt === null || input.coverAt === undefined) {
        delete c.coverAt;
        delete c.coverConfirmedAt;
      } else {
        c.coverAt = input.coverAt;
        c.coverConfirmedAt = now;
      }
      if (input.hook !== undefined) c.hook = input.hook.trim();
      c.choicesSavedAt = now;
    } else if (input.action === "save_cover") {
      applyCover(c, input.coverAt);
    } else if (input.action === "save_hook") {
      // The opening text kept as a draft: it goes on the video only when the cut is accepted or approved.
      if (!inFirstReview(c.stage) && c.stage !== "final_review") throw new Error("this cut is not waiting for review");
      c.hook = (input.hook ?? "").trim();
    } else if (input.action === "save_captions") {
      applyCaptionsEdit(c, input.captions);
    } else if (input.action === "set_plan") {
      applyPlan(c, input.plan);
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
  /** Opening text size, colour name and box width as sent (cloud cuts only; checked there); null when not sent. */
  style?: { size: number; color: string; width?: number } | null;
  /** The voice-over recording and its file extension, when `voice` (local files only; a cloud cut's recording is on R2). */
  audio: { bytes: Uint8Array; ext: string } | null;
}

/** Who accepts and the app's origin (for the render callback), for a cut accepted into a cloud render. */
export interface AcceptContext {
  by: string;
  origin?: string | null;
  /**
   * An extra condition of the caller's, run on the cut under the row lock before an accept changes anything; it throws
   * to refuse (the connector refuses to accept over a person's notes, lib/mcp/tools/posting.ts). The app passes none.
   */
  check?: (cut: UploadedCut) => void;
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
export async function acceptCut(scope: CutScope, ref: string, input: AcceptInput, admin: boolean, ctx: AcceptContext = { by: "" }): Promise<ReelCutView> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  // "voiceover" is the old separate recording stage; cuts left there are accepted the same way.
  if (!inFirstReview(row.cut.stage)) throw new Error("this cut is not waiting for review");
  // A picture piece has nothing for the editor to do: any trim, recording or opening text that was sent is refused, and accepting it moves it straight to Final review.
  if (isPictureKind(row.cut.kind)) return acceptPicture(scope, ref, row, input, admin, ctx);
  const cap = await capabilityOf(row, admin);
  // Accepted already and being finished in the background.
  if (acceptFinishing(row.cut, new Date())) throw new Error(ACCEPT_ALREADY_IN);
  // A saved clip edit is rendering: accept never waits for it. If the reviewer wants nothing more on the video than that
  // render carries, the render itself is marked accepted; otherwise the accept is queued on it and its own render starts
  // when the edit lands. Either way the cut leaves Review and edit now.
  if (liveRender(row.cut, new Date())) {
    if (!cap.local && hasCloudClips(row.cut)) return acceptDuringRender(scope, ref, row, input, admin, ctx);
    throw new Error(RENDERING_NOW);
  }
  // Without local files a cut with cloud clips takes a voice-over and opening text through a cloud render.
  if (!cap.local && hasCloudClips(row.cut)) {
    const rendering = await acceptCloudCut(scope, ref, row, input, admin, ctx);
    if (rendering) return rendering;
  }
  if (input.voice && !cap.local) throw new Error(NEEDS_LOCAL.voice);
  if (!cap.local && input.hook !== (row.cut.hookBurned ?? "")) throw new Error(NEEDS_LOCAL.hook);
  if (input.voice && !input.audio) throw new Error("no recording received");
  const recording = input.voice && input.audio ? await saveTake(row.job, row.cutId, input.audio) : null;
  // Placement is optional; when sent it replaces the stored one, and a change means the editor has to redraw the text.
  const sent = cap.local && input.placement ? parseHookPlacement(input.placement, row.cut.seconds) : null;

  return updateUploadedCut(scope, ref, (c, _row, now) => {
    ctx.check?.(c);
    if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
    if (liveRender(c, new Date())) throw new Error(RENDERING_NOW);
    if (acceptFinishing(c, new Date())) throw new Error(ACCEPT_ALREADY_IN);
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

/** A picture piece: no trim, voice-over or opening text. Its slides' text (if any) is put on the pictures first (lib/reels/picture-render.ts). */
async function acceptPicture(scope: CutScope, ref: string, row: NonNullable<Awaited<ReturnType<typeof getUploadedRow>>>, input: AcceptInput, admin: boolean, ctx: AcceptContext): Promise<ReelCutView> {
  if (input.keep || input.voice || input.audio || input.hook.trim() || input.placement) throw new Error(NEEDS_LOCAL.pictureEdit);
  return acceptPictures(scope, ref, row, ctx, admin);
}

export const deleteCut = (scope: CutScope, ref: string): Promise<void> => removeUploadedCut(scope, ref, ["cut_review", "voiceover", "final_review", "editing"]);
