import { describe, expect, it } from "vitest";
import { canIn, roleIn } from "../brand-store";

const brand = (id: string, role?: "viewer" | "editor" | "brand_admin" | "organization_admin") => ({ id, name: id, slug: id, role });
const state = (active: ReturnType<typeof brand> | null, brands: ReturnType<typeof brand>[]) => ({ active, brands });

describe("the caller's role for a brand, from the brand store", () => {
  it("uses the active brand when no brand is named", () => {
    const s = state(brand("a", "editor"), [brand("a", "editor"), brand("b", "viewer")]);
    expect(roleIn(s)).toBe("editor");
    expect(canIn(s, "edit")).toBe(true);
    expect(canIn(s, "approve")).toBe(false);
  });
  it("uses the named brand's own role (one person can hold different roles in different organizations)", () => {
    const s = state(brand("a", "editor"), [brand("a", "editor"), brand("b", "viewer")]);
    expect(roleIn(s, "b")).toBe("viewer");
    expect(canIn(s, "edit", "b")).toBe(false);
  });
  it("treats a brand with no known role as allowed, so nothing flickers away while the list loads", () => {
    expect(canIn(state(null, []), "approve")).toBe(true);
    expect(canIn(state(brand("a"), []), "edit")).toBe(true);
  });
});
