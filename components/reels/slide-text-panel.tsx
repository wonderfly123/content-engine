"use client";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { clampHookPos } from "@/lib/reels/hook-placement";
import { SLIDE_TEXT_MAX_CHARS, slideWordsProblem } from "@/lib/reels/slide-text";
import { textPalette, type TextPalette } from "@/lib/reels/text-style";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { SizeSlider } from "./clip-editor-text-panel";
import { TextBox, useTextBoxSelection } from "./text-box";
import type { SlideTextDraft } from "./use-slide-text";
import { HoverTip } from "@/components/ui/hover-tip";

/** The words on the slide on show, as a box over the picture: drag to move, corners to resize, a side for the width, double-click to retype. */
export function SlideTextOverlay({ cut, file, draft, box, disabled }: { cut: ReelCutView; file: string; draft: SlideTextDraft; box: ReturnType<typeof useTextBoxSelection>; disabled?: boolean }) {
  const block = draft.of(file);
  if (!block || !block.text.trim()) return null;
  if (disabled) return <TextBox {...block} what="text on this slide" brand={cut.brand} selected={false} onSelect={() => {}} onMove={() => {}} />;
  return (
    <TextBox
      {...block} what="text on this slide" multiline maxLength={SLIDE_TEXT_MAX_CHARS} brand={cut.brand} {...box.of("hook")}
      onMove={(x, y) => draft.set(file, { ...block, ...clampHookPos(x, y) }, "no")}
      onStyle={(style) => draft.set(file, { ...block, ...style }, "no")}
      onEditText={(text) => draft.set(file, { ...block, text }, "no")}
      onDone={() => draft.save(file)}
    />
  );
}

/** The side panel for the slide on show: its words ("No text" takes them off), their size and colour. */
export function SlideTextPanel({ cut, file, index, draft, disabled }: { cut: ReelCutView; file: string; index: number; draft: SlideTextDraft; disabled?: boolean }) {
  const palette: TextPalette = textPalette(cut.brand, cut.textColor);
  const block = draft.of(file);
  const words = block?.text ?? "";
  const problem = slideWordsProblem(words);
  const hasText = words.trim() !== "";
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Text on this slide{cut.slides.length > 1 ? <span className="ml-2 font-normal text-muted-foreground">Slide {index + 1}</span> : null}</h3>
      <Textarea
        value={words}
        rows={2}
        maxLength={SLIDE_TEXT_MAX_CHARS + 20}
        disabled={disabled}
        placeholder="No text on this slide"
        aria-label={`Text on slide ${index + 1}`}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => draft.set(file, { ...(block ?? draft.fresh("")), text: e.target.value }, "later")}
        onBlur={() => { if (block) draft.save(file); }}
      />
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      <Button type="button" variant="outline" size="sm" className="min-h-9 w-fit" disabled={disabled || !block} onClick={() => draft.set(file, null, "now")}>
        No text
      </Button>
      {block && hasText && (
        <>
          <SizeSlider label="Size" value={block.size} disabled={disabled} onChange={(size) => draft.set(file, { ...block, size }, "no")} onCommit={() => draft.save(file)} />
          <div role="radiogroup" aria-label="Colour of the text" className="flex flex-wrap gap-1.5">
            {palette.colors.map((c) => (
              <HoverTip content={c.label}><button
                key={c.name}
                type="button"
                role="radio"
                aria-checked={block.color === c.name}
                aria-label={c.label}
                disabled={disabled}
                onClick={() => draft.set(file, { ...block, color: c.name }, "now")}
                className={`h-7 w-7 rounded-full border border-black/20 disabled:opacity-50 ${block.color === c.name ? "ring-2 ring-primary ring-offset-2" : ""}`}
                style={{ backgroundColor: c.hex }}
              /></HoverTip>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Drag the text on the picture to move it. Drag a corner, or press the − and + buttons, to resize it. Double-click it to change the words.</p>
        </>
      )}
    </section>
  );
}
