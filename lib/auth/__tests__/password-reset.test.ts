import { describe, expect, it } from "vitest";
import { decideAccess } from "../access";
import { MAX_PASSWORD, newPasswordSchema, RESET_FAILED, RESET_PATH, resetFailure, resetSchema, UPDATE_PASSWORD_PATH, updateFailure } from "../password-reset";

describe("resetSchema", () => {
  it("trims the email and refuses a missing or malformed one", () => {
    expect(resetSchema.parse({ email: " a@example.test " })).toEqual({ email: "a@example.test" });
    for (const input of [{}, { email: "nope" }, { email: "" }]) expect(resetSchema.safeParse(input).success).toBe(false);
  });
});

describe("newPasswordSchema", () => {
  const check = (password: string, confirm = password) => newPasswordSchema.safeParse({ password, confirm });
  it("takes 10 to 72 characters, exactly as typed", () => {
    expect(check("x".repeat(10)).success).toBe(true);
    expect(check("x".repeat(MAX_PASSWORD)).success).toBe(true);
    expect(check("x".repeat(9)).error?.issues[0].message).toBe("Use at least 10 characters.");
    expect(check("x".repeat(MAX_PASSWORD + 1)).success).toBe(false);
  });
  it("needs both boxes to match", () => {
    expect(check("abcdefghij", "abcdefghik").error?.issues[0].message).toBe("Those passwords don't match.");
  });
});

describe("resetFailure", () => {
  it("never tells apart one email from another: any answer from the server reads as sent", () => {
    for (const status of [400, 404, 422, 429, 500, 503]) expect(resetFailure({ status })).toBeNull();
    expect(resetFailure(null)).toBeNull();
  });
  it("says to try again when the request got no answer", () => {
    for (const status of [undefined, 0]) expect(resetFailure({ status })).toBe(RESET_FAILED);
  });
});

describe("updateFailure", () => {
  it("names the refusals a person can act on", () => {
    expect(updateFailure({ status: 422, code: "same_password" })).toContain("haven't used");
    expect(updateFailure({ status: 422, code: "weak_password" })).toContain("stronger");
    expect(updateFailure({ status: 403 })).toContain("expired");
    expect(updateFailure({ status: 500 })).toBe("Couldn't save your password. Please try again.");
  });
});

describe("the reset pages", () => {
  it("are reachable signed out", () => {
    for (const path of [RESET_PATH, UPDATE_PASSWORD_PATH]) expect(decideAccess(path, null)).toEqual({ kind: "allow" });
  });
});
