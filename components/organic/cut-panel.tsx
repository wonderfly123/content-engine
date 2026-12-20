"use client";

import { Badge } from "@/components/ui/badge";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DownloadCut, DownloadPictures } from "@/components/reels/download-cut";
import { FinalReview, Scheduled } from "@/components/reels/final-review";
import { PictureFinal, PictureScheduled } from "@/components/reels/picture-final";
import { PictureReview } from "@/components/reels/picture-review";
import { isPicture, pictureSubtitle } from "@/components/reels/picture-logic";
import { ReviewAndEdit } from "@/components/reels/review-and-edit";
import { SlideViewer } from "@/components/reels/slide-viewer";
import { Player, Split, keyOf } from "@/components/reels/shared";
import { humanizeJob, secondsLabel, soundLabel } from "@/lib/reels/cut-display";
import { inFirstReview, sentBack } from "@/lib/reels/review-lists";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { HoverTip } from "@/components/ui/hover-tip";

// A local cut's version counts every re-render of its preview, so only uploaded cuts show theirs.
const versionLabel = (cut: ReelCutView) => (!cut.localOrigin && cut.version > 1 ? ` · v${cut.version}` : "");

/** What a tile or the panel header says under the title: seconds and voice-over for a video, the picture count for a picture piece. */
export const cutSubtitle = (cut: ReelCutView): string =>
  isPicture(cut) ? pictureSubtitle(cut) : `${secondsLabel(cut.seconds)}${versionLabel(cut)}${inFirstReview(cut) ? "" : ` · ${soundLabel(cut)}`}`;

/** The reviewer's note and pinned clip notes on a sent-back cut, on one line. */
export const queueNote = (cut: ReelCutView): string => {
  const pinned = cut.clipNotes?.length ?? 0;
  return [cut.note?.replace(/\n/g, " · "), pinned > 0 && `${pinned} clip note${pinned > 1 ? "s" : ""}`].filter(Boolean).join(" · ");
};

/** What the editor is working on for a cut that was accepted and handed over. */
function editorStatus(cut: ReelCutView): string {
  if (!cut.localOrigin) {
    if (cut.note) return `Changes requested: ${cut.note.replace(/\n/g, " · ")}. Whoever made it sends a new version.`;
    return cut.edits ? "Waiting for a new version with your trim." : "Waiting for a new version.";
  }
  const pinned = cut.clipNotes?.length ?? 0;
  if (cut.note || pinned) return `Changes requested: ${[cut.note?.replace(/\n/g, " · "), pinned && `${pinned} clip note${pinned > 1 ? "s" : ""}`].filter(Boolean).join(" · ")}`;
  const todo = [
    cut.edits && "your edit",
    cut.recorded && "the voice-over mix and captions",
    (cut.hook ?? "") !== (cut.hookBurned ?? "") && "the opening text",
  ].filter(Boolean);
  return todo.length ? `Waiting for ${todo.join(", ")}.` : "Waiting for the finished file and caption.";
}

const media = (cut: ReelCutView) => (isPicture(cut) ? <><SlideViewer cut={cut} /><DownloadPictures cut={cut} /></> : <><Player cut={cut} file={cut.preview} /><DownloadCut cut={cut} file={cut.preview} /></>);

/**
 * One cut opened for review: its header and the review UI for the stage it is in (Claude queue, Review and edit,
 * Final review, with the editor, scheduled). Rendered inside a Dialog (the review pages) or a Sheet (the organic board);
 * it needs one of them around it for the title. `onDone` runs after any action that changes the cut; `onSentBack` as soon
 * as a cut is sent back with a note (the board's drawer closes on it).
 */
export function CutPanel({ cut, onDone, onSentBack }: { cut: ReelCutView; onDone: () => void | Promise<void>; onSentBack?: () => void }) {
  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle>{cut.title}</DialogTitle>
        <DialogDescription><HoverTip content={cut.job}><span>{humanizeJob(cut.job)}</span></HoverTip> · {cutSubtitle(cut)}</DialogDescription>
      </DialogHeader>
      {sentBack(cut) && (
        <Split video={media(cut)}>
          <Badge variant="outline" className="w-fit">Claude queue</Badge>
          <p className="text-sm text-muted-foreground">Claude is making these changes. The cut returns to Review and edit with a new version.</p>
          <p className="whitespace-pre-wrap text-sm">{queueNote(cut) || "No note."}</p>
        </Split>
      )}
      {inFirstReview(cut) && !sentBack(cut) && (isPicture(cut)
        ? <PictureReview key={keyOf(cut)} cut={cut} onDone={onDone} onSentBack={onSentBack} />
        : <ReviewAndEdit key={keyOf(cut)} cut={cut} onDone={onDone} onSentBack={onSentBack} />)}
      {cut.stage === "final_review" && (isPicture(cut)
        ? <PictureFinal key={keyOf(cut)} cut={cut} onDone={onDone} />
        : <FinalReview key={keyOf(cut)} cut={cut} onDone={onDone} />)}
      {cut.stage === "editing" && (
        <Split video={media(cut)}>
          <Badge variant="outline" className="w-fit">With the editor</Badge>
          <p className="text-sm text-muted-foreground">{editorStatus(cut)}</p>
        </Split>
      )}
      {cut.stage === "scheduled" && (isPicture(cut)
        ? <PictureScheduled key={keyOf(cut)} cut={cut} onDone={onDone} />
        : <Scheduled key={keyOf(cut)} cut={cut} onDone={onDone} />)}
    </>
  );
}
