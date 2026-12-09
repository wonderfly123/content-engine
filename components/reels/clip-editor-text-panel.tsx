"use client";

import { Slider } from "@/components/ui/slider";
import type { CaptionLine, CaptionWindow } from "@/lib/reels/captions";
import { HOOK_STYLE_LOCKED_NOTE } from "@/lib/reels/review-steps";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { TEXT_SIZE_MAX, TEXT_SIZE_MIN, TEXT_SIZE_STEP, type HookStyle } from "@/lib/reels/text-style";
import { CaptionsStep, type CaptionsDraft } from "./captions-step";
import { HookPicker } from "./shared";

/** A size control that always works, next to the handles on the video: the same range the render takes. */
export function SizeSlider({ label, value, onChange, onCommit, disabled }: { label: string; value: number; onChange: (size: number) => void; onCommit?: () => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">{value.toFixed(1)}</span>
      </div>
      <Slider min={TEXT_SIZE_MIN} max={TEXT_SIZE_MAX} step={TEXT_SIZE_STEP} value={[value]} disabled={disabled} aria-label={label}
        onValueChange={([v]) => { if (typeof v === "number") onChange(v); }} onValueCommit={() => onCommit?.()} />
    </div>
  );
}

export interface ClipEditorTextPanelProps {
  cut: ReelCutView;
  /** The opening text as typed (not trimmed, so a space or a new line can be typed). */
  hook: string;
  /** Changes the opening text; without it the opening text cannot change for this cut (no section). */
  onHookText?: (text: string) => void;
  hookStyle: HookStyle;
  /** Size, width and colour; without it (a cut finished on the editing computer) only a note says why. */
  onHookStyle?: (style: Partial<HookStyle>) => void;
  /** Puts the playhead where the opening text shows, so a change to it can be seen. */
  onShowHook: () => void;
  captions?: { lines: CaptionLine[]; draft: CaptionsDraft };
  /** Where each caption line shows in the clips as they are now. */
  windows: readonly CaptionWindow[];
  /** Puts the playhead where a caption shows. */
  onShowCaptions: () => void;
  onSeek: (t: number) => void;
  disabled?: boolean;
}

/**
 * The side panel of Edit clips: the opening text and the captions, the only place they are edited for a cut with its
 * clip list. Their changes are kept by the review dialog as they are made: Save in the editor is only for clip edits,
 * closing (or discarding clip changes) keeps them, and Accept puts them on the video.
 */
export function ClipEditorTextPanel({ cut, hook, onHookText, hookStyle, onHookStyle, onShowHook, captions, windows, onSeek, onShowCaptions, disabled }: ClipEditorTextPanelProps) {
  const draft = captions?.draft;
  return (
    <aside data-editor-panel="" aria-label="Opening text and captions"
      className="flex shrink-0 flex-col gap-5 border-t p-4 lg:col-start-2 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-l">
      <p className="text-xs text-muted-foreground">Text changes are kept when you close and go on the video when you accept. Save is only for clip edits.</p>
      {onHookText && (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Opening text</h3>
          <HookPicker options={cut.hookOptions ?? []} value={hook} onChange={(t) => { onHookText(t); if (t.trim()) onShowHook(); }} />
          {hook.trim() && (onHookStyle ? (
            <>
              <SizeSlider label="Size" value={hookStyle.size} disabled={disabled} onChange={(size) => { onHookStyle({ size }); onShowHook(); }} />
              <p className="text-xs text-muted-foreground">Click the text on the video to move it, resize it or change its colour. Drag the end of its bar under the clips to change how long it shows.</p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">{HOOK_STYLE_LOCKED_NOTE} Drag the end of its bar under the clips to change how long it shows.</p>
          ))}
        </section>
      )}
      {captions && draft && (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Captions</h3>
          <p className="text-xs text-muted-foreground">The words people say, shown on the video while they say them.</p>
          {draft.on && (
            <SizeSlider label="Size" value={draft.style.size} disabled={disabled}
              onChange={(size) => { draft.set({ style: { ...draft.style, size } }); onShowCaptions(); }} onCommit={draft.saveQuietly} />
          )}
          <CaptionsStep cut={cut} draft={draft} onSeek={onSeek} windows={windows} disabled={disabled} />
        </section>
      )}
    </aside>
  );
}
