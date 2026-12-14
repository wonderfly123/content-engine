"use client";

import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { stepDate, type CalendarView } from "@/lib/calendar/views";

export type { CalendarView } from "@/lib/calendar/views";
export { viewOf } from "@/lib/calendar/views";

export function CalendarToolbar({
  view,
  date,
  onViewChange,
  onDateChange,
}: {
  view: CalendarView;
  date: Date;
  onViewChange: (v: CalendarView) => void;
  onDateChange: (d: Date) => void;
}) {
  const label =
    view === "month" ? format(date, "MMMM yyyy") : view === "week" ? `Week of ${format(date, "MMM d, yyyy")}` : format(date, "EEEE, MMMM d, yyyy");

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => onDateChange(stepDate(view, date, -1))} aria-label="Previous">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button variant="outline" size="sm" onClick={() => onDateChange(new Date())}>
          Today
        </Button>
        <Button variant="outline" size="sm" onClick={() => onDateChange(stepDate(view, date, 1))} aria-label="Next">
          <ChevronRight className="h-4 w-4" />
        </Button>
        <span className="ml-2 text-sm font-medium">{label}</span>
      </div>
      <Tabs value={view} onValueChange={(v) => onViewChange(v as CalendarView)}>
        <TabsList>
          <TabsTrigger value="month">Month</TabsTrigger>
          <TabsTrigger value="week">Week</TabsTrigger>
          <TabsTrigger value="day">Day</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
  );
}
