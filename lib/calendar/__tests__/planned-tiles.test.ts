import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonthView } from "@/components/calendar/month-view";
import { WeekView } from "@/components/calendar/week-view";
import type { PlannedCut } from "@/components/calendar/post-tile";

// The components use the automatic JSX runtime in Next.js; Vitest compiles them with the classic one.
(globalThis as { React?: typeof React }).React = React;

const planned = (ref: string, date: string, time: string): PlannedCut =>
  ({ ref, title: `Cut ${ref}`, kind: "video", caption: "", stage: "final_review", plan: { date, time, mode: "normal", collaborators: [] } }) as unknown as PlannedCut;
const noop = () => {};
const base = { posts: [], cutOf: () => null, onOpen: noop, onDay: noop };

/** The HTML of the day cell (a month cell is the div holding the "Show <weekday>, <date>" button). */
const cellOf = (html: string, label: string) => {
  const at = html.indexOf(`aria-label="Show ${label}"`);
  expect(at).toBeGreaterThan(-1);
  return html.slice(at, html.indexOf("</button>", at + 400));
};

describe("planned cuts on the Calendar", () => {
  const date = new Date(2027, 0, 15, 12);

  it("Month: a planned cut is a dashed tile on its own day only", () => {
    const html = renderToStaticMarkup(createElement(MonthView, { ...base, date, planned: [planned("a", "2027-01-30", "17:00")], onOpenPlanned: noop }));
    expect(html).toContain("border-dashed");
    expect(html).toContain('data-planned-ref="a"');
    expect(html).toContain("5pm");
    // Saturday Jan 30 comes after the Jan 29 cell and before the Jan 31 cell.
    const at = html.indexOf('data-planned-ref="a"');
    expect(html.indexOf("Show Friday, January 29")).toBeLessThan(at);
    expect(html.indexOf("Show Sunday, January 31")).toBeGreaterThan(at);
  });

  it("Month: no planned tiles unless they can be opened", () => {
    const html = renderToStaticMarkup(createElement(MonthView, { ...base, date, planned: [planned("a", "2027-01-30", "17:00")] }));
    expect(html).not.toContain("data-planned-ref");
  });

  it("Week: a planned cut is a dashed tile in its hour on its day", () => {
    const html = renderToStaticMarkup(createElement(WeekView, { ...base, date: new Date(2027, 0, 28, 12), planned: [planned("b", "2027-01-30", "09:00")], onOpenPlanned: noop }));
    expect(html).toContain('data-planned-ref="b"');
    expect(html).toContain("border-dashed");
    expect(cellOf(html, "Saturday, January 30")).toBeTruthy();
  });

  it("Week: a planned cut outside the week is not drawn", () => {
    const html = renderToStaticMarkup(createElement(WeekView, { ...base, date: new Date(2027, 0, 12, 12), planned: [planned("b", "2027-01-30", "09:00")], onOpenPlanned: noop }));
    expect(html).not.toContain("data-planned-ref");
  });
});
