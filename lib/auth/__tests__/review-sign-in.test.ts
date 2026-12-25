import { describe, expect, it } from "vitest";
import { NO_MATCH, reviewSignInSchema, SIGN_IN_FAILED, signInFailure } from "../review-sign-in";

describe("reviewSignInSchema", () => {
  it("trims the email and leaves the password exactly as typed", () => {
    expect(reviewSignInSchema.parse({ email: " a@example.test ", password: " x " })).toEqual({ email: "a@example.test", password: " x " });
  });
  it("refuses a missing or malformed field", () => {
    for (const input of [{}, { email: "nope", password: "x" }, { email: "a@example.test", password: "" }, { email: "a@example.test", password: "x".repeat(201) }]) {
      expect(reviewSignInSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe("signInFailure", () => {
  it("says the same thing for every refusal of the details", () => {
    for (const status of [400, 401, 403, 422]) expect(signInFailure({ status })).toBe(NO_MATCH);
  });
  it("says to try again when Supabase could not answer", () => {
    for (const status of [undefined, 0, 429, 500, 503]) expect(signInFailure({ status })).toBe(SIGN_IN_FAILED);
  });
});
