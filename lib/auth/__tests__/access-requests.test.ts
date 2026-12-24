/**
 * The newcomer gate (who gets an account, who becomes an access request) and the public request form.
 * Supabase stands in as a map of users; the database is the in-memory Postgres.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callRoute } from "@/app/api/__tests__/separation/call";
import { seedWorkspace, tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return {
    users: new Map<string, { id: string; email: string; created_at: string; app_metadata: Record<string, unknown> }>(),
    deleted: [] as string[],
    signOuts: 0,
    support: 1,
    failDelete: false,
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({
          data: { users: [...state.users.values(), ...(state.support ? [{ id: "s", email: "support@example.test", app_metadata: { ce_role: "support", ce_status: "active" } }] : [])] },
          error: null,
        }),
        getUserById: async (id: string) => ({ data: { user: state.users.get(id) ?? null }, error: state.users.has(id) ? null : { message: "not found" } }),
        deleteUser: async (id: string) => {
          if (state.failDelete) return { error: { message: "down" } };
          state.deleted.push(id);
          state.users.delete(id);
          return { error: null };
        },
        updateUserById: async (id: string, patch: { app_metadata: Record<string, unknown> }) => {
          state.users.get(id)!.app_metadata = patch.app_metadata;
          return { error: null };
        },
      },
    },
  }),
}));

import * as schema from "@/lib/db/schema";
import { countRequests, listRequestEmails, listRequestsPage, MAX_FORM_ROWS_PER_HOUR, upsertRequest } from "../access-requests";
import { finishSignIn } from "../finish-sign-in";

let db: TestDb;
const USER = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-0000000000bb";

const supabase = {
  auth: {
    signOut: async () => {
      state.signOuts++;
      return { error: null };
    },
    refreshSession: async () => ({ data: {}, error: null }),
  },
} as never;

/** Puts an account in "Supabase" and returns the user as a sign-in would hand it over. */
function person(opts: { email?: string; meta?: Record<string, unknown>; ageMs?: number; verified?: boolean } = {}) {
  const email = opts.email ?? "new@example.test";
  const created_at = new Date(Date.now() - (opts.ageMs ?? 5_000)).toISOString();
  const app_metadata = opts.meta ?? {};
  state.users.set(USER, { id: USER, email, created_at, app_metadata });
  const verified = opts.verified ?? true;
  return {
    id: USER,
    email,
    created_at,
    app_metadata,
    user_metadata: { full_name: "New Person" },
    email_confirmed_at: verified ? created_at : null,
    identities: [{ provider: verified ? "google" : "email" }],
  } as never;
}

const signIn = (user: never) => finishSignIn(supabase, user, "/dashboard");
const rows = () => db.select().from(schema.accessRequests);
const memberships = async () => (await db.execute(sql`select workspace_id from workspace_members where user_id = ${USER}`)).rows as Array<{ workspace_id: string }>;

async function invite(email: string, status: "active" | "disabled" = "active") {
  const { workspaceId } = await seedWorkspace(db, "Host", OWNER);
  await db.execute(sql`update workspaces set status = ${status} where id = ${workspaceId}`);
  await db.insert(schema.workspaceInvites).values({ workspaceId, email, role: "editor", invitedBy: OWNER });
  return workspaceId;
}

beforeEach(async () => {
  // Turnstile is off unless a test turns it on, whatever the shell has set.
  vi.stubEnv("TURNSTILE_SECRET", "");
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  state.users = new Map();
  state.deleted = [];
  state.signOuts = 0;
  state.support = 1;
  state.failDelete = false;
});

describe("the gate leaves existing accounts alone", () => {
  it("an active person", async () => {
    expect(await signIn(person({ meta: { ce_role: "user", ce_status: "active" } }))).toBe("/onboarding");
    expect(await rows()).toHaveLength(0);
    expect(state.signOuts).toBe(0);
  });
  it("a member with no status", async () => {
    const { workspaceId } = await seedWorkspace(db, "Old", USER);
    expect(await signIn(person())).toBe("/dashboard");
    expect(await memberships()).toEqual([{ workspace_id: workspaceId }]);
    expect(state.users.get(USER)!.app_metadata).toMatchObject({ ce_status: "active" });
    expect(await rows()).toHaveLength(0);
  });
  it("the very first account becomes Nekter Support", async () => {
    state.support = 0;
    expect(await signIn(person())).toBe("/onboarding");
    expect(state.users.get(USER)!.app_metadata).toMatchObject({ ce_role: "support", ce_status: "active" });
    expect(await rows()).toHaveLength(0);
  });
});

describe("newcomers who are let in", () => {
  it("with an open invite, joining the inviting organization", async () => {
    const workspaceId = await invite("new@example.test");
    expect(await signIn(person())).toBe("/dashboard");
    expect(await memberships()).toEqual([{ workspace_id: workspaceId }]);
  });
  it("with an approved request, which becomes joined", async () => {
    await upsertRequest({ email: "new@example.test", source: "form" });
    await db.update(schema.accessRequests).set({ status: "approved" });
    expect(await signIn(person({ email: "New@Example.test" }))).toBe("/onboarding");
    expect(await memberships()).toHaveLength(1);
    const [row] = await rows();
    expect(row.status).toBe("joined");
    expect(row.joinedAt).not.toBeNull();
  });
});

describe("newcomers who are turned away", () => {
  const turnedAway = async () => {
    expect(await memberships()).toHaveLength(0);
    expect(state.signOuts).toBe(1);
  };
  it("gets a request, is signed out, and the fresh sign-in account is removed", async () => {
    expect(await signIn(person())).toBe("/login?requested=1");
    await turnedAway();
    expect(await rows()).toMatchObject([{ email: "new@example.test", name: "New Person", instagram: null, reason: null, source: "google", status: "new", requestCount: 1 }]);
    expect(state.deleted).toEqual([USER]);
  });
  it("keeps an older account with no status", async () => {
    expect(await signIn(person({ ageMs: 60 * 60_000 }))).toBe("/login?requested=1");
    await turnedAway();
    expect(state.deleted).toEqual([]);
  });
  it("an unverified email never passes, even with an invite and an approval", async () => {
    await invite("new@example.test");
    await upsertRequest({ email: "new@example.test", source: "form" });
    await db.update(schema.accessRequests).set({ status: "approved" });
    expect(await signIn(person({ verified: false }))).toBe("/login?requested=1");
    await turnedAway();
    expect((await rows())[0].status).toBe("approved");
  });
  it("an invite to a disabled organization does not count", async () => {
    await invite("new@example.test", "disabled");
    expect(await signIn(person())).toBe("/login?requested=1");
    await turnedAway();
  });
  it("keeps a declined row's status and source, counts again and fills in the name", async () => {
    await upsertRequest({ email: "new@example.test", source: "form" });
    await db.update(schema.accessRequests).set({ status: "declined" });
    await signIn(person());
    expect(await rows()).toMatchObject([{ status: "declined", source: "form", requestCount: 2, name: "New Person" }]);
  });
  it("still turns them away when removing the account fails", async () => {
    state.failDelete = true;
    expect(await signIn(person())).toBe("/login?requested=1");
    await turnedAway();
  });
  it("says set-up failed, and makes no account, when the request cannot be saved", async () => {
    await db.execute(sql`alter table access_requests rename to access_requests_off`);
    try {
      // The approval lookup is the first to need the table, so an unverified address reaches the save.
      expect(await signIn(person({ verified: false }))).toBe("/login?error=setup");
      await turnedAway();
      expect(state.deleted).toEqual([]);
    } finally {
      await db.execute(sql`alter table access_requests_off rename to access_requests`);
    }
  });
});

describe("the request form", () => {
  const post = async (body: unknown) => {
    // The names and a handle are required, so they are sent unless the test says otherwise (`undefined` leaves one out).
    const sent = body && { firstName: "Hi", lastName: "There", instagram: "brand", ...(body as object) };
    const res = await callRoute("app/auth/request-access/route.ts", "POST", { body: sent });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  it("stores a new email, lowercased", async () => {
    expect(await post({ email: " Hello@Example.test ", website: "" })).toEqual({ status: 200, body: { ok: true } });
    expect(await rows()).toMatchObject([{ email: "hello@example.test", source: "form", status: "new", requestCount: 1 }]);
  });
  it("bumps the count for the same email", async () => {
    await post({ email: "hello@example.test" });
    await post({ email: "HELLO@example.test" });
    expect(await rows()).toMatchObject([{ requestCount: 2 }]);
  });
  it("answers 400 to a missing or blank handle", async () => {
    for (const instagram of [undefined, null, "", "   "]) {
      expect(await post({ email: "a@example.test", instagram })).toEqual({ status: 400, body: { error: "Enter your Instagram handle.", field: "instagram" } });
    }
    expect(await rows()).toHaveLength(0);
  });
  it("answers ok to a filled honeypot and stores nothing", async () => {
    expect(await post({ email: "bot@example.test", instagram: undefined, website: "http://spam" })).toEqual({ status: 200, body: { ok: true } });
    expect(await rows()).toHaveLength(0);
  });
  it("answers the same for an email that has an account, and stores nothing", async () => {
    person({ email: "has@example.test", meta: { ce_status: "active" } });
    expect(await post({ email: "has@example.test" })).toEqual({ status: 200, body: { ok: true } });
    expect(await rows()).toHaveLength(0);
  });
  it("answers 400 to an invalid email", async () => {
    expect(await post({ email: "nope" })).toEqual({ status: 400, body: { error: "Enter a valid email address.", field: "email" } });
    expect((await post(null)).status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });
  it("stores nothing more after too many form rows in an hour", async () => {
    await db.insert(schema.accessRequests).values(Array.from({ length: MAX_FORM_ROWS_PER_HOUR + 1 }, (_, i) => ({ email: `p${i}@example.test`, source: "form" as const })));
    expect(await post({ email: "late@example.test" })).toEqual({ status: 200, body: { ok: true } });
    expect(await rows()).toHaveLength(MAX_FORM_ROWS_PER_HOUR + 1);
  });
  it.each([
    ["firstName", "first name"],
    ["lastName", "last name"],
  ])("requires %s of up to 40 characters", async (field, label) => {
    for (const value of [undefined, "", "   "]) {
      expect(await post({ email: "a@example.test", [field]: value })).toEqual({ status: 400, body: { error: `Enter your ${label}.`, field } });
    }
    expect(await post({ email: "a@example.test", [field]: "x".repeat(41) })).toMatchObject({ status: 400, body: { field } });
    expect(await rows()).toHaveLength(0);
  });
  it("stores the first and last name together", async () => {
    await post({ firstName: "  Ada ", lastName: " Lovelace  ", email: "a@example.test" });
    expect(await rows()).toMatchObject([{ name: "Ada Lovelace" }]);
  });
  it("answers 400 to a body with only the old name field", async () => {
    expect(await post({ name: "Ada Lovelace", firstName: undefined, lastName: undefined, email: "a@example.test" })).toEqual({ status: 400, body: { error: "Enter your first name.", field: "firstName" } });
    expect(await rows()).toHaveLength(0);
  });
  it.each(["@Brand", "brand", " https://www.instagram.com/Brand/?igsh=abc ", "instagram.com/brand"])("stores the handle from %s", async (instagram) => {
    await post({ email: "a@example.test", instagram });
    expect(await rows()).toMatchObject([{ instagram: "brand" }]);
  });
  it("answers 400 to something that is not a handle", async () => {
    for (const instagram of ["two words", "@", "https://instagram.com/", "x".repeat(31), "https://example.com/brand"]) {
      expect(await post({ email: "a@example.test", instagram })).toEqual({ status: 400, body: { error: "That doesn't look like an Instagram handle.", field: "instagram" } });
    }
    expect(await rows()).toHaveLength(0);
  });
  it("saves the reason trimmed, up to 500 characters", async () => {
    await post({ email: "a@example.test", reason: `  ${"y".repeat(500)}  ` });
    expect((await rows())[0].reason).toBe("y".repeat(500));
    expect((await post({ email: "b@example.test", reason: "y".repeat(501) })).status).toBe(400);
    expect(await rows()).toHaveLength(1);
  });
  it("replaces details with new ones and never wipes them with blanks", async () => {
    await post({ firstName: "First", email: "a@example.test", instagram: "one", reason: "Reels" });
    await post({ firstName: "Second", email: "a@example.test", instagram: "one", reason: "   " });
    expect(await rows()).toMatchObject([{ name: "Second There", instagram: "one", reason: "Reels" }]);
    await post({ firstName: "Second", email: "a@example.test", instagram: "two", reason: "Stories" });
    expect(await rows()).toMatchObject([{ instagram: "two", reason: "Stories", requestCount: 3 }]);
    await upsertRequest({ email: "a@example.test", name: "From Google", source: "google" });
    expect(await rows()).toMatchObject([{ name: "Second There", instagram: "two", reason: "Stories", source: "form" }]);
  });
});

describe("the request form with Turnstile on", () => {
  const siteverify = vi.fn<typeof fetch>();
  const post = async (extra: Record<string, unknown>) => {
    const res = await callRoute("app/auth/request-access/route.ts", "POST", { body: { firstName: "Hi", lastName: "There", instagram: "brand", email: "a@example.test", ...extra } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const answer = (success: boolean) => siteverify.mockResolvedValue(Response.json({ success, action: "request_access", hostname: "app.example.test" }));
  const refused = { status: 403, body: { error: "We couldn't confirm you're human. Please try again.", field: "turnstile" } };

  beforeEach(() => {
    vi.stubEnv("TURNSTILE_SECRET", "test-secret");
    vi.stubEnv("TURNSTILE_HOSTNAMES", "app.example.test");
    vi.stubGlobal("fetch", siteverify);
    siteverify.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("refuses a missing or failed token and stores nothing", async () => {
    expect(await post({})).toEqual(refused);
    answer(false);
    expect(await post({ "cf-turnstile-response": "bad" })).toEqual(refused);
    expect(await rows()).toHaveLength(0);
  });
  it("answers a field error without spending the token", async () => {
    expect(await post({ email: "nope", "cf-turnstile-response": "t" })).toMatchObject({ status: 400, body: { field: "email" } });
    expect(await post({ instagram: "two words", "cf-turnstile-response": "t" })).toMatchObject({ status: 400, body: { field: "instagram" } });
    expect(siteverify).not.toHaveBeenCalled();
  });
  it("answers ok to a filled honeypot without asking Cloudflare", async () => {
    expect(await post({ website: "http://spam" })).toEqual({ status: 200, body: { ok: true } });
    expect(siteverify).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(0);
  });
  it("stores a request with a good token", async () => {
    answer(true);
    expect(await post({ "cf-turnstile-response": "good" })).toEqual({ status: 200, body: { ok: true } });
    expect(await rows()).toMatchObject([{ email: "a@example.test" }]);
  });
});

describe("listing for Support", () => {
  const add = (email: string, status: "new" | "declined", day: number) =>
    db.insert(schema.accessRequests).values({ email, status, source: "form", createdAt: new Date(Date.UTC(2026, 11, day)) });

  beforeEach(async () => {
    await add("a@example.test", "new", 1);
    await add("b@example.test", "new", 3);
    await add("c@example.test", "new", 2);
    await add("d@example.test", "declined", 4);
  });

  it("counts every status, with zero for those with none", async () => {
    expect(await countRequests()).toEqual({ new: 3, approved: 0, joined: 0, declined: 1 });
  });
  it("pages one status, newest first", async () => {
    expect((await listRequestsPage("new", 1, 2)).map((r) => r.email)).toEqual(["b@example.test", "c@example.test"]);
    expect((await listRequestsPage("new", 2, 2)).map((r) => r.email)).toEqual(["a@example.test"]);
    expect(await listRequestsPage("new", 3, 2)).toEqual([]);
  });
  it("lists the emails of one status, up to the cap", async () => {
    expect(await listRequestEmails("new")).toEqual(["b@example.test", "c@example.test", "a@example.test"]);
    expect(await listRequestEmails("new", 2)).toEqual(["b@example.test", "c@example.test"]);
  });
});
