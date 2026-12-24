"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accentForeground, parseHexInput, usableAccent } from "@/lib/brands/app-colors";
import { cn } from "@/lib/utils";

interface AppColorsPickerProps {
  /** Colours found on the website, offered as swatches. */
  found: string[];
  /** The accent picked now, or null when none is. */
  value: string | null;
  /** Called with a colour that shows on white. */
  onChange: (accent: string) => void;
  disabled?: boolean;
}

/** Swatches, a hex field for a colour of their own, and a sample button in the picked colour. */
export function AppColorsPicker({ found, value, onChange, disabled }: AppColorsPickerProps) {
  // What is being typed; null shows the picked colour.
  const [typed, setTyped] = useState<string | null>(null);
  const parsed = typed === null ? null : parseHexInput(typed);
  const invalid = typed !== null && typed.trim() !== "" && !parsed;
  const darkened = parsed !== null && usableAccent(parsed) !== parsed;
  const swatches = [...new Set([...found.map(usableAccent), ...(value ? [value] : [])])];

  return (
    <div className="flex flex-col gap-3">
      {swatches.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {swatches.map((color) => (
            <button
              key={color}
              type="button"
              disabled={disabled}
              aria-label={`Use ${color}`}
              aria-pressed={value === color}
              onClick={() => {
                setTyped(null);
                onChange(color);
              }}
              className={cn(
                "size-9 rounded-full border border-black/10 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
                value === color && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
              style={{ backgroundColor: color }}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          className="w-32 font-mono"
          aria-label="Custom color (hex)"
          aria-invalid={invalid}
          placeholder="#2f6f4e"
          maxLength={7}
          spellCheck={false}
          disabled={disabled}
          value={typed ?? value ?? ""}
          onChange={(e) => {
            setTyped(e.target.value);
            // Three digits may be the start of six, so they apply when the field is left.
            const hex = parseHexInput(e.target.value);
            if (hex && e.target.value.replace("#", "").trim().length === 6) onChange(usableAccent(hex));
          }}
          onBlur={() => {
            if (parsed) onChange(usableAccent(parsed));
          }}
        />
        {value && (
          <Button asChild size="sm">
            <span aria-hidden="true" style={{ backgroundColor: value, color: accentForeground(value) }}>
              Sample button
            </span>
          </Button>
        )}
      </div>
      {invalid && <p className="text-sm text-destructive">Type a color like #2f6f4e.</p>}
      {darkened && <p className="text-sm text-muted-foreground">We darkened it a little so it shows on white.</p>}
    </div>
  );
}
