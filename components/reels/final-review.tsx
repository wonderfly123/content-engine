"use client";

import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { ApprovalNote } from "@/components/layout/approval-note";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ClipNoteDraft } from "@/lib/reels/clip-notes";
import { modeProblem, placementLabel, PLACEMENT_OPTIONS, type ReelMode } from "@/lib/reels/placement";
import { useCan } from "@/lib/stores/brand-store";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { ClipNotes } from "./clip-notes";
import { DeleteCut } from "./delete-cut";
import { HookPicker, Player, Split, cutIds, mediaUrl, patch, send } from "./shared";

function localDateTimeValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A cut on the calendar. It can be taken off it here (Unschedule), back to Final review. */
export function Scheduled({ cut, onDone }: { cut: ReelCutView; onDone: () => void }) {
  const canApprove = useCan("approve");
  const unschedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Unscheduled. It's back in Final review."); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Split video={<Player cut={cut} file={cut.final ?? cut.preview} />}>
      <Badge className="w-fit">Scheduled</Badge>
      <p className="text-sm text-muted-foreground">
        {cut.scheduledFor ? new Date(cut.scheduledFor).toLocaleString() : ""} · {placementLabel(cut)}. See the Calendar.
      </p>
      {cut.caption && <p className="whitespace-pre-wrap text-sm">{cut.caption}</p>}
      {canApprove && (
        <>
          <Button variant="outline" className="w-fit" onClick={() => unschedule.mutate()} disabled={unschedule.isPending}>
            {unschedule.isPending ? "Unscheduling…" : "Unschedule"}
          </Button>
          <p className="text-xs text-muted-foreground">Takes it off the calendar and back to Final review. A new version can only be sent while it is not scheduled.</p>
        </>
      )}
    </Split>
  );
}

/**
 * Finished video: confirm the opening text, cover and caption, then pick a time to put it on the calendar.
 * Changing the opening text needs the cut's local files on this server, so that part is left out without them.
 */
export function FinalReview({ cut, onDone }: { cut: ReelCutView; onDone: () => void }) {
  const local = cut.local;
  const canApprove = useCan("approve");
  const canEdit = useCan("edit");
  const [caption, setCaption] = useState(cut.caption ?? "");
  const [when, setWhen] = useState(() => { const d = new Date(Date.now() + 24 * 3600_000); d.setHours(9, 0, 0, 0); return localDateTimeValue(d); });
  // "Where it goes": the trial choice has a second step (graduate by hand or automatically).
  const [where, setWhere] = useState<"normal" | "reels-only" | "trial-manual" | "story">("trial-manual");
  const [autoGraduate, setAutoGraduate] = useState(false);
  const mode: ReelMode = where === "trial-manual" && autoGraduate ? "trial-auto" : where;
  const story = mode === "story";
  const storyNote = modeProblem(mode, { seconds: cut.seconds });
  const [note, setNote] = useState("");
  const [clipNotes, setClipNotes] = useState<ClipNoteDraft[]>([]);
  // Notes can be pinned to clips when the finished video still runs on the clip list's timing (no trim was applied to it).
  const canPin = cut.clips && !cut.edits;
  // The cover is the frame people see on the profile grid. It must be confirmed here, even when the editor suggested one.
  const [coverAt, setCoverAt] = useState<number | null>(cut.coverAt ?? null);
  const [coverConfirmed, setCoverConfirmed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const file = cut.final ?? cut.preview;

  const schedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...cutIds(cut), caption: story ? "" : caption, when: new Date(when).toISOString(), mode, ...(story ? {} : { coverAt }), hook: local ? hook.trim() : burned }),
    }),
    onSuccess: () => { toast.success(textChanges ? "Approved. The editor adds the text, then it goes on the calendar." : "Approved and on the calendar"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  // Opening on-screen text: one of the editor's drafts, the reviewer's own words, or none. It travels with the approval.
  const burned = cut.hookBurned ?? "";
  const [hook, setHook] = useState(cut.hook ?? burned);
  const textChanges = local && hook.trim() !== burned;
  const sendBack = useMutation({
    mutationFn: () => patch(cut, { action: "request_changes", note, clipNotes }),
    onSuccess: () => { toast.success(clipNotes.length ? "Sent back with your notes" : "Sent back with your note"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = schedule.isPending || sendBack.isPending;

  return (
    <Split video={<Player cut={cut} file={file} videoRef={videoRef} />}>
      {local && (
        <>
          <label className="text-xs font-medium text-muted-foreground">Opening text (first seconds of the video)</label>
          <HookPicker options={cut.hookOptions ?? []} value={hook} onChange={setHook} />
          <p className="text-xs text-muted-foreground">
            {textChanges
              ? hook.trim() ? "Not on the video yet. When you approve, the editor adds this text and then puts it on the calendar at the time below." : "When you approve, the editor takes the text off and then puts it on the calendar."
              : burned ? `On the video now: "${burned}"` : "No text on the video."}
          </p>
        </>
      )}
      {canApprove && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-muted-foreground">Where it goes</legend>
          {PLACEMENT_OPTIONS.map((o) => (
            <div key={o.value} className={`rounded-md border p-2 text-sm ${where === o.value ? "border-foreground" : ""}`}>
              <label className="flex cursor-pointer items-start gap-2">
                <input type="radio" name="where" className="mt-1" checked={where === o.value} onChange={() => setWhere(o.value as typeof where)} />
                <span className="flex flex-col">
                  <span className="font-medium">{o.label}</span>
                  <span className="text-xs text-muted-foreground">{o.help}</span>
                </span>
              </label>
              {o.value === "trial-manual" && where === "trial-manual" && (
                <div className="ml-6 mt-1.5 flex flex-col gap-1 text-xs">
                  <label className="flex items-center gap-1.5"><input type="radio" name="graduate" checked={!autoGraduate} onChange={() => setAutoGraduate(false)} />I move it to everyone myself, in Instagram</label>
                  <label className="flex items-center gap-1.5"><input type="radio" name="graduate" checked={autoGraduate} onChange={() => setAutoGraduate(true)} />Instagram moves it to everyone when it does well</label>
                </div>
              )}
            </div>
          ))}
        </fieldset>
      )}
      {!story && (
        <>
        <label className="text-xs font-medium text-muted-foreground">Cover (thumbnail)</label>
        <div className="flex items-center gap-3">
          {coverAt === null ? (
            <div className="flex aspect-[9/16] w-16 shrink-0 items-center justify-center rounded-md border border-dashed text-[10px] text-muted-foreground">none</div>
          ) : (
            <video key={coverAt} src={`${mediaUrl(cut, file)}#t=${coverAt.toFixed(2)}`} muted playsInline preload="metadata" className="aspect-[9/16] w-16 shrink-0 rounded-md bg-black object-cover" aria-label="Chosen cover frame" />
          )}
          <div className="flex flex-1 flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              {coverAt === null ? "Pause the video on the frame you want as the cover." : coverConfirmed ? `Cover confirmed at ${coverAt.toFixed(1)}s.` : `Suggested cover at ${coverAt.toFixed(1)}s. Confirm it or pick another frame.`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => { setCoverAt(Number((videoRef.current?.currentTime ?? 0).toFixed(2))); setCoverConfirmed(true); }}>Use current frame</Button>
              {coverAt !== null && !coverConfirmed && <Button size="sm" onClick={() => setCoverConfirmed(true)}>Confirm cover</Button>}
            </div>
          </div>
        </div>
        </>
      )}
      {story ? (
        <p className="text-xs text-muted-foreground">A Story has no caption and no cover on Instagram, so neither is sent.</p>
      ) : (
        <>
        <label className="text-xs font-medium text-muted-foreground">Post caption</label>
        <Textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={5} placeholder="Caption for the post" />
        </>
      )}
      {canApprove ? (
        <>
      <div className="flex gap-2">
        <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="flex-1" aria-label="Post time" />
      </div>
      {storyNote && <p className="text-sm text-destructive">{storyNote}</p>}
      <Button onClick={() => schedule.mutate()} disabled={busy || !!storyNote || !when || (!story && (!caption.trim() || coverAt === null || !coverConfirmed))}>
        <Check className="mr-2 h-4 w-4" aria-hidden="true" />{schedule.isPending ? (textChanges ? "Saving…" : "Hosting and scheduling…") : "Approve and schedule"}
      </Button>
        </>
      ) : (
        <ApprovalNote />
      )}
      {canEdit && <section className="flex flex-col gap-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{cut.localOrigin ? "Or send it back to the editor" : "Or send it back to whoever made it"}</h3>
        {canPin && <ClipNotes cut={cut} videoRef={videoRef} notes={clipNotes} onChange={setClipNotes} disabled={busy} />}
        <div className="flex gap-2">
          <Input placeholder={canPin ? "Overall: music, pacing, anything about the whole video" : "Say what should change"} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Overall note" />
          <Button variant="outline" onClick={() => sendBack.mutate()} disabled={busy || (!note.trim() && clipNotes.length === 0)}>Send back</Button>
        </div>
      </section>}
      {canEdit && <DeleteCut cut={cut} onDone={onDone} disabled={busy} />}
    </Split>
  );
}
