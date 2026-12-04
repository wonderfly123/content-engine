import { describe, expect, it } from "vitest";
import { shouldShowWelcome, welcomeKey } from "../welcome";

describe("shouldShowWelcome", () => {
  it("shows for a signed-in person who has not seen it", () => {
    expect(shouldShowWelcome("/dashboard", null, "u1")).toBe(true);
    expect(shouldShowWelcome("/", null, "u1")).toBe(true);
  });
  it("stays hidden once seen", () => {
    expect(shouldShowWelcome("/dashboard", "1", "u1")).toBe(false);
  });
  it("stays hidden when signed out or the path is unknown", () => {
    expect(shouldShowWelcome("/dashboard", null, null)).toBe(false);
    expect(shouldShowWelcome("/dashboard", null, undefined)).toBe(false);
    expect(shouldShowWelcome(null, null, "u1")).toBe(false);
  });
  it("stays hidden in onboarding and on the setup page", () => {
    expect(shouldShowWelcome("/onboarding", null, "u1")).toBe(false);
    expect(shouldShowWelcome("/onboarding/abc/step", null, "u1")).toBe(false);
    expect(shouldShowWelcome("/claude-code", null, "u1")).toBe(false);
  });
  it("does not confuse similar prefixes", () => {
    expect(shouldShowWelcome("/claude-codex", null, "u1")).toBe(true);
  });
  it("keys the flag by user", () => {
    expect(welcomeKey("a")).not.toBe(welcomeKey("b"));
  });
});
