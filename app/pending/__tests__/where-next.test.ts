import { describe, expect, it } from "vitest";
import { whereAfterRefresh } from "../where-next";

describe("the waiting page after the session is re-issued", () => {
  it("moves an approved person into the app, and keeps everyone else where they are", () => {
    expect(whereAfterRefresh({ ce_role: "user", ce_status: "active" })).toBe("/dashboard");
    expect(whereAfterRefresh({ ce_role: "user", ce_status: "waiting" })).toBeNull();
    expect(whereAfterRefresh({ ce_status: "disabled" })).toBeNull();
    expect(whereAfterRefresh({})).toBeNull();
    expect(whereAfterRefresh(null)).toBeNull();
    expect(whereAfterRefresh(undefined)).toBeNull();
  });
});
