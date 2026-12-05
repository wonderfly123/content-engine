import { describe, expect, it } from "vitest";
import { atLeast, normalizeRole, ORGANIZATION_ROLES, ROLE_LABEL } from "../roles";

describe("roles", () => {
  it("ranks viewer < editor < brand_admin < organization_admin", () => {
    const order = ["viewer", "editor", "brand_admin", "organization_admin"] as const;
    expect([...ORGANIZATION_ROLES].sort()).toEqual([...order].sort());
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) expect(atLeast(order[i], order[j])).toBe(i >= j);
    }
  });

  it("maps old stored values to the new roles and passes new ones through", () => {
    expect(normalizeRole("owner")).toBe("organization_admin");
    expect(normalizeRole("staff")).toBe("editor");
    for (const r of ORGANIZATION_ROLES) expect(normalizeRole(r)).toBe(r);
  });

  it("treats an unknown value as the lowest role", () => {
    expect(normalizeRole("something else")).toBe("viewer");
  });

  it("labels every role in customer words", () => {
    expect(ROLE_LABEL).toEqual({ organization_admin: "Organization admin", brand_admin: "Brand admin", editor: "Editor", viewer: "Viewer" });
  });
});
