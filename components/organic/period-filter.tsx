"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { customRangeLabel, type DateRangePreset } from "@/lib/analytics/filters";
import { todayYmd } from "@/lib/dates/calendar-date";
import { parseSavedPeriod, type Period } from "@/lib/organic/light-metrics";

const listeners = new Set<() => void>();
/** Used when the browser will not store it: the choice still applies for this visit. */
const unsaved = new Map<string, string>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
};
function read(key: string): string | null {
  try {
    return unsaved.get(key) ?? localStorage.getItem(key);
  } catch {
    return unsaved.get(key) ?? null;
  }
}

/** The period remembered for this brand. Null during server render and hydration; the stored value applies after mount. */
export function useSavedPeriod(brandId: string): [Period | null, (p: Period) => void] {
  const key = `organic-range:${brandId}`;
  const raw = useSyncExternalStore(subscribe, () => read(key), () => undefined);
  const set = useCallback(
    (p: Period) => {
      const value = JSON.stringify(p);
      try {
        localStorage.setItem(key, value);
        unsaved.delete(key);
      } catch {
        unsaved.set(key, value);
      }
      listeners.forEach((l) => l());
    },
    [key],
  );
  return [raw === undefined ? null : parseSavedPeriod(raw), set];
}

const PRESETS: Array<{ range: DateRangePreset; label: string }> = [
  { range: "7d", label: "7 days" },
  { range: "30d", label: "30 days" },
  { range: "90d", label: "90 days" },
  { range: "all", label: "All time" },
];

export function PeriodFilter({ period, onChange }: { period: Period | null; onChange: (p: Period) => void }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const custom = period?.range === "custom";
  const today = todayYmd();

  function onOpenChange(next: boolean) {
    if (next) {
      setFrom(custom ? period.from : null);
      setTo(custom ? period.to : null);
    }
    setOpen(next);
  }

  function pickFrom(value: string | null) {
    const keptTo = value && to && to < value ? null : to;
    setFrom(value);
    setTo(keptTo);
    if (value && keptTo) onChange({ range: "custom", from: value, to: keptTo });
  }

  function pickTo(value: string | null) {
    setTo(value);
    if (from && value) {
      onChange({ range: "custom", from, to: value });
      setOpen(false);
    }
  }

  return (
    <div className="inline-flex max-w-full shrink-0 flex-wrap rounded-md border p-0.5" role="group" aria-label="Period">
      {PRESETS.map((p) => (
        <Button
          key={p.range}
          aria-pressed={period?.range === p.range}
          variant={period?.range === p.range ? "default" : "ghost"}
          size="sm"
          onClick={() => onChange({ range: p.range, from: null, to: null })}
          className="h-7 px-2"
        >
          {p.label}
        </Button>
      ))}
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button aria-pressed={custom} variant={custom ? "default" : "ghost"} size="sm" className="h-7 px-2">
            {custom ? customRangeLabel(period.from, period.to) : "Custom"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-56 space-y-3 p-3">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">From</div>
            <DatePicker ariaLabel="From" value={from} onChange={pickFrom} max={today} />
          </div>
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">To</div>
            <DatePicker ariaLabel="To" value={to} onChange={pickTo} min={from ?? undefined} max={today} />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
