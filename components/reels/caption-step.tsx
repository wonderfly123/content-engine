"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Textarea } from "@/components/ui/textarea";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { keyOf, patch } from "./shared";

/** The most the API accepts for a post caption (app/api/reels/route.ts). */
export const CAPTION_MAX = 2200;

export interface CaptionDraft {
  text: string;
  setText: (text: string) => void;
  /** Past the limit: not saved, and Accept is blocked. */
  over: boolean;
  status: "idle" | "saving" | "saved";
  /** Saves the text if it changed and fits. Throws the server's message on failure. Safe to await before Accept / Send back. */
  save: () => Promise<void>;
  /** For the field's blur: save, and toast the error, keeping the text. */
  saveQuietly: () => void;
}

interface DraftState { key: string; text: string; saved: string; status: CaptionDraft["status"] }

/**
 * Local state for the caption being reviewed. It starts from `cut.caption` and only starts over when the
 * cut itself changes (by `keyOf`), never on the list's 15 s refetch, so typing is not overwritten.
 */
export function useCaptionDraft(cut: ReelCutView): CaptionDraft {
  const key = keyOf(cut);
  const initial = cut.caption ?? "";
  const [state, setState] = useState<DraftState>({ key, text: initial, saved: initial, status: "idle" });
  let current = state;
  if (state.key !== key) { current = { key, text: initial, saved: initial, status: "idle" }; setState(current); }
  const latest = useRef(current);
  latest.current = current;
  const inflight = useRef<Promise<void> | null>(null);
  const update = (forKey: string, next: Partial<DraftState>) => {
    // Ignore a late answer for a cut the dialog has since moved off.
    if (latest.current.key !== forKey) return;
    latest.current = { ...latest.current, ...next };
    setState(latest.current);
  };

  const save = async (): Promise<void> => {
    if (inflight.current) await inflight.current.catch(() => undefined);
    const { text, saved } = latest.current;
    if (text.length > CAPTION_MAX || text.trim() === saved.trim()) return;
    update(key, { status: "saving" });
    const run = patch(cut, { action: "save_caption", caption: text }).then(
      () => update(key, { saved: text, status: "saved" }),
      (e) => { update(key, { status: "idle" }); throw e; },
    );
    inflight.current = run;
    try { await run; } finally { if (inflight.current === run) inflight.current = null; }
  };

  return {
    text: current.text,
    setText: (text) => update(key, { text, status: "idle" }),
    over: current.text.length > CAPTION_MAX,
    status: current.status,
    save,
    saveQuietly: () => { save().catch((e) => toast.error((e as Error).message)); },
  };
}

/** The post caption, edited while reviewing the cut. Final review shows the same text. */
export function CaptionField({ draft, disabled, rows = 5 }: { draft: CaptionDraft; disabled?: boolean; rows?: number }) {
  const { text, over, status } = draft;
  const saving = status === "saving";
  return (
    <>
      <Textarea value={text} onChange={(e) => draft.setText(e.target.value)} onBlur={draft.saveQuietly} rows={rows} placeholder="Caption for the post" aria-label="Caption" aria-invalid={over} disabled={disabled} />
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>The text under the post. You can change it again in Final review.</span>
        <span className="flex shrink-0 items-center gap-2">
          {(saving || status === "saved") && <span>{saving ? "Saving…" : "Saved"}</span>}
          <span className={`tabular-nums ${over ? "text-destructive" : ""}`}>{text.length}/{CAPTION_MAX}</span>
        </span>
      </div>
    </>
  );
}
