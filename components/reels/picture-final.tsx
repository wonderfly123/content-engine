"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { ApprovalNote } from "@/components/layout/approval-note";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { collabLabel, tagsLabel } from "@/lib/reels/placement";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { finalReviewStart } from "@/lib/reels/plan";
import { isPictureStory } from "@/lib/reels/slide-frame";
import { problemTab, summaryLine, type PostTab } from "@/lib/reels/post-summary";
import { useCan } from "@/lib/stores/brand-store";
import { CollabWith } from "./collab-with";
import { TagPeople } from "./tag-people";
import { useCollabField } from "./use-collab";
import { pictureScheduleBody, pictureTypeLabel, pictureWhere, postsToLine } from "./picture-logic";
import { SlideViewer } from "./slide-viewer";
import { useSlideReorder } from "./use-slide-reorder";
import { DeleteCut } from "./delete-cut";
import { DownloadPictures } from "./download-cut";
import { PostSummary, PostTabs } from "./post-tabs";
import { Split, cutIds, patch, send } from "./shared";

function localDateTimeValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A scheduled carousel or picture post. It can be taken off the calendar here, back to Final review. */
export function PictureScheduled({ cut, onDone }: { cut: ReelCutView; onDone: () => void }) {
  const canApprove = useCan("approve");
  const story = isPictureStory(cut);
  const unschedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Unscheduled. It's back in Final review."); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Split video={<><SlideViewer cut={cut} /><DownloadPictures cut={cut} /></>}>
      <Badge className="w-fit">Scheduled</Badge>
      <p className="text-sm text-muted-foreground">
        {cut.scheduledFor ? new Date(cut.scheduledFor).toLocaleString() : ""} · {pictureTypeLabel(cut)}. See the Calendar.
      </p>
      {!story && collabLabel(cut) && <p className="text-sm text-muted-foreground">{collabLabel(cut)}</p>}
      {tagsLabel(cut) && <p className="text-sm text-muted-foreground">{tagsLabel(cut)}</p>}
      {!story && cut.caption && <p className="whitespace-pre-wrap text-sm">{cut.caption}</p>}
      {canApprove && (
        <>
          <Button variant="outline" className="min-h-10 w-fit" onClick={() => unschedule.mutate()} disabled={unschedule.isPending}>
            {unschedule.isPending ? "Unscheduling…" : "Unschedule"}
          </Button>
          <p className="text-xs text-muted-foreground">Takes it off the calendar and back to Final review.</p>
        </>
      )}
    </Split>
  );
}

/** Final review of a carousel or single picture: confirm the caption, pick a time, approve. No cover, no Reel type. A photo Story: the time, and anyone to mention. */
export function PictureFinal({ cut, onDone }: { cut: ReelCutView; onDone: () => void }) {
  const canApprove = useCan("approve");
  const canEdit = useCan("edit");
  const story = isPictureStory(cut);
  const reorder = useSlideReorder(cut);
  const [caption, setCaption] = useState(cut.caption ?? "");
  // A planned piece (the Plan page) starts at its planned time with its planned collaborators.
  const [start] = useState(() => { const d = new Date(Date.now() + 24 * 3600_000); d.setHours(9, 0, 0, 0); return finalReviewStart(cut, localDateTimeValue(d)); });
  const [when, setWhen] = useState(start.when);
  const [note, setNote] = useState("");
  const collab = useCollabField({ ref: cut.ref, collaborators: start.collaborators });
  const [userTags, setUserTags] = useState<string[]>(start.userTags ?? []);

  const [tab, setTab] = useState<PostTab>("post");
  const [errTab, setErrTab] = useState<PostTab | null>(null);

  const schedule = useMutation({
    mutationFn: () => send("/api/reels/schedule", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pictureScheduleBody(cut, caption, when, collab.names, userTags)),
    }),
    onMutate: () => setErrTab(null),
    onSuccess: () => { toast.success("Approved and on the calendar"); onDone(); },
    onError: (e) => {
      const message = (e as Error).message;
      const t = problemTab(message);
      setErrTab(t);
      if (t) setTab(t);
      toast.error(message);
    },
  });
  const sendBack = useMutation({
    mutationFn: () => patch(cut, { action: "request_changes", note }),
    onSuccess: () => { toast.success("Sent back with your note"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = schedule.isPending || sendBack.isPending;

  const postTab = (
    <>
      <p className="text-sm text-muted-foreground">{postsToLine(cut)}</p>
      {canApprove && (
        <>
          <label htmlFor={`when-${cut.ref}`} className="text-xs font-medium text-muted-foreground">Date and time</label>
          <Input id={`when-${cut.ref}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="min-h-10" aria-label="Post time" />
        </>
      )}
    </>
  );
  const captionTab = (
    <>
      <label htmlFor={`caption-${cut.ref}`} className="text-xs font-medium text-muted-foreground">Post caption</label>
      <Textarea id={`caption-${cut.ref}`} value={caption} onChange={(e) => setCaption(e.target.value)} rows={12} className="min-h-64" placeholder="Caption for the post" />
    </>
  );
  const peopleTab = canApprove && (
    <>
      {!story && <CollabWith id={`collab-${cut.ref}`} cutRef={cut.ref} names={collab.names} onChange={collab.setNames} suggestions={collab.suggestions} />}
      <TagPeople id={`tags-${cut.ref}`} story={story} cutRef={cut.ref} names={userTags} onChange={setUserTags} suggestions={collab.suggestions} />
    </>
  );
  const where = pictureWhere(cut);
  const needsCaption = !story && !caption.trim();
  const footer = (
    <PostSummary line={summaryLine({ when, where, collabs: story ? 0 : collab.names.length, tags: userTags.length })}>
      {canApprove ? (
        <>
          {needsCaption && <p className="text-xs text-muted-foreground">Add a caption to approve.</p>}
          <Button className="min-h-10 w-fit" onClick={() => schedule.mutate()} disabled={busy || needsCaption || !when}>
            <Check className="mr-2 h-4 w-4" aria-hidden="true" />{schedule.isPending ? "Scheduling…" : "Approve and schedule"}
          </Button>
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
        <div className="flex gap-2">
          <Input placeholder="Say what should change" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Overall note" className="min-h-10" />
          <Button variant="outline" className="min-h-10" onClick={() => sendBack.mutate()} disabled={busy || !note.trim()}>Send back</Button>
        </div>
      </section>
      <DeleteCut cut={cut} onDone={onDone} disabled={busy} />
    </>
  ) : null;

  return (
    <Split video={<><SlideViewer cut={cut} onReorder={reorder} /><DownloadPictures cut={cut} /></>} footer={footer}>
      <PostTabs tab={tab} onTab={setTab} post={postTab} caption={story ? null : captionTab} people={peopleTab} changes={changesTab}
        problems={{ caption: needsCaption || errTab === "caption", people: errTab === "people", post: errTab === "post" }} />
    </Split>
  );
}
