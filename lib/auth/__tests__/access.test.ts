import { describe, expect, it } from "vitest";
import { accessFromClaims, bearerFrom, decideAccess, hasFlag, hostRedirect, initialAccess, isConnectorPath, supportRedirect, type Access } from "../access";

const user = (over: Partial<Access> = {}): Access => ({ userId: "u1", email: "a@b.co", role: "user", status: "active", flags: [], ...over });

describe("accessFromClaims", () => {
  it("returns null without a subject", () => {
    expect(accessFromClaims(null)).toBeNull();
    expect(accessFromClaims({ email: "a@b.co" })).toBeNull();
  });
  it("treats a signed-in user with no metadata as a pending user", () => {
    expect(accessFromClaims({ sub: "u1", email: "a@b.co" })).toEqual({ userId: "u1", email: "a@b.co", role: "user", status: "pending", flags: [] });
  });
  it("reads an explicit waiting status, and keeps it apart from no status at all", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "user", ce_status: "waiting" } })).toMatchObject({ role: "user", status: "waiting" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "user" } })).toMatchObject({ status: "pending" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_status: "pending" } })).toMatchObject({ status: "pending" });
  });
  it("reads role and status from app_metadata and ignores unknown values", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "support", ce_status: "active" } })).toMatchObject({ role: "support", status: "active" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "owner", ce_status: "vip" } })).toMatchObject({ role: "user", status: "pending" });
  });
  it("reads a stored ce_role of either admin (set before the rename) or support as support", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "admin", ce_status: "active" } })).toMatchObject({ role: "support", status: "active" });
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "support", ce_status: "active" } })).toMatchObject({ role: "support", status: "active" });
  });
  it("reads ce_flags as a list of known flags and ignores unknown or malformed entries", () => {
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_flags: ["local_reels", "advanced_style"] } })?.flags).toEqual(["local_reels", "advanced_style"]);
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_flags: ["local_reels", "nonsense", 7, null, "skip_onboarding"] } })?.flags).toEqual(["local_reels", "skip_onboarding"]);
    expect(accessFromClaims({ sub: "u1", app_metadata: { ce_flags: "local_reels" } })?.flags).toEqual([]);
    expect(accessFromClaims({ sub: "u1", app_metadata: {} })?.flags).toEqual([]);
  });
  it("never trusts user_metadata, which users can edit themselves", () => {
    expect(accessFromClaims({ sub: "u1", user_metadata: { ce_role: "support", ce_status: "active" } })).toMatchObject({ role: "user", status: "pending" });
    expect(accessFromClaims({ sub: "u1", user_metadata: { ce_role: "admin", ce_status: "active" } })).toMatchObject({ role: "user", status: "pending" });
    expect(accessFromClaims({ sub: "u1", user_metadata: { ce_flags: ["local_reels"] } })?.flags).toEqual([]);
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
    expect(decideAccess("/api/webhooks/instagram", null)).toEqual({ kind: "allow" });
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
    expect(decideAccess("/api/support/users", user({ status, role: "support" }))).toMatchObject({ kind: "deny", status: 403 });
  });
  it("sends someone who is signed in but not set up yet to be set up, and gives them no data meanwhile", () => {
    const status = "pending" as const;
    expect(decideAccess("/calendar", user({ status }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/pending", user({ status }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/auth/welcome", user({ status }))).toEqual({ kind: "allow" });
    expect(decideAccess("/api/brands", user({ status }))).toMatchObject({ kind: "deny", status: 403 });
    expect(decideAccess("/api/support/users", user({ status, role: "support" }))).toMatchObject({ kind: "deny", status: 403 });
  });
  it("treats an account still marked waiting like one not set up yet: it is sent to /auth/welcome, which lets it in", () => {
    const status = "waiting" as const;
    for (const p of ["/pending", "/dashboard", "/calendar", "/onboarding", "/settings", "/support", "/oauth/consent", "/assets"]) {
      expect(decideAccess(p, user({ status }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    }
    expect(decideAccess("/support", user({ status, role: "support" }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    for (const p of ["/auth/welcome", "/auth/signout", "/auth/callback"]) expect(decideAccess(p, user({ status }))).toEqual({ kind: "allow" });
    for (const p of ["/api/brands", "/api/workspace/members", "/api/support/users", "/api/reels"]) {
      expect(decideAccess(p, user({ status }))).toMatchObject({ kind: "deny", status: 403 });
    }
  });
  it("lets active users in but keeps the Support area for Nekter Support", () => {
    expect(decideAccess("/calendar", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/support", user())).toEqual({ kind: "redirect", to: "/dashboard" });
    expect(decideAccess("/api/support/connections", user())).toMatchObject({ kind: "deny", status: 403 });
    expect(decideAccess("/support", user({ role: "support" }))).toEqual({ kind: "allow" });
    expect(decideAccess("/api/support/users", user({ role: "support" }))).toEqual({ kind: "allow" });
  });
  it("refuses the Organizations and Spend pages and their routes to everyone but Nekter Support", () => {
    for (const page of ["/support/organizations", "/support/spend"]) {
      expect(decideAccess(page, user())).toEqual({ kind: "redirect", to: "/dashboard" });
      expect(decideAccess(page, null)).toMatchObject({ kind: "redirect" });
      expect(decideAccess(page, user({ role: "support" }))).toEqual({ kind: "allow" });
    }
    for (const api of ["/api/support/spend", "/api/support/workspaces"]) {
      expect(decideAccess(api, user())).toMatchObject({ kind: "deny", status: 403 });
      expect(decideAccess(api, user({ role: "support" }))).toEqual({ kind: "allow" });
    }
  });
  it("does not treat look-alike paths as public or Support", () => {
    expect(decideAccess("/loginx", null)).toEqual({ kind: "redirect", to: "/login" });
    expect(decideAccess("/supporter", user())).toEqual({ kind: "allow" });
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
    expect(decideAccess("/oauth/consent", user({ status: "waiting" }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/oauth/consent/decide", user({ status: "waiting" }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/oauth/consent", user({ status: "disabled" }))).toEqual({ kind: "redirect", to: "/pending" });
    expect(decideAccess("/oauth/consent", user({ status: "pending" }))).toEqual({ kind: "redirect", to: "/auth/welcome" });
    expect(decideAccess("/oauth/consent", user())).toEqual({ kind: "allow" });
  });
  it("refuses a token issued to an OAuth client everywhere else", () => {
    for (const p of ["/api/posts", "/api/brands", "/api/support/workspaces", "/api/workspace/mcp-access"]) {
      expect(decideAccess(p, claude())).toMatchObject({ kind: "deny", status: 403 });
      expect(decideAccess(p, claude({ role: "support" }))).toMatchObject({ kind: "deny", status: 403 });
    }
    for (const p of ["/dashboard", "/settings", "/oauth/consent", "/support"]) expect(decideAccess(p, claude())).toEqual({ kind: "redirect", to: "/login" });
  });
  it("keeps ordinary bearer tokens (the iOS app) working everywhere", () => {
    expect(decideAccess("/api/posts", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/settings", user())).toEqual({ kind: "allow" });
    expect(decideAccess("/api/support/workspaces", user({ role: "support" }))).toEqual({ kind: "allow" });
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
  it("makes the first account the active Nekter Support person and everyone else an active ordinary user (nobody waits)", () => {
    expect(initialAccess(0)).toEqual({ role: "support", status: "active" });
    expect(initialAccess(1)).toEqual({ role: "user", status: "active" });
  });
});

describe("the reviewer sign-in page", () => {
  it("is reachable signed out, on the app host, like /login", () => {
    expect(decideAccess("/login/review", null)).toEqual({ kind: "allow" });
    expect(hostRedirect("app.nekter.io", "/login/review", "nekter.io", "app.nekter.io")).toBeNull();
    expect(hostRedirect("nekter.io", "/login/review", "nekter.io", "app.nekter.io")).toBe("https://app.nekter.io/login/review");
    expect(decideAccess("/loginreview", null)).toEqual({ kind: "redirect", to: "/login" });
  });
  it("moves a signed-in, active user on to the dashboard", () => {
    expect(decideAccess("/login/review", user())).toEqual({ kind: "redirect", to: "/dashboard" });
  });
});

describe("public website", () => {
  it("lets anyone read the landing and policy pages", () => {
    for (const p of ["/", "/privacy", "/terms", "/texting", "/data-deletion"]) expect(decideAccess(p, null)).toEqual({ kind: "allow" });
    expect(decideAccess("/privacyx", null)).toEqual({ kind: "redirect", to: "/login" });
  });
});

describe("hostRedirect", () => {
  const go = (host: string, path: string) => hostRedirect(host, path, "nekter.io", "app.nekter.io");
  it("keeps the public pages on the bare domain and sends everything else to the app", () => {
    expect(go("nekter.io", "/")).toBeNull();
    expect(go("nekter.io", "/privacy")).toBeNull();
    expect(go("nekter.io", "/data-deletion")).toBeNull();
    expect(go("www.nekter.io", "/texting")).toBeNull();
    expect(go("nekter.io", "/api/salesmsg/sms")).toBeNull();
    expect(go("nekter.io", "/login")).toBe("https://app.nekter.io/login");
    expect(go("nekter.io", "/calendar")).toBe("https://app.nekter.io/calendar");
  });
  it("starts the app at the dashboard and sends the public pages to the website", () => {
    expect(go("app.nekter.io", "/")).toBe("/dashboard");
    expect(go("app.nekter.io", "/terms")).toBe("https://nekter.io/terms");
    expect(go("app.nekter.io", "/data-deletion")).toBe("https://nekter.io/data-deletion");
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

describe("the old /admin addresses", () => {
  const support = user({ role: "support" });
  it("redirect with 308 to the same path under /support, only after the Support-only check", () => {
    expect(decideAccess("/admin", support)).toEqual({ kind: "redirect", to: "/support", status: 308 });
    expect(decideAccess("/admin/people", support)).toEqual({ kind: "redirect", to: "/support/people", status: 308 });
    expect(decideAccess("/api/admin/users", support)).toEqual({ kind: "redirect", to: "/api/support/users", status: 308 });
    expect(decideAccess("/api/admin/skill/history", support)).toEqual({ kind: "redirect", to: "/api/support/skill/history", status: 308 });
    // The new addresses are served, not redirected.
    expect(decideAccess("/support/people", support)).toEqual({ kind: "allow" });
    expect(decideAccess("/api/support/users", support)).toEqual({ kind: "allow" });
  });
  it("refuse everyone else exactly as a /support request would, revealing nothing", () => {
    for (const [old, now] of [["/admin", "/support"], ["/admin/people", "/support/people"], ["/api/admin/users", "/api/support/users"]]) {
      expect(decideAccess(old, user())).toEqual(decideAccess(now, user()));
      expect(decideAccess(old, null)).toEqual(decideAccess(now, null));
      for (const status of ["pending", "waiting", "disabled"] as const) expect(decideAccess(old, user({ status }))).toEqual(decideAccess(now, user({ status })));
      expect(decideAccess(old, user({ clientId: "c" }))).toEqual(decideAccess(now, user({ clientId: "c" })));
    }
    expect(decideAccess("/api/admin/users", user())).toMatchObject({ kind: "deny", status: 403, message: "Nekter Support only." });
    expect(decideAccess("/admin", user())).toEqual({ kind: "redirect", to: "/dashboard" });
  });
  it("supportRedirect maps only the old prefixes and keeps look-alikes alone", () => {
    expect(supportRedirect("/admin")).toBe("/support");
    expect(supportRedirect("/admin/editor-steps")).toBe("/support/editor-steps");
    expect(supportRedirect("/api/admin/errors")).toBe("/api/support/errors");
    expect(supportRedirect("/administrator")).toBeNull();
    expect(supportRedirect("/support")).toBeNull();
  });
});

describe("hasFlag", () => {
  it("is true when the flag is present", () => {
    expect(hasFlag(user({ flags: ["local_reels"] }), "local_reels")).toBe(true);
    expect(hasFlag(user({ role: "support", flags: ["skip_onboarding"], flagsExplicit: true }), "skip_onboarding")).toBe(true);
    expect(hasFlag(user({ role: "support", flags: ["skip_onboarding"], flagsExplicit: true }), "local_reels")).toBe(false);
  });
  it("is true for a Support account that has no ce_flags key at all (the fallback until flags are set)", () => {
    const fromClaims = accessFromClaims({ sub: "u1", app_metadata: { ce_role: "admin", ce_status: "active" } })!;
    for (const f of ["local_reels", "skip_onboarding", "advanced_style"] as const) expect(hasFlag(fromClaims, f)).toBe(true);
  });
  it("is false for a Support account with an empty ce_flags list", () => {
    const fromClaims = accessFromClaims({ sub: "u1", app_metadata: { ce_role: "support", ce_status: "active", ce_flags: [] } })!;
    for (const f of ["local_reels", "skip_onboarding", "advanced_style"] as const) expect(hasFlag(fromClaims, f)).toBe(false);
  });
  it("is false for an ordinary user, with or without flags set", () => {
    expect(hasFlag(accessFromClaims({ sub: "u1", app_metadata: { ce_role: "user", ce_status: "active" } })!, "local_reels")).toBe(false);
    expect(hasFlag(user(), "advanced_style")).toBe(false);
  });
});
