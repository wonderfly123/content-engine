import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { userId: "u1", email: "a@example.com", role: "user", status: "active", flags: [] } as Record<string, unknown> | null,
  memberships: [{ workspaceId: "w1", role: "organization_admin" }] as unknown[],
  brands: [] as unknown[],
}));

vi.mock("@/lib/auth/workspace", () => ({
  requireUser: async () => {
    if (!state.user) throw new Error("Sign in required.");
    return state.user;
  },
  listMemberships: async () => state.memberships,
  // The brands the caller may see; the db mock below returns their rows.
  visibleBrandIds: async () => (state.brands.length ? ["b1"] : []),
}));
// A Support view is tested in app/api/__tests__/support-view.test.ts; here nobody is viewing.
vi.mock("@/lib/auth/support-view", () => ({ activeView: async () => null }));
vi.mock("@/lib/db", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: async () => state.brands,
  };
  return { db: { select: () => chain }, schema: { brands: {}, workspaceMembers: {}, workspaces: {} } };
});
vi.mock("drizzle-orm", () => ({ and: () => undefined, eq: () => undefined, inArray: () => undefined }));

import { onboardingRedirect } from "../gate";

beforeEach(() => {
  state.user = { userId: "u1", email: "a@example.com", role: "user", status: "active", flags: [] };
  state.memberships = [{ workspaceId: "w1", role: "organization_admin" }];
  state.brands = [];
});

describe("onboardingRedirect (the app layout's check)", () => {
  it("sends a signed-in user with no brands to onboarding", async () => {
    expect(await onboardingRedirect()).toBe("/onboarding");
  });

  it("does not redirect a user who has a brand", async () => {
    state.brands = [{ status: "active", settingsJson: {} }];
    expect(await onboardingRedirect()).toBeNull();
  });

  it("never sends staff (no workspace of their own) to onboarding", async () => {
    state.memberships = [{ workspaceId: "w1", role: "staff", brandIds: ["b1"] }];
    expect(await onboardingRedirect()).toBeNull();
  });

  it("never redirects a Support account that has no ce_flags key (the fallback until flags are set)", async () => {
    state.user = { ...state.user, role: "support" };
    expect(await onboardingRedirect()).toBeNull();
  });

  it("tests the skip_onboarding flag, not the role", async () => {
    state.user = { ...state.user, role: "user", flags: ["skip_onboarding"] };
    expect(await onboardingRedirect()).toBeNull();
    state.user = { ...state.user, role: "support", flags: [], flagsExplicit: true };
    expect(await onboardingRedirect()).toBe("/onboarding");
  });

  it("fails open: no session, or a database error, means no redirect", async () => {
    state.user = null;
    expect(await onboardingRedirect()).toBeNull();
    state.user = { userId: "u1", role: "user", status: "active" };
    state.memberships = [];
    expect(await onboardingRedirect()).toBeNull();
  });
});
