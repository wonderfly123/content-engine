"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { hasFrame, type SlideFrame } from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { send } from "./shared";

export interface SlideFrameDraft {
  /** Each slide's zoom and place as shown (null: not framed, the whole picture centred at zoom 1). */
  of: (file: string) => SlideFrame | null;
  /** The slide being adjusted (its whole picture shown with the frame's window over it), or null. */
  adjusting: string | null;
  /** Starts adjusting a slide, or stops (null). */
  adjust: (file: string | null) => void;
  /** Changes one slide's frame. "now" saves at once (a reset), "no" not yet (a slider or a drag in progress). */
  set: (file: string, frame: SlideFrame | null, save?: "now" | "no") => void;
  /** Saves one slide's frame now (a slider let go, a drag ended). */
  save: (file: string) => void;
  /** Saves still waiting or on their way. */
  pending: boolean;
  /** Saves whatever is waiting now and resolves once every save has finished (before Accept). */
  flush: () => Promise<void>;
}

/**
 * The zoom and place of each slide of a picture cut while it is reviewed. Changes show at once and save to
 * POST /api/reels/slide-frame one at a time, in order; a refusal is toasted and the slide goes back to what the server has.
 * Same rules as useSlideText: the server's frames replace the drafts only when they change and nothing is unsaved.
 */
export function useSlideFrame(cut: ReelCutView): SlideFrameDraft {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, SlideFrame | null>>(() => ({ ...cut.slideFrame }));
  const live = useRef(drafts);
  live.current = drafts;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [inFlight, setInFlight] = useState(0);
  const failures = useRef(0);
  const server = useRef(cut.slideFrame);
  server.current = cut.slideFrame;
  const [adjusting, adjust] = useState<string | null>(null);

  // The server's frames replace the drafts only when they change, and not while a save is waiting (the drafts are newer).
  // A save finishing is not a reason to copy it: the list has not refetched yet, so that would put the old zoom back.
  const serverKey = JSON.stringify(cut.slideFrame);
  const busy = useRef(false);
  busy.current = inFlight > 0;
  // Slides changed but not saved yet (the slider or a drag in progress): a refetch landing then must not undo it.
  const dirty = useRef(new Set<string>());
  useEffect(() => {
    if (!busy.current && dirty.current.size === 0) setDrafts({ ...server.current });
  }, [serverKey]);

  const save = useCallback((file: string) => {
    dirty.current.delete(file);
    const frame = live.current[file] ?? null;
    const body = JSON.stringify({ ref: cut.ref, file, frame: hasFrame(frame) ? frame : null });
    setInFlight((n) => n + 1);
    queue.current = queue.current.then(async () => {
      try {
        await send("/api/reels/slide-frame", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      } catch (e) {
        failures.current += 1;
        toast.error((e as Error).message);
        setDrafts((d) => ({ ...d, [file]: server.current[file] ?? null }));
      } finally {
        setInFlight((n) => n - 1);
        void qc.invalidateQueries({ queryKey: ["reels"] });
      }
    });
  }, [cut.ref, qc]);

  const set = useCallback((file: string, frame: SlideFrame | null, when: "now" | "no" = "now") => {
    live.current = { ...live.current, [file]: hasFrame(frame) ? frame : null };
    setDrafts(live.current);
    if (when === "now") save(file);
    else dirty.current.add(file);
  }, [save]);

  return {
    of: (file) => drafts[file] ?? null,
    adjusting,
    adjust,
    set,
    save,
    pending: inFlight > 0 || dirty.current.size > 0,
    flush: async () => {
      const before = failures.current;
      [...dirty.current].forEach(save);
      await queue.current;
      if (failures.current > before) throw new Error("The zoom on a slide did not save. Check it and try again.");
    },
  };
}
