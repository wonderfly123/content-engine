"use client";

import * as React from "react";
import { CalendarIcon, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addDays, addMonths, addYm, currentYm, displayYm, displayYmd, formatYm, formatYmd, MONTH_NAMES, monthGrid, parseYm, parseYmd, todayYmd } from "@/lib/dates/calendar-date";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

interface Props {
  /** "YYYY-MM-DD", or null / "" for no date. A plain calendar date: no time zone is ever applied. */
  value: string | null;
  onChange: (value: string | null) => void;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  /** Earliest and latest pickable day ("YYYY-MM-DD"). */
  min?: string;
  max?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * The app's date field: a button showing the date ("Jun 8, 2026") that opens a month grid. Arrow keys move by a day or a
 * week, Page Up/Down by a month, Enter picks, Escape closes. "Clear" empties it.
 */
export function DatePicker({ value, onChange, id, ariaLabel, placeholder = "Pick a date", min, max, disabled, className }: Props) {
  const selected = parseYmd(value) ? (value as string) : null;
  const [open, setOpen] = React.useState(false);
  const [focused, setFocused] = React.useState(selected ?? todayYmd());
  const gridRef = React.useRef<HTMLDivElement>(null);
  const moved = React.useRef(false);
  const today = todayYmd();
  const view = parseYmd(focused) ?? parseYmd(today)!;
  const blocked = (ymd: string) => Boolean((min && ymd < min) || (max && ymd > max));

  function onOpenChange(next: boolean) {
    if (next) setFocused(selected ?? clamp(today, min, max));
    moved.current = false;
    setOpen(next);
  }

  // After a key moves the focused day (possibly into another month), put the browser focus on its button.
  React.useEffect(() => {
    if (open && moved.current) gridRef.current?.querySelector<HTMLButtonElement>(`[data-ymd="${focused}"]`)?.focus();
  }, [focused, open]);

  function pick(ymd: string) {
    if (blocked(ymd)) return;
    onChange(ymd);
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const step: Record<string, (s: string) => string> = {
      ArrowLeft: (s) => addDays(s, -1),
      ArrowRight: (s) => addDays(s, 1),
      ArrowUp: (s) => addDays(s, -7),
      ArrowDown: (s) => addDays(s, 7),
      PageUp: (s) => addMonths(s, -1),
      PageDown: (s) => addMonths(s, 1),
      Home: (s) => addDays(s, -(new Date(Date.UTC(view.y, view.m - 1, view.d)).getUTCDay())),
      End: (s) => addDays(s, 6 - new Date(Date.UTC(view.y, view.m - 1, view.d)).getUTCDay()),
    };
    const fn = step[e.key];
    if (!fn) return;
    e.preventDefault();
    moved.current = true;
    setFocused(fn(focused));
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" disabled={disabled} aria-label={ariaLabel} className={cn("w-full justify-start font-normal", !selected && "text-muted-foreground", className)}>
          <CalendarIcon aria-hidden />
          <span className="truncate">{selected ? displayYmd(selected) : placeholder}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3" onOpenAutoFocus={(e) => {
        // Focus the selected (or today's) day instead of the first control.
        e.preventDefault();
        moved.current = true;
        requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>(`[data-ymd="${focused}"]`)?.focus());
      }}>
        <div className="mb-2 flex items-center justify-between">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => setFocused(addMonths(focused, -1))}>
            <ChevronLeft />
          </Button>
          <div className="text-sm font-medium" aria-live="polite">
            {MONTH_NAMES[view.m - 1]} {view.y}
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => setFocused(addMonths(focused, 1))}>
            <ChevronRight />
          </Button>
        </div>
        <div ref={gridRef} role="grid" aria-label={`${MONTH_NAMES[view.m - 1]} ${view.y}`} onKeyDown={onKeyDown}>
          <div role="row" className="grid grid-cols-7 text-center text-xs text-muted-foreground">
            {WEEKDAYS.map((w) => (
              <div key={w} role="columnheader" className="size-8 leading-8">
                {w}
              </div>
            ))}
          </div>
          {monthGrid(view.y, view.m).map((week) => (
            <div key={week[0].ymd} role="row" className="grid grid-cols-7">
              {week.map((d) => {
                const isSelected = d.ymd === selected;
                const isToday = d.ymd === today;
                return (
                  <div key={d.ymd} role="gridcell" aria-selected={isSelected}>
                    <button
                      type="button"
                      data-ymd={d.ymd}
                      tabIndex={d.ymd === focused ? 0 : -1}
                      disabled={blocked(d.ymd)}
                      aria-label={displayYmd(d.ymd)}
                      aria-current={isToday ? "date" : undefined}
                      onClick={() => pick(d.ymd)}
                      className={cn(
                        "size-8 rounded-md text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30",
                        !d.inMonth && "text-muted-foreground/60",
                        isToday && !isSelected && "ring-1 ring-foreground/40",
                        isSelected && "bg-primary text-primary-foreground hover:bg-primary/90",
                      )}
                    >
                      {d.day}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="mt-2 flex justify-between border-t pt-2">
          <Button type="button" variant="ghost" size="sm" disabled={!selected} onClick={() => { onChange(null); setOpen(false); }}>
            Clear
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={blocked(today)} onClick={() => pick(formatYmd(parseYmd(today)!))}>
            Today
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const clamp = (ymd: string, min?: string, max?: string) => (min && ymd < min ? min : max && ymd > max ? max : ymd);

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface MonthProps {
  /** "YYYY-MM", or null / "" for no month. */
  value: string | null;
  onChange: (value: string | null) => void;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * The app's month field: a button showing "Jun 2025" that opens a year with a 3 by 4 grid of months. Arrow keys move by
 * a month or a row, Enter picks, Escape closes. "Clear" empties it.
 */
export function MonthPicker({ value, onChange, id, ariaLabel, placeholder = "Pick a month", disabled, className }: MonthProps) {
  const selected = parseYm(value) ? (value as string) : null;
  const [open, setOpen] = React.useState(false);
  const [focused, setFocused] = React.useState(selected ?? currentYm());
  const gridRef = React.useRef<HTMLDivElement>(null);
  const moved = React.useRef(false);
  const now = currentYm();
  const view = parseYm(focused) ?? parseYm(now)!;

  React.useEffect(() => {
    if (open && moved.current) gridRef.current?.querySelector<HTMLButtonElement>(`[data-ym="${focused}"]`)?.focus();
  }, [focused, open]);

  function pick(ym: string) {
    onChange(ym);
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 };
    let next: string | null = null;
    if (e.key in step) next = addYm(focused, step[e.key]);
    else if (e.key === "Home") next = formatYm({ y: view.y, m: 1 });
    else if (e.key === "End") next = formatYm({ y: view.y, m: 12 });
    if (!next) return;
    e.preventDefault();
    moved.current = true;
    setFocused(next);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setFocused(selected ?? now);
        moved.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" disabled={disabled} aria-label={ariaLabel} className={cn("w-full justify-start font-normal", !selected && "text-muted-foreground", className)}>
          <CalendarIcon aria-hidden />
          <span className="truncate">{selected ? displayYm(selected) : placeholder}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-3"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          moved.current = true;
          requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>(`[data-ym="${focused}"]`)?.focus());
        }}
      >
        <div className="mb-2 flex items-center justify-between">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous year" onClick={() => setFocused(addYm(focused, -12))}>
            <ChevronLeft />
          </Button>
          <div className="text-sm font-medium" aria-live="polite">
            {view.y}
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Next year" onClick={() => setFocused(addYm(focused, 12))}>
            <ChevronRight />
          </Button>
        </div>
        <div ref={gridRef} role="group" aria-label={`Months of ${view.y}`} className="grid grid-cols-3 gap-1" onKeyDown={onKeyDown}>
          {SHORT_MONTHS.map((name, i) => {
            const ym = formatYm({ y: view.y, m: i + 1 });
            const isSelected = ym === selected;
            const isNow = ym === now;
            return (
              <button
                key={ym}
                type="button"
                data-ym={ym}
                tabIndex={ym === focused ? 0 : -1}
                aria-pressed={isSelected}
                aria-label={`${MONTH_NAMES[i]} ${view.y}`}
                aria-current={isNow ? "date" : undefined}
                onClick={() => pick(ym)}
                className={cn(
                  "h-9 w-16 rounded-md text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  isNow && !isSelected && "ring-1 ring-foreground/40",
                  isSelected && "bg-primary text-primary-foreground hover:bg-primary/90",
                )}
              >
                {name}
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex justify-start border-t pt-2">
          <Button type="button" variant="ghost" size="sm" disabled={!selected} onClick={() => { onChange(null); setOpen(false); }}>
            Clear
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
