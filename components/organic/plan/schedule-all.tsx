"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { planInstant } from "@/lib/reels/plan";
import { scheduleBody, scheduleSummary } from "@/lib/reels/plan-schedule";
import type { Planned } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";

const day = (date: string) => format(new Date(`${date}T12:00:00`), "MMM d");

type Run = { done: number; total: number; ok: number; failed: { title: string; error: string }[]; running: boolean };

/**
 * Schedule all: a confirmation listing how many posts go, over which days, and what is skipped, then each planned cut
 * is scheduled one by one through Final review's own route. A cut that fails is listed and the rest go on.
 */
export function ScheduleAll({ cuts }: { cuts: Planned<ReelCutView>[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const summary = scheduleSummary(cuts);

  const start = async () => {
    const list = summary.ready;
    setRun({ done: 0, total: list.length, ok: 0, failed: [], running: true });
    let ok = 0;
    const failed: Run["failed"] = [];
    for (const [i, cut] of list.entries()) {
      try {
        if (planInstant(cut.plan).getTime() < Date.now() + 60_000) throw new Error("the date is in the past");
        const res = await fetch("/api/reels/schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scheduleBody(cut)) });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        ok += 1;
      } catch (err) {
        failed.push({ title: cut.title, error: (err as Error).message });
      }
      setRun({ done: i + 1, total: list.length, ok, failed: [...failed], running: i + 1 < list.length });
    }
    for (const key of ["reels", "ig-scheduled-posts", "organic-reels", "organic-posts"]) void qc.invalidateQueries({ queryKey: [key] });
    if (failed.length) toast.error(`${ok} scheduled, ${failed.length} failed`);
    else toast.success(`${ok} scheduled. They're in Scheduled now.`);
  };

  const close = (o: boolean) => {
    if (run?.running) return;
    setOpen(o);
    if (!o) setRun(null);
  };

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={cuts.length === 0} className="min-h-10 cursor-pointer">
        <CalendarCheck className="mr-2 h-4 w-4" aria-hidden="true" />Schedule all
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Schedule the plan</DialogTitle>
            <DialogDescription>
              {summary.range
                ? `${summary.ready.length} post${summary.ready.length === 1 ? "" : "s"} from ${day(summary.range.first)} to ${day(summary.range.last)} go on the calendar.`
                : "Nothing in the plan can be scheduled yet."}
            </DialogDescription>
          </DialogHeader>

          {!run && summary.skipped.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">Skipped ({summary.skipped.length})</h3>
              <ul className="flex flex-col gap-0.5 text-xs">
                {summary.skipped.map(({ cut, problems }) => (
                  <li key={cut.ref}><span className="font-medium">{cut.title}</span> <span className="text-destructive">{problems.map((p) => p.text.toLowerCase()).join(", ")}</span></li>
                ))}
              </ul>
            </div>
          )}
          {!run && summary.warned.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {summary.warned.length} post{summary.warned.length === 1 ? " shares" : "s share"} a day with another feed post. They go ahead.
            </p>
          )}

          {run && (
            <div className="flex flex-col gap-2" aria-live="polite">
              <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
                <div className="h-full bg-orange-500 transition-[width] motion-reduce:transition-none" style={{ width: `${run.total ? (run.done / run.total) * 100 : 100}%` }} />
              </div>
              <p className="text-sm">{run.running ? `Scheduling ${run.done + 1} of ${run.total}…` : `Done: ${run.ok} scheduled${run.failed.length ? `, ${run.failed.length} failed` : ""}.`}</p>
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
                <Button onClick={() => void start()} disabled={summary.ready.length === 0}>Schedule {summary.ready.length}</Button>
              </>
            ) : (
              <Button onClick={() => close(false)} disabled={run.running}>{run.running ? "Scheduling…" : "Close"}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
