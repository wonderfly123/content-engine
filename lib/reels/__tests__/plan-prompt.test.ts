import { describe, expect, it } from "vitest";
import { claudePlanPrompt } from "../plan-prompt";

describe("claudePlanPrompt", () => {
  const text = claudePlanPrompt("Windandsea");

  it("names the brand and bakes in no date or cadence", () => {
    expect(text.startsWith("Help me plan my posts in Nekter for Windandsea.")).toBe(true);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(text).not.toContain("a day.");
  });

  it("has Claude ask about start, cadence, theme and days to skip", () => {
    expect(text).toContain("one at a time");
    expect(text).toContain("1. When should it start");
    expect(text).toContain("2. How often");
    expect(text).toContain("3. Is there a theme or an order?");
    expect(text).toContain("4. Any days or times to skip");
  });

  it("saves only on a yes and schedules nothing", () => {
    expect(text).toContain("Save it only when I say yes.");
    expect(text).toContain("Don't schedule or post anything.");
  });
});
