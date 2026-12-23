"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CAPTION_MAX_CHARS, DEFAULT_CAPTION_STYLE, captionStyleOf, clampCaptionY, playOrder, sameCaptions, windowAt, type CaptionStyle, type CaptionWindow } from "@/lib/reels/captions";
import type { CaptionsView, ReelCutView } from "@/lib/reels/stores/types";
import { draftCaptions } from "@/lib/reels/words-preview";
import { TextBlock } from "./hook-overlay";
import { keyOf, patch } from "./shared";
import { TextBox } from "./text-box";

/** The reviewer's captions as edited here: on or off, one style, the words of each stored line (timing is never edited). */
export interface CaptionsState {
  on: boolean;
  style: CaptionStyle;
  texts: string[];
}

export interface CaptionsDraft extends CaptionsState {
  set: (next: Partial<CaptionsState>) => void;
  setText: (index: number, text: string) => void;
  status: "idle" | "saving" | "saved";
  /** The draft is what the current video already has burned in: the preview does not draw it again. */
  inVideo: boolean;
  /** Saves the draft if it changed. Throws the server's message. Safe to await before Accept or Send back. */
  save: () => Promise<void>;
  /** For a blur, a switch or a swatch: save, and toast the error. */
  saveQuietly: () => void;
}

const stateOf = (c: CaptionsView | null): CaptionsState => ({ on: c?.on ?? false, style: captionStyleOf(c?.style ?? DEFAULT_CAPTION_STYLE), texts: (c?.lines ?? []).map((l) => l.text) });
const same = (a: CaptionsState, b: CaptionsState) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Local state for the captions being reviewed. Starts from the view and only starts over when the cut itself changes
 * (by `keyOf`), so the list's refetch never overwrites typing. Saved with PATCH save_captions, like the post caption.
 */
export function useCaptionsDraft(cut: ReelCutView): CaptionsDraft {
  const key = keyOf(cut);
  const initial = stateOf(cut.captions);
  const [state, setState] = useState({ key, draft: initial, saved: initial, status: "idle" as CaptionsDraft["status"] });
  let current = state;
  if (state.key !== key) { current = { key, draft: initial, saved: initial, status: "idle" }; setState(current); }
  const latest = useRef(current);
  latest.current = current;
  const inflight = useRef<Promise<void> | null>(null);
  const update = (forKey: string, next: Partial<typeof state>) => {
    if (latest.current.key !== forKey) return;
    latest.current = { ...latest.current, ...next };
    setState(latest.current);
  };

  const save = async (): Promise<void> => {
    if (!cut.captions) return;
    if (inflight.current) await inflight.current.catch(() => undefined);
    const { draft, saved } = latest.current;
    if (same(draft, saved)) return;
    update(key, { status: "saving" });
    const run = patch(cut, { action: "save_captions", captions: draft }).then(
      () => update(key, { saved: draft, status: "saved" }),
      (e) => { update(key, { status: "idle" }); throw e; },
    );
    inflight.current = run;
    try { await run; } finally { if (inflight.current === run) inflight.current = null; }
  };

  const draft = current.draft;
  return {
    ...draft,
    set: (next) => update(key, { draft: { ...latest.current.draft, ...next }, status: "idle" }),
    setText: (i, text) => update(key, { draft: { ...latest.current.draft, texts: latest.current.draft.texts.map((t, j) => (j === i ? text : t)) }, status: "idle" }),
    status: current.status,
    inVideo: Boolean(cut.burnedCaptions) && sameCaptions(draftCaptions(cut.captions?.windows ?? [], draft), cut.burnedCaptions),
    save,
    saveQuietly: () => { save().catch((e) => toast.error((e as Error).message)); },
  };
}

interface CaptionsOverlayProps {
  draft: Pick<CaptionsState, "on" | "style" | "texts"> & Partial<Pick<CaptionsDraft, "set" | "setText" | "saveQuietly">>;
  windows: readonly CaptionWindow[];
  /** Seconds into the cut the player is at. */
  time: number;
  /**
   * When given (with a draft that can be set), the caption is a box on the video: it moves up and down (every line
   * shares the height), and its size, width, colour and the words of the line showing change there. Saved as it goes.
   */
  box?: { selected: boolean; onSelect: (on: boolean) => void; brand?: string; ghost?: boolean };
}

/** The caption line playing now, drawn over the player exactly as it will be burned in. */
export function CaptionsOverlay({ draft, windows, time, box }: CaptionsOverlayProps) {
  if (!draft.on) return null;
  const w = windowAt(windows, time);
  const text = w ? draft.texts[w.line]?.trim() : "";
  if (!w || !text) return null;
  const { set, setText, saveQuietly } = draft;
  if (!box || !set || !setText) return <TextBlock text={text} x={50} y={draft.style.y} size={draft.style.size} width={draft.style.width} color={draft.style.color} />;
  return (
    <TextBox
      text={text} x={50} y={draft.style.y} size={draft.style.size} width={draft.style.width} color={draft.style.color} axis="y" what="captions"
      multiline={false} maxLength={CAPTION_MAX_CHARS} brand={box.brand} ghost={box.ghost} selected={box.selected} onSelect={box.onSelect}
      onMove={(_x, y) => set({ style: { ...draft.style, y: clampCaptionY(y) } })}
      onStyle={(s) => set({ style: { ...draft.style, ...s } })}
      onEditText={(words) => setText(w.line, words.trim())}
      onDone={saveQuietly}
    />
  );
}

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

/**
 * The Captions step: the words people say on camera, one line per phrase, each tied to its moment in the clip. The
 * reviewer turns them on or off and fixes words here; one position, size, width and colour for all of them is set on the
 * video itself (CaptionsOverlay). The timing comes from the speech and is not edited. Lines are listed in play order;
 * clicking a line's time shows it on the player.
 */
export function CaptionsStep({ cut, draft, onSeek, windows, disabled }: {
  cut: ReelCutView;
  draft: CaptionsDraft;
  onSeek: (t: number) => void;
  /** Where each line shows now, when the clips are being edited (Edit clips); the cut's own windows otherwise. */
  windows?: readonly CaptionWindow[];
  disabled?: boolean;
}) {
  const view = cut.captions;
  if (!view) return null;
  const order = playOrder(view.lines.length, windows ?? view.windows);
  const saving = draft.status === "saving";
  return (
    <>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={draft.on} onCheckedChange={(on) => { draft.set({ on }); draft.saveQuietly(); }} disabled={disabled} aria-label="Show captions on the video" />
        {draft.on ? "Captions on" : "Captions off"}
      </label>
      {draft.on && <p className="text-xs text-muted-foreground">Click the text on the video to move it, resize it or change its colour. Click a time to see that line.</p>}
      <ol className={`flex flex-col gap-1 ${draft.on ? "" : "opacity-60"}`}>
        {order.map(({ line, at }) => (
          <li key={line} className="flex items-center gap-2">
            <button type="button" disabled={at === null} onClick={() => at !== null && onSeek(at)}
              className="w-14 shrink-0 rounded px-1 text-left text-xs tabular-nums text-muted-foreground hover:bg-muted disabled:hover:bg-transparent"
              aria-label={at === null ? "This line is not in the cut now" : `Show this line at ${clock(at)}`}>
              {at === null ? "not used" : clock(at)}
            </button>
            <Input value={draft.texts[line] ?? ""} onChange={(e) => draft.setText(line, e.target.value)} onFocus={() => at !== null && onSeek(at)} onBlur={draft.saveQuietly}
              maxLength={CAPTION_MAX_CHARS} disabled={disabled} aria-label={`Caption line ${line + 1}`} placeholder="Empty: this line is not shown" className="h-8 text-sm" />
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        {saving ? "Saving…" : draft.status === "saved" ? "Saved. " : ""}
        {draft.inVideo ? "These captions are already in the video." : "Accept adds them to the video."} A line only shows while its clip plays, so they follow any clip edit.
      </p>
    </>
  );
}
