"use client";

import { useId, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { send } from "@/components/reels/shared";
import { fillPlan } from "@/lib/reels/plan-fill";
import { addDays, isPictureCut, localDay, type Planned } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { cn } from "@/lib/utils";

const day = (date: string) => format(new Date(`${date}T12:00:00`), "MMM d");
const posts = (n: number) => `${n} post${n === 1 ? "" : "s"}`;

type Run = { done: number; total: number; ok: number; failed: { title: string; error: string }[]; running: boolean };

/** A row of number buttons (one is pressed), in place of a native select. */
function Choice({ label, values, value, onChange }: { label: string; values: number[]; value: number; onChange: (n: number) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground" id={id}>{label}</span>
      <div role="group" aria-labelledby={id} className="flex gap-1.5">
        {values.map((n) => (
          <Button key={n} type="button" variant={n === value ? "default" : "outline"} aria-pressed={n === value} className={cn("min-h-10 min-w-12 cursor-pointer", n === value && "bg-orange-500 text-white hover:bg-orange-600 branded:bg-primary branded:text-primary-foreground branded:hover:bg-primary/90")} onClick={() => onChange(n)}>
            {n}
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * "Plan these": the chosen unplanned cuts get a day and time each, a set number of feed posts and trial Reels a day from
 * a start date, around what is already planned (fillPlan). Each plan is saved one after another through the Plan
 * page's own route; one that is refused is listed and the rest go on. Nothing is scheduled.
 */
export function PlanThese({ cuts, planned, open, onOpenChange, onDone }: { cuts: ReelCutView[]; planned: Planned[]; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const qc = useQueryClient();
  const [start, setStart] = useState(() => addDays(localDay(), 1));
  const [feedPerDay, setFeedPerDay] = useState(1);
  const [trialPerDay, setTrialPerDay] = useState(0);
  const [run, setRun] = useState<Run | null>(null);

  const result = useMemo(() => fillPlan(cuts, planned, { start, feedPerDay, trialPerDay }), [cuts, planned, start, feedPerDay, trialPerDay]);
  const placed = result.ok ? result.placed : [];
  const left = result.ok ? result.left : [];
  const titleOf = (ref: string) => cuts.find((c) => c.ref === ref)?.title ?? "A cut";
  const pictures = cuts.filter(isPictureCut).length;

  const summary = !result.ok
    ? result.problem
    : placed.length === 0
      ? "Nothing can be placed with these settings."
      : result.first === result.last
        ? `${posts(placed.length)} on ${day(result.first!)}.`
        : `${posts(placed.length)} from ${day(result.first!)} to ${day(result.last!)}.`;

  const go = async () => {
    setRun({ done: 0, total: placed.length, ok: 0, failed: [], running: true });
    let ok = 0;
    const failed: Run["failed"] = [];
    for (const [i, { ref, plan }] of placed.entries()) {
      try {
        await send("/api/reels", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref, action: "set_plan", plan }) });
        ok += 1;
      } catch (err) {
        failed.push({ title: titleOf(ref), error: (err as Error).message });
      }
      setRun({ done: i + 1, total: placed.length, ok, failed: [...failed], running: i + 1 < placed.length });
    }
    void qc.invalidateQueries({ queryKey: ["reels"] });
    if (failed.length) toast.error(`${ok} planned, ${failed.length} failed`);
    else toast.success(`${ok} planned.`);
    if (ok > 0 && failed.length === 0) { setRun(null); onOpenChange(false); onDone(); }
  };

  const close = (o: boolean) => {
    if (run?.running) return;
    onOpenChange(o);
    if (!o) {
      const planAny = (run?.ok ?? 0) > 0;
      setRun(null);
      if (planAny) onDone();
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Plan {cuts.length} {cuts.length === 1 ? "cut" : "cuts"}</DialogTitle>
          <DialogDescription>Each one gets a day and time on the timeline. Nothing is scheduled until you press Schedule all.</DialogDescription>
        </DialogHeader>

        {!run && (
          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" htmlFor="plan-these-start">
              Start date
              <Input id="plan-these-start" type="date" value={start} className="min-h-10" onChange={(e) => setStart(e.target.value)} />
            </label>
            <Choice label="Feed posts per day" values={[1, 2, 3]} value={feedPerDay} onChange={setFeedPerDay} />
            <Choice label="Trial Reels per day" values={[0, 1, 2, 3]} value={trialPerDay} onChange={setTrialPerDay} />

            <div className="flex flex-col gap-1 rounded-md bg-muted/50 p-3 text-sm" aria-live="polite">
              <p className="font-medium">{summary}</p>
              {trialPerDay > 0 && pictures > 0 && (
                <p className="text-xs text-muted-foreground">{pictures === 1 ? "1 cut is a picture post" : `${pictures} cuts are picture posts`} and can't be a trial Reel, so {pictures === 1 ? "it takes" : "they take"} a feed slot.</p>
              )}
              {left.length > 0 && (
                <div className="text-xs">
                  <p className="text-destructive">{left.length === 1 ? "1 cut can't be placed:" : `${left.length} cuts can't be placed:`}</p>
                  <ul className="list-disc pl-4">
                    {left.map((l) => <li key={l.ref}><span className="font-medium">{titleOf(l.ref)}</span> {l.reason}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {run && (
          <div className="flex flex-col gap-2" aria-live="polite">
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
              <div className="h-full bg-orange-500 branded:bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${run.total ? (run.done / run.total) * 100 : 100}%` }} />
            </div>
            <p className="text-sm">{run.running ? `Planning ${run.done + 1} of ${run.total}…` : `Done: ${run.ok} planned${run.failed.length ? `, ${run.failed.length} failed` : ""}.`}</p>
            {run.failed.length > 0 && (
              <ul className="flex flex-col gap-0.5 text-xs">
                {run.failed.map((f, i) => <li key={`${f.title}-${i}`}><span className="font-medium">{f.title}</span> <span className="text-destructive">{f.error}</span></li>)}
              </ul>
            )}
          </div>
        )}

        <DialogFooter>
          {!run ? (
            <>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={() => void go()} disabled={placed.length === 0}>Plan {placed.length}</Button>
            </>
          ) : (
            <Button onClick={() => close(false)} disabled={run.running}>{run.running ? "Planning…" : "Close"}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
