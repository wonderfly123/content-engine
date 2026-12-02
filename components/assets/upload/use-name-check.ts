"use client";

import { useCallback, useState } from "react";
import { findNearDuplicate } from "@/lib/assets/event-names";
import type { BatchForm, EventFacts, NameCheck } from "@/lib/assets/batch-form";
import { withEventValues } from "@/lib/assets/batch-form";

interface Args {
  brandId: string;
  form: BatchForm;
  setForm: (f: BatchForm) => void;
  events: readonly EventFacts[];
}

/**
 * The new-event-name check, never silent: first a near-duplicate of an existing event ("Did you mean ...?"), then the AI
 * cleaner's suggestion ("Suggested: ..."). Nothing changes until the person chooses; it never blocks uploading for good
 * (the cleaner falls back to a local tidy, and a failed call counts as "no suggestion").
 */
export function useNameCheck({ brandId, form, setForm, events }: Args) {
  const [check, setCheck] = useState<NameCheck>({ state: "idle" });
  // Names the person kept as typed: not asked about again.
  const [keptDuplicate, setKeptDuplicate] = useState<string | null>(null);

  /** Runs the check for the typed name. Resolves true when nothing needs the person's choice (the name is fine to use). */
  const run = useCallback(async (): Promise<boolean> => {
    const name = form.eventName.trim();
    if (!name) return true;
    const dup = keptDuplicate === name ? null : findNearDuplicate(name, events.map((e) => e.name));
    if (dup) {
      setCheck({ state: "duplicate", name, match: dup.name });
      return false;
    }
    setCheck({ state: "checking", name });
    try {
      const res = await fetch("/api/assets/events/clean-name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, name }) });
      if (!res.ok) throw new Error("no suggestion");
      const s = (await res.json()) as { name: string; client: string | null; eventType: string | null; changed: boolean; reason: string };
      // Client and type are prefilled when blank (editable); they never overwrite what the person typed.
      setForm({ ...form, client: form.client || s.client || "", eventType: form.eventType || s.eventType || "" });
      if (s.changed && s.name && s.name !== name) {
        setCheck({ state: "suggestion", name, suggested: s.name, reason: s.reason, client: s.client, eventType: s.eventType });
        return false;
      }
    } catch {
      /* the cleaner is optional: carry on with the name as typed */
    }
    setCheck({ state: "done", name });
    return true;
  }, [brandId, events, form, keptDuplicate, setForm]);

  /** "Use that": switch to the existing event (its facts fill the form). */
  const useExisting = useCallback(
    (matchName: string) => {
      const e = events.find((x) => x.name === matchName) ?? null;
      setForm(withEventValues({ ...form, eventName: matchName }, e));
      setCheck({ state: "done", name: matchName });
    },
    [events, form, setForm],
  );
  /** "Keep mine" on a near-duplicate: ask the cleaner next. */
  const keepDuplicate = useCallback(() => {
    setKeptDuplicate(form.eventName.trim());
    setCheck({ state: "idle" });
  }, [form.eventName]);
  const useSuggestion = useCallback(
    (suggested: string) => {
      setForm({ ...form, eventName: suggested });
      setCheck({ state: "done", name: suggested });
    },
    [form, setForm],
  );
  const keepMine = useCallback(() => setCheck({ state: "done", name: form.eventName.trim() }), [form.eventName]);
  const reset = useCallback(() => setCheck({ state: "idle" }), []);

  return { check, run, useExisting, keepDuplicate, useSuggestion, keepMine, reset };
}
