"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Radix Select refuses an empty item value, so a "not set" choice travels as this and maps back to "". */
const NONE = "__none__";

export interface SelectOption {
  value: string;
  label: string;
}

interface Props {
  /** The current value; "" means not set (only meaningful with `noneLabel`). */
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  /** Adds a first choice that clears the value, shown with this label. */
  noneLabel?: string;
  /** Shown on the trigger when nothing is chosen and there is no `noneLabel`. */
  placeholder?: string;
  /** Pair with a <Label htmlFor={id}>, or give `ariaLabel`. */
  id?: string;
  ariaLabel?: string;
  size?: "sm" | "default";
  className?: string;
  disabled?: boolean;
}

/** The app's dropdown: a labelled list of options on the shadcn Select, with an optional "not set" choice. */
export function OptionSelect({ value, onChange, options, noneLabel, placeholder, id, ariaLabel, size = "default", className, disabled }: Props) {
  return (
    <Select value={value === "" && noneLabel ? NONE : value} onValueChange={(v) => onChange(v === NONE ? "" : v)} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel} size={size} className={className}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {noneLabel && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
