"use client";

import { useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Existing choices. */
  options: readonly string[];
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  /** Typing a name that is not in `options` offers `Create "<name>"`. */
  allowCreate?: boolean;
  /** Label of the row that clears the value; omit to hide it. */
  clearLabel?: string;
  className?: string;
}

/** A searchable picker (popover + command list) that can also take a new typed value. */
export function Combobox({ value, onChange, options, id, ariaLabel, placeholder = "Select", searchPlaceholder = "Search", allowCreate, clearLabel, className }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const exists = options.some((o) => o.toLowerCase() === typed.toLowerCase());

  function pick(v: string) {
    onChange(v);
    setOpen(false);
    setQuery("");
  }

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
      <PopoverTrigger
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={cn("flex h-9 w-full items-center justify-between gap-3 rounded-md border border-input bg-transparent py-2 pl-3 pr-2.5 text-left text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50", className)}
      >
        <span className={cn("truncate", !value && "text-muted-foreground")}>{value || placeholder}</span>
        <ChevronsUpDown className="size-4 shrink-0 opacity-60" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0">
        <Command>
          <CommandInput value={query} onValueChange={setQuery} placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{allowCreate && typed ? "Press Enter to create." : "Nothing found."}</CommandEmpty>
            <CommandGroup>
              {clearLabel && value && (
                <CommandItem value="__clear__" onSelect={() => pick("")}>
                  <X className="size-4" aria-hidden /> {clearLabel}
                </CommandItem>
              )}
              {allowCreate && typed && !exists && (
                <CommandItem value={`__create__${typed}`} onSelect={() => pick(typed)}>
                  Create “{typed}”
                </CommandItem>
              )}
              {options.map((o) => (
                <CommandItem key={o} value={o} onSelect={() => pick(o)}>
                  <Check className={cn("size-4", o === value ? "opacity-100" : "opacity-0")} aria-hidden /> {o}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
