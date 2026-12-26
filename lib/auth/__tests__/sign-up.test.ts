import { describe, expect, it } from "vitest";
import { decideAccess } from "../access";
import { WEAK_PASSWORD } from "../password-reset";
import { SIGN_UP_FAILED, SIGN_UP_PATH, signUpFailure, signUpSchema } from "../sign-up";

describe("signUpSchema", () => {
  const good = { email: " a@example.test ", password: "abcdefghij", confirm: "abcdefghij" };
  const message = (input: object) => signUpSchema.safeParse(input).error?.issues[0].message;
  it("trims the email and takes a password typed twice", () => {
    expect(signUpSchema.parse(good)).toEqual({ ...good, email: "a@example.test" });
  });
  it("holds the password to the same rules as a new one", () => {
    expect(message({ ...good, password: "short", confirm: "short" })).toBe("Use at least 10 characters.");
    expect(signUpSchema.safeParse({ ...good, password: "x".repeat(73), confirm: "x".repeat(73) }).success).toBe(false);
    expect(message({ ...good, confirm: "abcdefghik" })).toBe("Those passwords don't match.");
  });
  it("asks for the email first", () => {
    expect(message({ email: "nope", password: "", confirm: "" })).toBe("Enter your email address.");
  });
});

describe("signUpFailure", () => {
  it("never tells apart one email from another: any answer from the server reads as sent", () => {
    for (const status of [400, 422, 429, 500, 503]) expect(signUpFailure({ status, code: "user_already_exists" })).toBeNull();
    expect(signUpFailure(null)).toBeNull();
  });
  it("says when the password is too weak", () => {
    expect(signUpFailure({ status: 422, code: "weak_password" })).toBe(WEAK_PASSWORD);
  });
  it("says to try again when the request got no answer", () => {
    for (const status of [undefined, 0]) expect(signUpFailure({ status })).toBe(SIGN_UP_FAILED);
  });
});

describe("the sign-up page", () => {
  it("is reachable signed out", () => {
    expect(decideAccess(SIGN_UP_PATH, null)).toEqual({ kind: "allow" });
  });
});
