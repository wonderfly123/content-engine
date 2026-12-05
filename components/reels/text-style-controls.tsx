"use client";

import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { TEXT_SIZE_MAX, TEXT_SIZE_MIN, TEXT_SIZE_STEP, clampTextSize, textPalette } from "@/lib/reels/text-style";

interface TextStyleControlsProps {
  /** Percent of the frame width. */
  size: number;
  /** A palette colour name. */
  color: string;
  onChange: (style: { size: number; color: string }) => void;
  /** Called when a change is finished (the slider let go, a step or a swatch pressed), to save it. */
  onCommit?: () => void;
  /** The brand, for its palette. */
  brand?: string;
  disabled?: boolean;
  /** What the words are, for screen readers: "opening text" or "captions". */
  what: string;
}

/** Text size (a slider with smaller and bigger steps) and colour swatches from the brand's palette. Nothing here is a free colour. */
export function TextStyleControls({ size, color, onChange, onCommit, brand, disabled, what }: TextStyleControlsProps) {
  const palette = textPalette(brand);
  const setSize = (n: number) => onChange({ size: clampTextSize(n, size), color });
  // After React has the new value, so a save sees it.
  const commit = () => { if (onCommit) setTimeout(onCommit); };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-48 flex-1 items-center gap-2">
        <span className="text-xs text-muted-foreground">Size</span>
        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" disabled={disabled || size <= TEXT_SIZE_MIN} onClick={() => { setSize(size - TEXT_SIZE_STEP); commit(); }} aria-label={`Make the ${what} smaller`}>
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Slider min={TEXT_SIZE_MIN} max={TEXT_SIZE_MAX} step={TEXT_SIZE_STEP} value={[size]} onValueChange={([n]) => setSize(n)} onValueCommit={commit} disabled={disabled} aria-label={`Size of the ${what}`} className="flex-1" />
        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" disabled={disabled || size >= TEXT_SIZE_MAX} onClick={() => { setSize(size + TEXT_SIZE_STEP); commit(); }} aria-label={`Make the ${what} bigger`}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex items-center gap-1.5" role="radiogroup" aria-label={`Colour of the ${what}`}>
        <span className="mr-1 text-xs text-muted-foreground">Colour</span>
        {palette.colors.map((c) => (
          <button
            key={c.name}
            type="button"
            role="radio"
            aria-checked={color === c.name}
            aria-label={c.label}
            title={c.label}
            disabled={disabled}
            onClick={() => { onChange({ size, color: c.name }); commit(); }}
            className={`h-6 w-6 rounded-full border ${color === c.name ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""}`}
            style={{ backgroundColor: c.hex }}
          />
        ))}
      </div>
    </div>
  );
}
