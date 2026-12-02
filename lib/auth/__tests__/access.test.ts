import { describe, expect, it } from "vitest";
import { accessFromClaims, bearerFrom, decideAccess, hostRedirect, initialAccess, isConnectorPath, type Access } from "../access";

const user = (over: Partial<Access> = {}): Access => ({ userId: "u1", email: "a@b.co", role: "user", status: "active", ...over });

describe("accessFromClaims", () => {
  it("returns null without a subject", () => {
    expect(accessFromClaims(null)).toBeNull();
    expect(accessFromClaims({ email: "a@b.co" })).toBeNull();
  });
  it("treats a signed-in user with no metadata as a pending user", () => {
    expect(accessFromClaims({ sub: "u1", email: "a@b.co" })).toEqual({ userId: "u1", email: "a@b.co", role: "user", status: "pending" });
  });
  it("reads an explicit waiting status, and keeps it apart from no status at all", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "user", ce_status: "waiting" } })).toMatchObject({ role: "user", status: "waiting" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "user" } })).toMatchObject({ status: "pending" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_status: "pending" } })).toMatchObject({ status: "pending" });
  });
  it("reads role and status from app_metadata and ignores unknown values", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "admin", ce_status: "active" } })).toMatchObject({ role: "admin", status: "active" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "owner", ce_status: "vip" } })).toMatchObject({ role: "user", status: "pending" });
  });
  it("never trusts user_metadata, which users can edit themselves", () => {
    expect(accessFromClaims({ sub: "u1", user_metadata: { ce_role: "admin", ce_status: "active" } })).toMatchObject({ role: "user", status: "pending" });
  });
});

describe("decideAccess", () => {
  it("sends anonymous visitors to login and rejects anonymous API calls", () => {
    expect(decideAccess("/dashboard", null)).toEqual({ kind: "redirect", to: "/login" });
    expect(decideAccess("/api/brands", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(decideAccess("/login", null)).toEqual({ kind: "allow" });
    expect(decideAccess("/auth/callback", null)).toEqual({ kind: "allow" });
  });
  it("lets Salesmsg's webhook through without a session (it checks its token itself)", () => {
    expect(decideAccess("/api/salesmsg/sms", null)).toEqual({ kind: "allow" });
    // Only that prefix: the app's conversation routes still need a session.
    expect(decideAccess("/api/conversations", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(decideAccess("/api/salesmsg-other", null)).toMatchObject({ kind: "deny", status: 401 });
  });
  it("lets the optimizer's callback through without a session (it checks the worker's signature itself)", () => {
    expect(decideAccess("/api/media/optimized", null)).toEqual({ kind: "allow" });
    // Only that path: reading a file still needs a session.
    expect(decideAccess("/api/media/00000000-0000-4000-8000-000000000001", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(decideAccess("/api/media/optimized-other", null)).toMatchObject({ kind: "deny", status: 401 });
  });
  it("holds disabled users on the disabled page", () => {
    const status = "disabled" as const;
    expect(decideAccess("/calendar", user({ status }))).toEqual({ kind: "redirect", to: "/pending" });
    expect(decideAccess("/pending", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/api/reels", user({ status }))).toMatchObject({ kind: "deny", status: 403 });
    expect(decideAccess("/api/admin/users", user({ status, role: "admin" }))).toMatchObject({ kind: "deny", status: 403 });
  });
  it("sends someone who is signed in but not set up yet to be set up, and gives them no data meanwhile", () => {
    const status = "pending" as const;
    expect(decideAccess("/calendar", user({ status }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/pending", user({ status }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/auth/welcome", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/api/brands", user({ status }))).toMatchObject({ kind: "deny", status: 403 });
    expect(decideAccess("/api/admin/users", user({ status, role: "admin" }))).toMatchObject({ kind: "deny", status: 403 });
  });
  it("lets someone waiting for approval reach only the waiting page, sign-in and sign-out", () => {
    const status = "waiting" as const;
    expect(decideAccess("/pending", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/auth/signout", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/auth/welcome", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/auth/callback", user({ status }))).toEqual({ kind: "allow" });
    for (const p of ["/dashboard", "/calendar", "/onboarding", "/settings", "/admin", "/admin/people", "/oauth/consent", "/oauth/consent/decide", "/assets"]) {
      expect(decideAccess(p, user({ status }))).toEqual({ kind: "redirect", to: "/pending" });
    }
    // An admin role changes nothing while waiting.
    expect(decideAccess("/admin", user({ status, role: "admin" }))).toEqual({ kind: "redirect", to: "/pending" });
    for (const p of ["/api/brands", "/api/workspace/members", "/api/admin/users", "/api/admin/workspaces", "/api/reels"]) {
      expect(decideAccess(p, user({ status }))).toEqual({ kind: "deny", status: 403, message: "Your account is waiting for approval." });
    }
  });
  it("never loops: waiting stays on /pending, and nothing sends a waiting person to /auth/welcome", () => {
    const status = "waiting" as const;
    for (const p of ["/pending", "/dashboard", "/login", "/auth/welcome"]) {
      const d = decideAccess(p, user({ status }));
      expect(d).not.toEqual({ kind: "redirect", to: "/auth/welcome" });
      if (d.kind === "redirect") expect(decideAccess(d.to, user({ status }))).toEqual({ kind: "allow" });
    }
  });
  it("lets active users in but keeps admin areas for admins", () => {
    expect(decideAccess("/calendar", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/admin", user())).toEqual({ kind: "redirect", to: "/dashboard" });
    expect(decideAccess("/api/admin/connections", user())).toMatchObject({ kind: "deny", status: 403 });
    expect(decideAccess("/admin", user({ role: "admin" }))).toEqual({ kind: "allow" });
    expect(decideAccess("/api/admin/users", user({ role: "admin" }))).toEqual({ kind: "allow" });
  });
  it("does not treat look-alike paths as public or admin", () => {
    expect(decideAccess("/loginx", null)).toEqual({ kind: "redirect", to: "/login" });
    expect(decideAccess("/administrator", user())).toEqual({ kind: "allow" });
  });
  it("moves approved users off the login and pending pages", () => {
    expect(decideAccess("/login", user())).toEqual({ kind: "redirect", to: "/dashboard" });
    expect(decideAccess("/pending", user())).toEqual({ kind: "redirect", to: "/dashboard" });
  });
});

describe("Claude's connector", () => {
  const claude = (over: Partial<Access> = {}) => user({ clientId: "client-1", ...over });
  it("reads the OAuth client_id claim, and leaves ordinary tokens without one", () => {
    expect(accessFromClaims({ sub: "u1", client_id: "client-1", app_metadata: { ce_status: "active" } })).toMatchObject({ clientId: "client-1" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_status: "active" } })).not.toHaveProperty("clientId");
    expect(accessFromClaims({ sub: "u1", client_id: "" })).not.toHaveProperty("clientId");
    expect(accessFromClaims({ sub: "u1", client_id: 7 })).not.toHaveProperty("clientId");
  });
  it("lets the connector endpoint and OAuth discovery through (they check the token themselves)", () => {
    expect(decideAccess("/api/mcp", null)).toEqual({ kind: "allow" });
    expect(decideAccess("/api/mcp", claude())).toEqual({ kind: "allow" });
    expect(decideAccess("/.well-known/oauth-protected-resource", null)).toEqual({ kind: "allow" });
    expect(decideAccess("/.well-known/oauth-protected-resource/api/mcp", null)).toEqual({ kind: "allow" });
    // Only that path: look-alikes still need a session.
    expect(decideAccess("/api/mcpx", null)).toMatchObject({ kind: "deny", status: 401 });
    expect(decideAccess("/api/mcp-other", null)).toMatchObject({ kind: "deny", status: 401 });
  });
  it("refuses the consent page to someone waiting, so a saved return path cannot let them through", () => {
    expect(decideAccess("/oauth/consent", user({ status: "waiting" }))).toEqual({ kind: "redirect", to: "/pending" });
    expect(decideAccess("/oauth/consent/decide", user({ status: "waiting" }))).toEqual({ kind: "redirect", to: "/pending" });
    expect(decideAccess("/oauth/consent", user({ status: "disabled" }))).toEqual({ kind: "redirect", to: "/pending" });
    expect(decideAccess("/oauth/consent", user({ status: "pending" }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/oauth/consent", user())).toEqual({ kind: "allow" });
  });
  it("refuses a token issued to an OAuth client everywhere else", () => {
    for (const p of ["/api/posts", "/api/brands", "/api/admin/workspaces", "/api/workspace/mcp-access"]) {
      expect(decideAccess(p, claude())).toMatchObject({ kind: "deny", status: 403 });
      expect(decideAccess(p, claude({ role: "admin" }))).toMatchObject({ kind: "deny", status: 403 });
    }
    for (const p of ["/dashboard", "/settings", "/oauth/consent", "/admin"]) expect(decideAccess(p, claude())).toEqual({ kind: "redirect", to: "/login" });
  });
  it("keeps ordinary bearer tokens (the iOS app) working everywhere", () => {
    expect(decideAccess("/api/posts", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/settings", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/api/admin/workspaces", user({ role: "admin" }))).toEqual({ kind: "allow" });
  });
  it("skips the outer basic-auth gate only for the connector and discovery paths", () => {
    expect(isConnectorPath("/api/mcp")).toBe(true);
    expect(isConnectorPath("/.well-known/oauth-authorization-server")).toBe(true);
    expect(isConnectorPath("/api/mcpx")).toBe(false);
    expect(isConnectorPath("/api/posts")).toBe(false);
    expect(isConnectorPath("/oauth/consent")).toBe(false);
  });
});

describe("initialAccess", () => {
  it("makes the first account the active admin and everyone else an ordinary user who waits for approval", () => {
    expect(initialAccess(0)).toEqual({ role: "admin", status: "active" });
    expect(initialAccess(1)).toEqual({ role: "user", status: "waiting" });
  });
});

describe("public website", () => {
  it("lets anyone read the landing and policy pages", () => {
    for (const p of ["/", "/privacy", "/terms", "/texting"]) expect(decideAccess(p, null)).toEqual({ kind: "allow" });
    expect(decideAccess("/privacyx", null)).toEqual({ kind: "redirect", to: "/login" });
  });
});

describe("hostRedirect", () => {
  const go = (host: string, path: string) => hostRedirect(host, path, "nekter.io", "app.nekter.io");
  it("keeps the public pages on the bare domain and sends everything else to the app", () => {
    expect(go("nekter.io", "/")).toBeNull();
    expect(go("nekter.io", "/privacy")).toBeNull();
    expect(go("www.nekter.io", "/texting")).toBeNull();
    expect(go("nekter.io", "/api/salesmsg/sms")).toBeNull();
    expect(go("nekter.io", "/login")).toBe("https://app.nekter.io/login");
    expect(go("nekter.io", "/calendar")).toBe("https://app.nekter.io/calendar");
  });
  it("starts the app at the dashboard and sends the public pages to the website", () => {
    expect(go("app.nekter.io", "/")).toBe("/dashboard");
    expect(go("app.nekter.io", "/terms")).toBe("https://nekter.io/terms");
    expect(go("app.nekter.io", "/login")).toBeNull();
  });
  it("leaves other hosts alone", () => {
    expect(go("content-engine-tau-swart.vercel.app", "/login")).toBeNull();
    expect(go("localhost:3000", "/")).toBeNull();
  });
});

describe("bearerFrom", () => {
  it("reads a JWT from an Authorization header, and nothing else", () => {
    expect(bearerFrom("Bearer aaa.bbb.ccc")).toBe("aaa.bbb.ccc");
    expect(bearerFrom("  Bearer a-_1.b-_2.c-_3 ")).toBe("a-_1.b-_2.c-_3");
    expect(bearerFrom(null)).toBeNull();
    expect(bearerFrom("")).toBeNull();
    expect(bearerFrom("Basic dXNlcjpwYXNz")).toBeNull();
    expect(bearerFrom("Bearer not-a-jwt")).toBeNull();
    expect(bearerFrom("Bearer aaa.bbb.ccc extra")).toBeNull();
  });
});
