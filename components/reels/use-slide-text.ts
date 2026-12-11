"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { cleanSlideWords, slideTextOf, type SlideTextBlock } from "@/lib/reels/slide-text";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { textPalette } from "@/lib/reels/text-style";
import { send } from "./shared";

/** How long typing waits before it saves. */
const TYPING_SAVE_MS = 700;

export type SlideTextSave = "now" | "later" | "no";

export interface SlideTextDraft {
  /** Each slide's text as shown (a block with empty words while the field is being cleared). */
  of: (file: string) => SlideTextBlock | null;
  /** Changes one slide's text. "now" saves at once (a drag let go, a colour picked), "later" after typing stops, "no" not yet. */
  set: (file: string, block: SlideTextBlock | null, save?: SlideTextSave) => void;
  /** Saves one slide's text now (a slider let go). */
  save: (file: string) => void;
  /** New text for a slide that has none: the words given, in the default place and the brand's colour. */
  fresh: (text: string) => SlideTextBlock;
  /** Saves still waiting or on their way. */
  pending: boolean;
  /** Saves whatever is waiting now and resolves once every save has finished (before Accept). */
  flush: () => Promise<void>;
}

/**
 * The text on each slide of a picture cut while it is reviewed. Changes show at once and save to
 * POST /api/reels/slide-text one at a time, in order; a refusal is toasted and the slide goes back to what the server has.
 */
export function useSlideText(cut: ReelCutView): SlideTextDraft {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, SlideTextBlock | null>>(() => ({ ...cut.slideText }));
  const live = useRef(drafts);
  live.current = drafts;
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [inFlight, setInFlight] = useState(0);
  const failures = useRef(0);
  const server = useRef(cut.slideText);
  server.current = cut.slideText;

  // The server's text replaces the drafts only when it changes, and not while a save is waiting (the drafts are newer).
  // A save finishing is not a reason to copy it: the list has not refetched yet, so that would put the old size back.
  const serverKey = JSON.stringify(cut.slideText);
  const busy = useRef(false);
  busy.current = inFlight > 0;
  // Slides changed but not saved yet (a slider or the box mid-drag): a refetch landing then must not undo the drag.
  const dirty = useRef(new Set<string>());
  useEffect(() => {
    if (timers.current.size === 0 && !busy.current && dirty.current.size === 0) setDrafts({ ...server.current });
  }, [serverKey]);

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => clearTimeout(id));
  }, []);

  const save = useCallback((file: string) => {
    const timer = timers.current.get(file);
    if (timer) clearTimeout(timer);
    timers.current.delete(file);
    dirty.current.delete(file);
    const block = live.current[file] ?? null;
    const words = block ? cleanSlideWords(block.text) : "";
    const body = JSON.stringify({ ref: cut.ref, file, block: block && words ? { ...block, text: words } : null });
    setInFlight((n) => n + 1);
    queue.current = queue.current.then(async () => {
      try {
        await send("/api/reels/slide-text", { method: "POST", headers: { "Content-Type": "application/json" }, body });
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

  const set = useCallback((file: string, block: SlideTextBlock | null, when: SlideTextSave = "now") => {
    live.current = { ...live.current, [file]: block };
    setDrafts(live.current);
    if (when === "now") save(file);
    else if (when === "no") dirty.current.add(file);
    else if (when === "later") {
      const timer = timers.current.get(file);
      if (timer) clearTimeout(timer);
      timers.current.set(file, setTimeout(() => save(file), TYPING_SAVE_MS));
    }
  }, [save]);

  const palette = textPalette(cut.brand, cut.textColor);
  return {
    of: (file) => drafts[file] ?? null,
    set,
    save,
    fresh: (text) => slideTextOf({ text }, palette),
    pending: inFlight > 0 || timers.current.size > 0,
    flush: async () => {
      const before = failures.current;
      [...timers.current.keys()].forEach(save);
      await queue.current;
      if (failures.current > before) throw new Error("The text on a slide did not save. Check it and try again.");
    },
  };
}
