"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLink, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CaptionField, useCaptionDraft } from "@/components/reels/caption-step";
import { CollabWith } from "@/components/reels/collab-with";
import { TagPeople } from "@/components/reels/tag-people";
import { isPicture, pictureSubtitle } from "@/components/reels/picture-logic";
import { PostSummary, PostTabs } from "@/components/reels/post-tabs";
import { Player } from "@/components/reels/shared";
import { SlideViewer } from "@/components/reels/slide-viewer";
import { useCollabField } from "@/components/reels/use-collab";
import { WhereItGoes, type Where } from "@/components/reels/where-it-goes";
import { cn } from "@/lib/utils";
import { isPlanDate, isPlanTime, isTrialMode, MAX_PLAN_NOTE, PLAN_SEASONS, SEASON_LABELS, type CutPlan, type PlanSeason } from "@/lib/reels/plan";
import type { PlanProblem, Planned } from "@/lib/reels/plan-layout";
import { summaryLine, whereLabel, type PostTab } from "@/lib/reels/post-summary";
import type { ReelMode } from "@/lib/reels/placement";
import type { ReelCutView } from "@/lib/reels/stores/types";

const whereOf = (mode: ReelMode): Where => (mode === "trial-auto" ? "trial-manual" : mode);

/**
 * The selected planned post: its video (or the carousel), date and time, where it goes, collaborators, the plan's
 * note and season, what is wrong with it, a link to Final review and Remove from plan. Every change saves at once.
 */
export function PlanPanel({
  cut, problems, slug, canEdit, canApprove, onSave, onRemove,
}: {
  cut: Planned<ReelCutView>;
  problems: PlanProblem[];
  slug: string;
  canEdit: boolean;
  canApprove: boolean;
  onSave: (plan: CutPlan) => void;
  onRemove: () => void;
}) {
  const plan = cut.plan;
  const picture = isPicture(cut);
  const [date, setDate] = useState(plan.date);
  const [time, setTime] = useState(plan.time);
  const [note, setNote] = useState(plan.note ?? "");
  // A drag on the timeline moves the post while this is open: the fields follow.
  useEffect(() => setDate(plan.date), [plan.date]);
  useEffect(() => setTime(plan.time), [plan.time]);
  // The plan's collaborators, never the suggestions: nothing is filled in for the person here.
  const collab = useCollabField({ ref: cut.ref, collaborators: plan.collaborators });
  const [tagNames, setTagNames] = useState<string[]>(plan.userTags ?? []);
  useEffect(() => setTagNames(plan.userTags ?? []), [plan.userTags]);
  const save = (next: Partial<CutPlan>) => onSave({ ...plan, ...next });
  const trial = isTrialMode(plan.mode);
  const story = plan.mode === "story";
  const canCollab = canApprove && !trial && !story;
  // Tags are allowed on every Reel and picture post, a trial one too; never on a Story.
  const canTag = canApprove && !story;
  const tags = plan.userTags ?? [];
  const id = (name: string) => `plan-${name}-${cut.ref}`;
  // The post caption, edited here too: saved on blur, then the plan refetches so "No caption" clears.
  const qc = useQueryClient();
  const captionDraft = useCaptionDraft(cut);
  const caption = {
    ...captionDraft,
    saveQuietly: () => {
      captionDraft.save().then(() => qc.invalidateQueries({ queryKey: ["reels"] }), (e) => toast.error((e as Error).message));
    },
  };

  const [tab, setTab] = useState<PostTab>("post");
  const codes = new Set(problems.map((p) => p.code));

  const postTab = (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("date")}>
          Date
          <Input id={id("date")} type="date" value={date} disabled={!canEdit} className="min-h-10"
            onChange={(e) => { setDate(e.target.value); if (isPlanDate(e.target.value)) save({ date: e.target.value }); }} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("time")}>
          Time
          <Input id={id("time")} type="time" value={time} disabled={!canEdit} className="min-h-10"
            onChange={(e) => { setTime(e.target.value); if (isPlanTime(e.target.value)) save({ time: e.target.value }); }} />
        </label>
      </div>

      {!picture && canEdit && (
        <WhereItGoes
          where={whereOf(plan.mode)}
          onWhere={(w) => save({ mode: w, ...(w === "trial-manual" || w === "story" ? { collaborators: [] } : {}), ...(w === "story" ? { userTags: undefined } : {}) })}
          autoGraduate={plan.mode === "trial-auto"}
          onAuto={(auto) => save({ mode: auto ? "trial-auto" : "trial-manual" })}
        />
      )}

      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("season")}>
        Season
        <select id={id("season")} value={plan.season ?? ""} disabled={!canEdit}
          onChange={(e) => save({ season: (e.target.value || undefined) as PlanSeason | undefined })}
          className="min-h-10 rounded-md border bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <option value="">None</option>
          {PLAN_SEASONS.map((s) => <option key={s} value={s}>{SEASON_LABELS[s]}</option>)}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor={id("note")}>
        Plan note
        <Textarea id={id("note")} value={note} rows={2} maxLength={MAX_PLAN_NOTE} disabled={!canEdit} placeholder="Why it goes here"
          onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note.trim() !== (plan.note ?? "")) save({ note: note.trim() || undefined }); }} />
      </label>
    </>
  );

  const captionTab = !story && (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">Caption</span>
      <CaptionField draft={caption} disabled={!canEdit} rows={10} />
    </div>
  );

  const peopleTab = !story && (
    <>
      {canCollab && (
        <CollabWith id={id("collab")} cutRef={cut.ref} names={collab.names} suggestions={collab.suggestions}
          onChange={(names) => { collab.setNames(names); save({ collaborators: names }); }} />
      )}
      {!canCollab && plan.collaborators.length > 0 && <p className="text-xs text-muted-foreground">Collab with {plan.collaborators.map((n) => `@${n}`).join(", ")}</p>}
      {canTag && (
        <TagPeople id={id("tags")} cutRef={cut.ref} names={tagNames} suggestions={collab.suggestions}
          onChange={(names) => { setTagNames(names); save({ userTags: names.length > 0 ? names : undefined }); }} />
      )}
      {!canTag && tags.length > 0 && <p className="text-xs text-muted-foreground">Tagged {tags.map((n) => `@${n}`).join(", ")}</p>}
      {!canCollab && !canTag && plan.collaborators.length === 0 && tags.length === 0 && <p className="text-xs text-muted-foreground">No collaborators or people tagged.</p>}
    </>
  );

  const where = picture ? (cut.kind === "image" ? "Single picture" : "Carousel") : whereLabel(plan.mode);
  const line = summaryLine({ when: `${date}T${time}`, where, collabs: plan.collaborators.length, tags: tags.length });

  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-3" aria-label={`Planned post: ${cut.title}`}>
      <div className="mx-auto w-full max-w-[15rem]">
        {picture ? <SlideViewer cut={cut} /> : <Player cut={cut} file={cut.final ?? cut.preview} />}
      </div>
      <div>
        <h2 className="break-words text-sm font-semibold">{cut.title}</h2>
        {picture && <p className="text-xs text-muted-foreground">{pictureSubtitle(cut)} · on the grid</p>}
        {!picture && !story && <p className="text-xs text-muted-foreground">The cover is set in Final review.</p>}
      </div>

      {problems.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" aria-label="Problems">
          {problems.map((p) => (
            <li key={p.code} className={cn("rounded-md px-2 py-1", p.blocker ? "bg-destructive/10 text-destructive" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200")}>
              {p.text}{p.blocker ? ". Schedule all skips it until this is fixed." : "."}
            </li>
          ))}
        </ul>
      )}

      <PostTabs tab={tab} onTab={setTab} post={postTab} caption={captionTab} people={peopleTab}
        problems={{ post: codes.has("past") || codes.has("same-day"), caption: codes.has("no-caption"), people: codes.has("trial-collabs") }} />

      <div className="flex flex-col gap-2 border-t pt-3">
        <PostSummary line={line} />
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm" className="min-h-9">
            <Link href={`/instagram/final?brand=${encodeURIComponent(slug)}&cut=${encodeURIComponent(cut.ref)}`}>
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Open in Final review
            </Link>
          </Button>
          {canEdit && (
            <Button variant="outline" size="sm" className="min-h-9" onClick={onRemove}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Remove from plan
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
