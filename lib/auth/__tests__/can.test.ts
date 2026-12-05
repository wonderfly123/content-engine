import { describe, expect, it } from "vitest";
import { APPROVAL_NOTE, can } from "../can";
import { ORGANIZATION_ROLES } from "../roles";

describe("can: what the web UI shows each role", () => {
  it("a Viewer may do neither", () => {
    expect(can("viewer", "edit")).toBe(false);
    expect(can("viewer", "approve")).toBe(false);
  });
  it("an Editor edits but does not approve, schedule or post", () => {
    expect(can("editor", "edit")).toBe(true);
    expect(can("editor", "approve")).toBe(false);
  });
  it("a Brand admin and an Organization admin do both", () => {
    for (const role of ["brand_admin", "organization_admin"] as const) {
      expect(can(role, "edit")).toBe(true);
      expect(can(role, "approve")).toBe(true);
    }
  });
  it("shows everything while the role is not known yet (the server refuses either way)", () => {
    expect(can(undefined, "approve")).toBe(true);
    expect(can(null, "edit")).toBe(true);
  });
  it("never lets a lower role do more than a higher one", () => {
    const order = [...ORGANIZATION_ROLES].reverse();
    for (const action of ["edit", "approve"] as const) {
      const flags = order.map((r) => can(r, action));
      expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)));
    }
  });
  it("has the line shown in place of an approval control", () => {
    expect(APPROVAL_NOTE).toBe("A brand admin approves and schedules.");
  });
});
