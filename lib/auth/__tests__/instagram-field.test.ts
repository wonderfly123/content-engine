import { describe, expect, it } from "vitest";
import { cleanHandleInput } from "../instagram-field";

describe("the Instagram box", () => {
  it.each([
    ["@Brand", "Brand"],
    ["https://www.instagram.com/Test.Brand/?hl=en", "Test.Brand"],
    ["instagram.com/@brand", "brand"],
    ["my brand", "mybrand"],
    ["Test.Brand/?hl=en", "Test.Brand"],
    ["brand!#x", "brand"],
    ["", ""],
  ])("cleans %j to %j", (raw, handle) => {
    expect(cleanHandleInput(raw)).toBe(handle);
  });
  it("cuts to 30 characters only after cleaning", () => {
    expect(cleanHandleInput(`https://www.instagram.com/${"x".repeat(40)}/`)).toBe("x".repeat(30));
  });
});
