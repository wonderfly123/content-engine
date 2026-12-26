"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { GridPreview } from "@/components/organic/grid-preview";
import { ApprovalNote } from "@/components/layout/approval-note";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ClipNoteDraft } from "@/lib/reels/clip-notes";
import { collabLabel, modeProblem, placementLabel, tagsLabel, type ReelMode } from "@/lib/reels/placement";
import { useCan } from "@/lib/stores/brand-store";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { finalReviewStart } from "@/lib/reels/plan";
import { problemTab, summaryLine, whereLabel, type PostTab } from "@/lib/reels/post-summary";
import { ClipNotes } from "./clip-notes";
import { CollabWith } from "./collab-with";
import { TagPeople } from "./tag-people";
import { useTikTokPost } from "./use-tiktok-post";
import { useCollabField } from "./use-collab";
import { WhereItGoes, type Where } from "./where-it-goes";
import { DeleteCut } from "./delete-cut";
import { CoverFramePicker } from "./cover-frame-picker";
import { CoverPhotoButtons } from "./cover-photo-choice";
import { PostSummary, PostTabs } from "./post-tabs";
import { DownloadCut } from "./download-cut";
import { HookPicker, Player, Split, cutIds, patch, send } from "./shared";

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
    <Split video={<><Player cut={cut} file={cut.final ?? cut.preview} /><DownloadCut cut={cut} file={cut.final ?? cut.preview} /></>}>
      <Badge className="w-fit">Scheduled</Badge>
      <p className="text-sm text-muted-foreground">
        {cut.scheduledFor ? new Date(cut.scheduledFor).toLocaleString() : ""} · {placementLabel(cut)}. See the Calendar.
      </p>
      {collabLabel(cut) && <p className="text-sm text-muted-foreground">{collabLabel(cut)}</p>}
      {tagsLabel(cut) && <p className="text-sm text-muted-foreground">{tagsLabel(cut)}</p>}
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
  // A planned cut (the Plan page) starts from its plan; otherwise from the choices saved with "Save for later", if any.
  const [start] = useState(() => { const d = new Date(Date.now() + 24 * 3600_000); d.setHours(9, 0, 0, 0); return finalReviewStart(cut, localDateTimeValue(d)); });
  const [when, setWhen] = useState(start.when);
  // "Where it goes": the trial choice has a second step (graduate by hand or automatically).
  const [where, setWhere] = useState<Where>(start.where);
  const [autoGraduate, setAutoGraduate] = useState(start.autoGraduate);
  const mode: ReelMode = where === "trial-manual" && autoGraduate ? "trial-auto" : where;
  const instagramStory = mode === "story";
  // "Collab with": up to 3 accounts as chips. A cut nobody chose for yet starts with the suggestions (in the field only: nothing is
  // saved or invited until approve or save). A Story has none, so the field is hidden and nothing is sent.
  // A plan's collaborators count as a chosen list (no suggestions are filled in over them).
  const collab = useCollabField({ ref: cut.ref, collaborators: start.collaborators });
  const collaborators = instagramStory ? [] : collab.names;
  // "Tag people" ("Mention people" on a Story): up to 20 accounts (the plan's, else the cut's saved list).
  const [userTags, setUserTags] = useState<string[]>(start.userTags ?? []);
  const [note, setNote] = useState("");
  const [clipNotes, setClipNotes] = useState<ClipNoteDraft[]>([]);
  // Notes can be pinned to clips when the finished video still runs on the clip list's timing (no trim was applied to it).
  const canPin = cut.clips && !cut.edits;
  // The cover is the frame people see on the profile grid: the editor's pick until the reviewer picks another.
  const [coverAt, setCoverAt] = useState<number | null>(cut.coverAt ?? null);
  // Or a photo from the brand's library as the cover: saved as soon as it is picked.
  const [photoId, setPhotoId] = useState<string | null>(cut.coverAssetId ?? null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const file = cut.final ?? cut.preview;
  // Which tab is open, and the tab a failed action pointed at (it gets a dot until the next try).
  const [tab, setTab] = useState<PostTab>("post");
  const [errTab, setErrTab] = useState<PostTab | null>(null);
  const failed = (e: unknown) => {
    const message = (e as Error).message;
    const t = problemTab(message);
    setErrTab(t);
    if (t) setTab(t);
    toast.error(message);
  };

  const schedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tiktok.on ? { ...cutIds(cut), caption, when: new Date(when).toISOString(), ...(coverAt !== null ? { coverAt } : {}), hook: burned, tiktok: tiktok.options } : { ...cutIds(cut), caption: story ? "" : caption, when: new Date(when).toISOString(), mode, ...(story ? {} : { ...(coverAt !== null ? { coverAt } : {}), collaborators }), userTags, hook: local ? hook.trim() : burned }),
    }),
    onMutate: () => setErrTab(null),
    onSuccess: () => { toast.success(textChanges && !tiktok.on ? "Approved. The editor adds the text, then it goes on the calendar." : "Approved and on the calendar"); onDone(); },
    onError: failed,
  });
  // Opening on-screen text: one of the editor's drafts, the reviewer's own words, or none. It travels with the approval.
  const burned = cut.hookBurned ?? "";
  const [hook, setHook] = useState(cut.hook ?? burned);
  const textChanges = local && hook.trim() !== burned;
  const qc = useQueryClient();
  const [savedHook, setSavedHook] = useState(cut.hook ?? burned);
  const saveHook = useMutation({
    mutationFn: (text: string) => patch(cut, { action: "save_hook", hook: text }).then(() => text),
    onSuccess: (text) => { setSavedHook(text); toast.success("Opening text saved"); void qc.invalidateQueries({ queryKey: ["reels"] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  const saveChoices = useMutation({
    mutationFn: () => patch(cut, { action: "save_choices", mode, coverAt: instagramStory ? null : coverAt, ...(!instagramStory && canApprove && collab.chosen ? { collaborators } : {}), ...(canApprove ? { userTags } : {}), caption: instagramStory ? "" : caption, ...(local ? { hook: hook.trim() } : {}) }),
    onMutate: () => setErrTab(null),
    onSuccess: () => { toast.success("Saved. Ready to schedule."); onDone(); },
    onError: failed,
  });
  const sendBack = useMutation({
    mutationFn: () => patch(cut, { action: "request_changes", note, clipNotes }),
    onSuccess: () => { toast.success(clipNotes.length ? "Sent back with your notes" : "Sent back with your note"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = schedule.isPending || sendBack.isPending || saveChoices.isPending;
  // To TikTok instead of Instagram: its own choices replace where it goes, collaborators, tags and Save for later. Its cover is
  // a frame (TikTok takes no photo), or the first one when none is saved.
  const tiktok = useTikTokPost({ id: `tiktok-${cut.ref}`, seconds: cut.seconds, disabled: busy, canApprove });
  const story = !tiktok.on && instagramStory;
  const incomplete = !story && (!caption.trim() || (!tiktok.on && !photoId && coverAt === null));
  const tiktokText = tiktok.on && textChanges ? "The new opening text is not on the video. Pick the text it has now, or send it back to the editor first." : null;

  const storyNote = story ? modeProblem(mode, { seconds: cut.seconds }) : null;

  const cover = !story && (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted-foreground">Cover (thumbnail)</span>
      {/* One picker for both covers: the photo held here is shown before the cut reloads, and saving a frame takes it off. */}
      <CoverFramePicker cut={{ ...cut, coverAssetId: photoId ?? undefined }} videoRef={videoRef} file={file} coverAt={coverAt} canSave={canEdit} disabled={busy}
        onSaved={(at) => { setCoverAt(at); setPhotoId(null); }}>
        <CoverPhotoButtons cut={cut} onChange={setPhotoId} disabled={busy} chosen={Boolean(photoId)} />
      </CoverFramePicker>
      {tiktok.on && photoId && <p className="text-xs text-muted-foreground">TikTok can&apos;t use a photo as the cover. It gets {coverAt === null ? "the first frame of the video" : "the frame saved before the photo"}.</p>}
    </div>
  );

  const postTab = (
    <>
      {cut.choicesSavedAt && <p className="text-xs text-muted-foreground">Saved {new Date(cut.choicesSavedAt).toLocaleDateString()}, ready to schedule.</p>}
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
        <>
          {tiktok.chooser}
          {tiktok.on ? tiktok.fields : <WhereItGoes where={where} onWhere={setWhere} autoGraduate={autoGraduate} onAuto={setAutoGraduate} />}
          <label htmlFor={`when-${cut.ref}`} className="text-xs font-medium text-muted-foreground">Date and time</label>
          <Input id={`when-${cut.ref}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Post time" />
          {!tiktok.on && !Number.isNaN(new Date(when).getTime()) && <GridPreview cut={cut} when={when} coverAt={coverAt} coverAssetId={photoId} mode={mode} />}
        </>
      )}
      {story && <p className="text-xs text-muted-foreground">A Story has no caption and no cover on Instagram, so neither is sent.</p>}
    </>
  );

  const captionTab = !story && (
    <>
      <label htmlFor={`caption-${cut.ref}`} className="text-xs font-medium text-muted-foreground">Post caption</label>
      <Textarea id={`caption-${cut.ref}`} value={caption} onChange={(e) => setCaption(e.target.value)} rows={12} className="min-h-64" placeholder="Caption for the post" />
    </>
  );

  const peopleTab = canApprove && !tiktok.on && (
    <>
      {!story && <CollabWith id={`collab-${cut.ref}`} cutRef={cut.ref} names={collab.names} onChange={collab.setNames} suggestions={collab.suggestions} />}
      <TagPeople id={`tags-${cut.ref}`} story={story} cutRef={cut.ref} names={userTags} onChange={setUserTags} suggestions={collab.suggestions} />
    </>
  );

  const line = summaryLine({ when, where: tiktok.on ? "TikTok" : whereLabel(mode), collabs: tiktok.on ? 0 : collaborators.length, tags: tiktok.on ? 0 : userTags.length });
  const footer = (
    <PostSummary line={line}>
      {canApprove ? (
        <>
          {storyNote && <p className="text-sm text-destructive">{storyNote}</p>}
          {incomplete && <p className="text-xs text-muted-foreground">{!caption.trim() ? "Add a caption" : "Pick a cover"} to approve{tiktok.on ? "" : " or save"}.</p>}
          {(tiktokText ?? tiktok.problem) && <p className="text-xs text-muted-foreground">{tiktokText ?? tiktok.problem}</p>}
          {tiktok.consent}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => schedule.mutate()} disabled={busy || !!storyNote || !when || incomplete || (tiktok.on && (!tiktok.options || !!tiktokText))}>
              <Check className="mr-2 h-4 w-4" aria-hidden="true" />{schedule.isPending ? (textChanges && !tiktok.on ? "Saving…" : "Hosting and scheduling…") : "Approve and schedule"}
            </Button>
            {!tiktok.on && (
              <Button variant="outline" onClick={() => saveChoices.mutate()} disabled={busy || !!storyNote || incomplete}>
                {saveChoices.isPending ? "Saving…" : "Save for later"}
              </Button>
            )}
            {local && hook.trim() !== savedHook.trim() && (
              <Button variant="outline" onClick={() => saveHook.mutate(hook.trim())} disabled={busy || saveHook.isPending}>
                {saveHook.isPending ? "Saving…" : "Save"}
              </Button>
            )}
          </div>
        </>
      ) : (
        <ApprovalNote />
      )}
    </PostSummary>
  );

  const changesTab = canEdit ? (
    <>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{cut.localOrigin ? "Send it back to the editor" : "Send it back to whoever made it"}</h3>
        {canPin && (
          <div className="flex flex-col gap-1.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">One clip</h4>
            <ClipNotes cut={cut} videoRef={videoRef} notes={clipNotes} onChange={setClipNotes} disabled={busy} />
          </div>
        )}
        <div className="flex flex-col gap-1.5 rounded-md border p-2">
          {canPin && <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">The whole video</h4>}
          <Input placeholder={canPin ? "Music, pacing, anything about the whole video" : "Say what should change"} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note on the whole video" />
        </div>
        <Button className="self-start" variant="outline" onClick={() => sendBack.mutate()} disabled={busy || (!note.trim() && clipNotes.length === 0)}>
          Send back{clipNotes.length > 0 ? ` with ${clipNotes.length} clip note${clipNotes.length === 1 ? "" : "s"}` : ""}
        </Button>
      </section>
      <DeleteCut cut={cut} onDone={onDone} disabled={busy} />
    </>
  ) : null;

  return (
    <Split video={<><Player cut={cut} file={file} videoRef={videoRef} /><DownloadCut cut={cut} file={file} />{cover}</>} footer={footer}>
      <PostTabs tab={tab} onTab={setTab} post={postTab} caption={captionTab} people={peopleTab} changes={changesTab}
        problems={{ post: !!storyNote || errTab === "post", caption: (!story && !caption.trim()) || errTab === "caption", people: errTab === "people" }} />
    </Split>
  );
}
