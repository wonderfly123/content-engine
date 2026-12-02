"use client";

import { useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface Props {
  /** Group name -> terms, in the order to show them. */
  groups: Record<string, readonly string[]>;
  /** Term -> when to use it; shown as small helper text under the option. */
  meanings?: Record<string, string>;
  value: readonly string[];
  onChange: (value: string[]) => void;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}

/** A multi-select over a fixed, grouped list (the brand's tag list): chosen terms show as removable chips under the button. */
export function TagPicker({ groups, meanings, value, onChange, id, ariaLabel, placeholder = "Choose tags", className }: Props) {
  const [open, setOpen] = useState(false);
  const toggle = (term: string) => onChange(value.includes(term) ? value.filter((t) => t !== term) : [...value, term]);
  return (
    <div className={cn("space-y-2", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className="flex h-9 w-full items-center justify-between gap-3 rounded-md border border-input bg-transparent py-2 pl-3 pr-2.5 text-left text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span className={cn("truncate", value.length === 0 && "text-muted-foreground")}>{value.length === 0 ? placeholder : `${value.length} selected`}</span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" aria-hidden />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-72 p-0">
          <Command>
            <CommandInput placeholder="Search tags" />
            <CommandList>
              <CommandEmpty>Nothing found.</CommandEmpty>
              {Object.entries(groups).map(([group, terms]) => (
                <CommandGroup key={group} heading={group}>
                  {terms.map((term) => (
                    <CommandItem key={term} value={`${group} ${term}`} onSelect={() => toggle(term)}>
                      <Check className={cn("size-4 shrink-0 self-start", value.includes(term) ? "opacity-100" : "opacity-0")} aria-hidden />
                      <span className="flex min-w-0 flex-col">
                        <span>{term}</span>
                        {meanings?.[term] && <span className="text-xs font-normal text-muted-foreground">{meanings[term]}</span>}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen tags">
          {value.map((t) => (
            <li key={t} className="flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs">
              {t}
              <button type="button" aria-label={`Remove ${t}`} className="rounded-full hover:text-destructive" onClick={() => toggle(t)}>
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
