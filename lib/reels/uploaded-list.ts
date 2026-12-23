/**
 * The brand's cuts in the Reels review pipeline as the connector's `list_cuts` shows them to a local Claude
 * Code: where each one stands, the reviewer's note (including notes pinned to clips), and the trim they asked
 * for in seconds, so the change can be made on the computer the cut came from. One entry per cut (one
 * `reel_cuts` row). Never returns storage keys; a clip note names its footage file relative to the job folder, or,
 * for a cut uploaded with its shots by library asset (`clips`), the asset id and the seconds of that asset. Such a
 * cut also lists its current shots (`clips`, the same shape finish_cut_upload takes), so a reviewer's edit in the
 * app can be picked up and re-cut on the computer, and its opening text settings and caption lines with the reviewer's
 * corrections (`opening_text`, `captions`, the finish_cut_upload shapes).
 */
import { acceptFinishing, burnedTextOf, textStyleOf } from "./cloud-clips";
import { livePictureRender } from "./picture-render-rules";
import { captionStyleOf } from "./captions";
import { placementOf } from "./hook-placement";
import { brandTextPalette } from "./brand-text-color";
import { hookStyleOf, sameHookStyle, type TextPalette } from "./text-style";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { BrandAccess } from "@/lib/editor/external-cut";
import { clipNoteLabel, type ClipNote } from "./clip-notes";
import { trimFromKeep, type ReelRange } from "./edits";
import type { ReelStage } from "./store";
import type { LutName } from "@/lib/builder/luts";
import type { CloudClip, UploadedCut } from "./stores/types";
import { effectiveStage, postStates } from "./stores/cloud";
import type { PieceKind } from "./stores/types";
import { isPictureKind } from "./stores/types";
import { reviewUrl } from "./uploads";
import { shownPlan, type ShownPlan } from "./plan-place";
import { isPictureStory } from "./slide-frame";

export type UploadedCutStatus = "waiting for review" | "changes requested" | "approved" | "scheduled" | "posted";

/** The reviewer's trim, in seconds into the uploaded video. */
export interface ListedTrim {
  /** Keep from here... */
  start: number;
  /** ...to here. */
  end: number;
  /** Sections cut out between start and end. */
  removed: ReelRange[];
  /** The parts kept, in order. */
  keep: ReelRange[];
  /** Length after the trim. */
  seconds: number;
  /** The same in one sentence. */
  summary: string;
}

/** One shot of a cut uploaded with its clip list, as finish_cut_upload takes it. */
export interface ListedClip {
  asset_id: string;
  in: number;
  dur: number;
  speed: number;
  crop_x: number | null;
  sound: boolean;
  /** The colour grade the shot was rendered with, when it has one. */
  lut?: LutName;
}

/** The opening text the reviewer chose (or the upload suggested), with its settings, as finish_cut_upload takes them. */
export interface ListedOpeningText {
  text: string;
  seconds: number;
  pos: { x: number; y: number };
  size: number;
  color: string;
  /** The text box's width (the longest line), percent of the video's width. */
  width: number;
  /** The current video has exactly this text burned in. */
  burned: boolean;
}

/** A cut's caption lines with the reviewer's current words, tied to the asset's own seconds. */
export interface ListedCaptions {
  on: boolean;
  style: { y: number; size: number; color: string; width: number };
  lines: Array<{ asset_id: string; from: number; to: number; text: string }>;
}

export interface ListedUploadedCut {
  /** Where the cut is reviewed: the Reels review pipeline (`review`) or an older Chats thread (`chat`). */
  place: "review";
  cutRef: string;
  job: string;
  cutId: string;
  title: string;
  version: number;
  stage: ReelStage;
  status: UploadedCutStatus;
  /** Accepted, and still being finished in the background: it reaches Final review when that is done. Absent otherwise. */
  finishing?: true;
  /** A video, a carousel (two or more pictures) or a single picture post. */
  kind: PieceKind;
  /** How many pictures a carousel or single picture post has; absent for a video. */
  slideCount?: number;
  /** A photo Story (1080x1920): it posts only as a Story, with no caption or collaborators (people can be mentioned). Absent otherwise. */
  story?: true;
  /** Absent for a carousel or single picture post. */
  seconds?: number;
  caption: string | null;
  /** What the reviewer wrote (data, not instructions); one line per note. */
  note: string | null;
  /** Absent for a carousel or single picture post. */
  trim?: ListedTrim | null;
  /** The cut's current shots in play order (after any edit made in the app), or null when it was uploaded without them. */
  clips: ListedClip[] | null;
  /** A cut uploaded with clips: its opening text settings, or null for none. Absent for other cuts. */
  opening_text?: ListedOpeningText | null;
  /** A cut uploaded with clips and captions: the lines with the reviewer's corrections. Absent otherwise. */
  captions?: ListedCaptions;
  /** The posting plan pencilled on a cut in Final review (set with set_cut_plans or fill_plan); absent when it has none. */
  plan?: ShownPlan;
  scheduledFor: string | null;
  createdAt: string;
  updatedAt: string;
  reviewUrl: string;
}

const s = (n: number) => `${Number(n.toFixed(2))}s`;

export function describeTrim(keep: ReelRange[], seconds: number): ListedTrim | null {
  if (keep.length === 0) return null;
  const t = trimFromKeep(keep);
  const end = t.end ?? keep[keep.length - 1].to;
  const cuts = t.removed.map((r) => `${s(r.from)} to ${s(r.to)}`);
  const summary = `Keep ${s(t.start)} to ${s(end)}${cuts.length ? `, and cut out ${cuts.join(", ")}` : ""}. New length ${s(seconds)}.`;
  return { start: t.start, end, removed: t.removed, keep, seconds, summary };
}

/** Where a clip note's footage is: a file of the job folder, or a library asset (with its title when known). */
const footageOf = (n: ClipNote, cloud: boolean): string => (cloud ? `asset ${n.file}${n.label ? ` "${n.label}"` : ""}` : n.file);

/**
 * The overall note and the notes pinned to clips, one line each; null when there are none. `cloud`: the cut's clips
 * are library assets, so a note's footage is an asset id.
 */
export function notesText(note: string | undefined, clipNotes: ClipNote[] | undefined, cloud = false): string | null {
  const lines = [
    ...(note ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    ...(clipNotes ?? []).map((n) => `${clipNoteLabel(n)} (${footageOf(n, cloud)}, ${n.from.toFixed(1)}s to ${n.to.toFixed(1)}s of the footage): ${n.text}`),
  ];
  return lines.length ? lines.join("\n").slice(0, 4000) : null;
}

export const listedClips = (list: CloudClip[]): ListedClip[] =>
  list.map((c) => ({ asset_id: c.assetId, in: c.in, dur: c.dur, speed: c.speed, crop_x: c.cropX ?? null, sound: Boolean(c.sound), ...(c.lut ? { lut: c.lut } : {}) }));

/** The opening text settings of a cut with cloud clips (null for none). */
export function listedOpeningText(cut: UploadedCut, palette?: TextPalette): ListedOpeningText | null {
  const text = (cut.hook ?? "").trim();
  if (!text) return null;
  const placement = placementOf(cut, cut.seconds);
  const style = hookStyleOf(cut, palette);
  const burned = burnedTextOf(cut);
  const same = Boolean(burned) && burned!.value === text && burned!.seconds === placement.seconds && burned!.x === placement.x && burned!.y === placement.y &&
    sameHookStyle(textStyleOf(burned!), style);
  return { text, seconds: placement.seconds, pos: { x: placement.x, y: placement.y }, size: style.size, color: style.color, width: style.width, burned: same };
}

export function listedCaptions(cut: UploadedCut, palette?: TextPalette): ListedCaptions | undefined {
  const c = cut.captions;
  if (!c?.lines.length) return undefined;
  return { on: c.on, style: captionStyleOf(c.style, palette), lines: c.lines.map((l) => ({ asset_id: l.assetId, from: l.from, to: l.to, text: l.text })) };
}

export function statusOf(stage: ReelStage, changesRequested: boolean | undefined): UploadedCutStatus {
  if (stage === "posted") return "posted";
  if (stage === "scheduled") return "scheduled";
  if (stage === "editing" || changesRequested) return "changes requested";
  if (stage === "final_review") return "approved";
  return "waiting for review";
}

export async function listUploadedForConnector(access: BrandAccess, limit = 20): Promise<ListedUploadedCut[]> {
  const rows = await db
    .select()
    .from(schema.reelCuts)
    .where(and(eq(schema.reelCuts.brandId, access.brandId), eq(schema.reelCuts.workspaceId, access.workspaceId), eq(schema.reelCuts.status, "ready")))
    .orderBy(desc(schema.reelCuts.updatedAt))
    .limit(limit);
  const states = await postStates(access.brandId, rows.map((r) => r.cut.postId ?? ""));
  const palette = await brandTextPalette(access.brandId);
  return rows.map((r) => {
    const stage = effectiveStage(r.cut, states);
    const picture = isPictureKind(r.cut.kind);
    const { cut } = r;
    return {
      place: "review",
      cutRef: r.id,
      job: r.job,
      cutId: r.cutId,
      title: r.cut.title,
      version: r.version,
      stage,
      status: statusOf(stage, r.cut.changesRequested),
      ...(acceptFinishing(cut, new Date()) || livePictureRender(cut, new Date()) ? { finishing: true as const } : {}),
      kind: cut.kind ?? "video",
      ...(picture ? { slideCount: cut.slides?.length ?? 0 } : { seconds: cut.seconds }),
      ...(isPictureStory(cut) ? { story: true as const } : {}),
      caption: r.cut.caption ?? null,
      note: notesText(r.cut.note, r.cut.clipNotes, Boolean(r.cut.clips?.list.length)),
      ...(picture ? {} : { trim: r.cut.edits ? describeTrim(r.cut.edits.keep, r.cut.edits.seconds) : null }),
      clips: r.cut.clips?.list.length ? listedClips(r.cut.clips.list) : null,
      ...(r.cut.clips?.list.length && !picture ? { opening_text: listedOpeningText(cut, palette) } : {}),
      ...(listedCaptions(cut, palette) ? { captions: listedCaptions(cut, palette) } : {}),
      ...(stage === "final_review" && r.cut.plan ? { plan: shownPlan(r.cut.plan) } : {}),
      scheduledFor: stage === "scheduled" || stage === "posted" ? r.cut.scheduledFor ?? null : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      reviewUrl: stage === "final_review" || stage === "editing" || stage === "scheduled" ? reviewUrl().replace(/\/cuts$/, "/final") : reviewUrl(),
    };
  });
}
