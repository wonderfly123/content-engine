/**
 * Settings > Team: an organization admin adds or invites a person with a role and brands, changes their role and
 * brands, and removes them. Organization admin only; an organization always keeps one; an organization admin always
 * sees every brand. Adding an email that has never signed in saves an invitation and emails it
 * (nobody is created); cancelling and resending invitations is owner only too.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { callRoute } from "./separation/call";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "./separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown, users: new Map<string, string>(), mails: [] as Array<{ to?: string[]; subject: string; lines: string[] }>, mailResult: { sent: true } as { sent: true } | { sent: false; reason: string } };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current, requireSupport: async () => state.current }));
// Supabase auth stands in as a map of email -> user id; nothing is ever created or sent.
vi.mock("@/lib/auth/user-lookup", () => ({
  findUserIdByEmail: async (email: string) => state.users.get(email.toLowerCase()) ?? null,
  displayNameFor: async () => "Olivia Owner",
  emailsFor: async (ids: string[]) => new Map([...state.users].filter(([, id]) => ids.includes(id)).map(([email, id]) => [id, email])),
}));
// Nothing is ever mailed: the invitation goes to this list instead.
vi.mock("@/lib/mail/alert-mail", async () => ({
  ...(await vi.importActual<typeof import("@/lib/mail/alert-mail")>("@/lib/mail/alert-mail")),
  sendAlertEmail: async (mail: { to?: string[]; subject: string; lines: string[] }) => {
    state.mails.push(mail);
    return state.mailResult;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const PARTNER = "00000000-0000-4000-8000-00000000000c";

let db: TestDb;
let owner: Seeded;
let other: Seeded;
let secondBrandId: string;
const partner: Access = { userId: PARTNER, email: "partner@example.test", role: "user", status: "active", flags: [] };

const as = (who: Access | null) => {
  state.current = who;
};
const MEMBERS = "app/api/workspace/members/route.ts";
const MEMBER = "app/api/workspace/members/[userId]/route.ts";
const INVITE = "app/api/workspace/members/invites/[id]/route.ts";
const RESEND = "app/api/workspace/members/invites/[id]/resend/route.ts";

async function call(route: string, method: string, request: Parameters<typeof callRoute>[2] = {}) {
  const res = await callRoute(route, method, request);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function membership(userId: string, workspaceId = owner.workspaceId) {
  const [row] = await db
    .select()
    .from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaceMembers.workspaceId, workspaceId)));
  return row ?? null;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  owner = await seedWorkspace(db, "Owner", OWNER);
  other = await seedWorkspace(db, "Other", OTHER);
  const [second] = await db.insert(schema.brands).values({ workspaceId: owner.workspaceId, name: "Second brand", slug: "second", status: "active" }).returning();
  secondBrandId = second.id;
  state.mails = [];
  state.mailResult = { sent: true };
  state.users = new Map([
    ["partner@example.test", PARTNER],
    ["owner@example.test", OWNER],
  ]);
});

describe("adding someone", () => {
  it("adds a person who has signed in before, as staff limited to the chosen brands", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "POST", { body: { email: "Partner@Example.test", role: "editor", brandIds: [secondBrandId] } });
    expect(res.status).toBe(201);
    expect(res.body.result).toBe("added");
    expect(await membership(PARTNER)).toMatchObject({ role: "editor", brandIds: [secondBrandId] });
    // Someone with an account gets no invitation and no email.
    expect(state.mails).toEqual([]);
    expect(await db.select().from(schema.workspaceInvites)).toEqual([]);

    // The partner now reaches that brand and nothing else of the workspace.
    as(partner);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: secondBrandId } })).status).toBe(200);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: owner.brandId } })).status).toBe(404);
    const brands = await call("app/api/brands/route.ts", "GET");
    expect((brands.body.brands as Array<{ id: string }>).map((b) => b.id)).toEqual([secondBrandId]);
  });

  it("can give every brand", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "editor", brandIds: null } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "editor", brandIds: null });
  });

  it("stores the role it is given, and defaults to editor when none is sent", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "viewer", brandIds: [secondBrandId] } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "viewer", brandIds: [secondBrandId] });
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, PARTNER));
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "brand_admin", brandIds: null } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "brand_admin", brandIds: null });
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, PARTNER));
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", brandIds: null } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "editor" });
  });

  it("an organization admin always gets every brand, whatever was sent", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "organization_admin", brandIds: [secondBrandId] } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "organization_admin", brandIds: null });
  });

  it("no longer accepts the old staff or owner roles", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "staff", brandIds: null } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "owner", brandIds: null } })).status).toBe(400);
    expect(await membership(PARTNER)).toBeNull();
  });

  it("refuses: no brand picked, another workspace's brand, someone already in, an owner role", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "editor", brandIds: [] } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "editor", brandIds: [other.brandId] } })).status).toBe(404);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "owner", brandIds: null } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: "owner@example.test", role: "editor", brandIds: null } })).status).toBe(409);
    expect(await membership(PARTNER)).toBeNull();
  });
});

const NEWCOMER = "newcomer@example.test";
const openInvites = () => db.select().from(schema.workspaceInvites).where(eq(schema.workspaceInvites.workspaceId, owner.workspaceId));

describe("inviting someone who has never signed in", () => {
  it("saves an invitation, emails it, and adds nobody", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "POST", { body: { email: " Newcomer@Example.test ", role: "editor", brandIds: [secondBrandId] } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ result: "invited", resent: false, emailSent: true, signInLink: "https://app.nekter.io/login", invite: { email: NEWCOMER, brandIds: [secondBrandId] } });
    expect(await db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, owner.workspaceId))).toHaveLength(1);
    expect(await openInvites()).toMatchObject([{ email: NEWCOMER, brandIds: [secondBrandId], invitedBy: OWNER }]);
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0].to).toEqual([NEWCOMER]);
    expect(state.mails[0].subject).toBe("Olivia Owner invited you to Owner workspace on Nekter");
    expect(state.mails[0].lines.join("\n")).toContain("https://app.nekter.io/login");
  });

  it("still saves it when mail is not configured, and says the email could not be sent, with the link to pass on", async () => {
    state.mailResult = { sent: false, reason: "SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD)." };
    as(owner.user);
    const res = await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: null } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ result: "invited", emailSent: false, emailProblem: expect.stringContaining("SMTP is not configured"), signInLink: "https://app.nekter.io/login" });
    expect(await openInvites()).toHaveLength(1);
  });

  it("inviting the same address again updates the brands and counts as a resend; inside the minute it sends no second email", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [secondBrandId] } });
    await db.update(schema.workspaceInvites).set({ lastSentAt: new Date(Date.now() - 5 * 60_000) });
    const again = await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: null } });
    expect(again.body).toMatchObject({ result: "invited", resent: true, emailSent: true });
    expect(await openInvites()).toMatchObject([{ brandIds: null }]);
    expect(state.mails).toHaveLength(2);
    const quick = await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [owner.brandId] } });
    expect(quick.body).toMatchObject({ result: "invited", resent: true });
    expect(quick.body.emailSent).toBeUndefined();
    expect(state.mails).toHaveLength(2);
    expect(await openInvites()).toHaveLength(1);
  });

  it("refuses your own address, another workspace's brand, and no brand", async () => {
    as(owner.user);
    state.users.delete("owner@example.test");
    expect((await call(MEMBERS, "POST", { body: { email: "OWNER@example.test", role: "editor", brandIds: null } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [other.brandId] } })).status).toBe(404);
    expect((await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [] } })).status).toBe(400);
    expect(await openInvites()).toEqual([]);
    expect(state.mails).toEqual([]);
  });

  it("stores the role on the invite, lists it, and accepting joins with that role and brand list", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "brand_admin", brandIds: [secondBrandId] } });
    expect(await openInvites()).toMatchObject([{ role: "brand_admin", brandIds: [secondBrandId] }]);
    expect((await call(MEMBERS, "GET")).body.invites).toMatchObject([{ email: NEWCOMER, role: "brand_admin" }]);
    // Inviting again with another role updates it.
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "viewer", brandIds: [secondBrandId] } });
    expect(await openInvites()).toMatchObject([{ role: "viewer" }]);
    const { acceptInvitesFor } = await import("@/lib/auth/invites");
    await acceptInvitesFor({ id: PARTNER, email: NEWCOMER, identities: [{ provider: "google" }] });
    expect(await membership(PARTNER)).toMatchObject({ role: "viewer", brandIds: [secondBrandId] });
  });

  it("an organization admin invite stores no brand list and joins as organization admin with every brand", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "organization_admin", brandIds: [secondBrandId] } });
    expect(await openInvites()).toMatchObject([{ role: "organization_admin", brandIds: null }]);
    const { acceptInvitesFor } = await import("@/lib/auth/invites");
    await acceptInvitesFor({ id: PARTNER, email: NEWCOMER, identities: [{ provider: "google" }] });
    expect(await membership(PARTNER)).toMatchObject({ role: "organization_admin", brandIds: null });
  });

  it("the email says which role and which organization, in the product's words", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "brand_admin", brandIds: null } });
    const text = [state.mails[0].subject, ...state.mails[0].lines].join("\n");
    expect(text).toContain("Owner workspace"); // the organization's own name, as seeded
    expect(text).toContain("Brand admin");
    expect(text).toContain("Settings, social accounts, approving and posting for their brands.");
    expect(text.replaceAll("Owner workspace", "").replaceAll("Olivia Owner", "")).not.toMatch(/workspace|owner|staff/i);
  });

  it("lists open invitations for the owner, with the people", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [secondBrandId] } });
    const res = await call(MEMBERS, "GET");
    expect(res.body.invites).toMatchObject([{ email: NEWCOMER, brandIds: [secondBrandId] }]);
    expect((res.body.members as unknown[]).length).toBe(1);
  });

  it("cancelling removes it from the list and the address no longer joins; owner only; unknown ids answer 404", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: null } });
    const [{ id }] = await openInvites();
    as(partner);
    expect((await call(INVITE, "DELETE", { params: { id } })).status).toBe(403);
    expect((await call(RESEND, "POST", { params: { id } })).status).toBe(403);
    as(owner.user);
    expect((await call(INVITE, "DELETE", { params: { id: "not-an-id" } })).status).toBe(404);
    expect((await call(INVITE, "DELETE", { params: { id } })).status).toBe(200);
    expect((await call(MEMBERS, "GET")).body.invites).toEqual([]);
    expect((await call(INVITE, "DELETE", { params: { id } })).status).toBe(404);
  });

  it("resend sends the email again at most once a minute", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: null } });
    const [{ id }] = await openInvites();
    const tooSoon = await call(RESEND, "POST", { params: { id } });
    expect(tooSoon.status).toBe(429);
    expect(state.mails).toHaveLength(1);
    await db.update(schema.workspaceInvites).set({ lastSentAt: new Date(Date.now() - 61_000) });
    const ok = await call(RESEND, "POST", { params: { id } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ emailSent: true, invite: { email: NEWCOMER } });
    expect(state.mails).toHaveLength(2);
    // Mail down: still 200, and it says so.
    await db.update(schema.workspaceInvites).set({ lastSentAt: new Date(Date.now() - 61_000) });
    state.mailResult = { sent: false, reason: "SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD)." };
    expect((await call(RESEND, "POST", { params: { id } })).body).toMatchObject({ emailSent: false, signInLink: "https://app.nekter.io/login" });
  });

  it("another workspace's owner cannot cancel or resend it", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: null } });
    const [{ id }] = await openInvites();
    as(other.user);
    expect((await call(INVITE, "DELETE", { params: { id } })).status).toBe(404);
    expect((await call(RESEND, "POST", { params: { id } })).status).toBe(404);
    expect(await openInvites()).toHaveLength(1);
  });

  it("when they sign in with Google, they land in this workspace as staff with those brands, and no workspace of their own", async () => {
    as(owner.user);
    await call(MEMBERS, "POST", { body: { email: NEWCOMER, role: "editor", brandIds: [secondBrandId] } });
    const { acceptInvitesFor } = await import("@/lib/auth/invites");
    const joined = await acceptInvitesFor({ id: PARTNER, email: "Newcomer@example.test", identities: [{ provider: "google" }] });
    expect(joined).toEqual([{ workspaceId: owner.workspaceId }]);
    expect(await membership(PARTNER)).toMatchObject({ role: "editor", brandIds: [secondBrandId] });
    as(partner);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: secondBrandId } })).status).toBe(200);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: owner.brandId } })).status).toBe(404);
    // And the owner's list no longer shows it as waiting.
    as(owner.user);
    expect((await call(MEMBERS, "GET")).body.invites).toEqual([]);
  });
});

describe("changing and removing", () => {
  beforeEach(async () => {
    await seedRestrictedStaff(db, owner, PARTNER);
  });

  it("lists people with their brands, for the owner only", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "GET");
    expect(res.status).toBe(200);
    const members = res.body.members as Array<{ userId: string; role: string; brandIds: string[] | null; email: string | null; you: boolean }>;
    expect(members.map((m) => [m.userId, m.role, m.you])).toEqual([
      [OWNER, "organization_admin", true],
      [PARTNER, "editor", false],
    ]);
    expect(members[1].brandIds).toHaveLength(1);
    expect(members[1].email).toBe("partner@example.test");
    expect((res.body.brands as Array<{ id: string }>).map((b) => b.id)).not.toContain(other.brandId);

    as(partner);
    expect((await call(MEMBERS, "GET")).status).toBe(403);
  });

  it("staff cannot add, change or remove anyone", async () => {
    as(partner);
    expect((await call(MEMBERS, "POST", { body: { email: "owner@example.test", role: "editor", brandIds: null } })).status).toBe(403);
    expect((await call(MEMBERS, "POST", { body: { email: "new@example.test", role: "editor", brandIds: null } })).status).toBe(403);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: null } })).status).toBe(403);
    expect((await call(MEMBER, "DELETE", { params: { userId: OWNER } })).status).toBe(403);
    expect((await membership(PARTNER))?.brandIds).toHaveLength(1);
  });

  it("changes a member's brands, and their phone stops texting for a brand they lose", async () => {
    const [allowed] = (await membership(PARTNER))!.brandIds!;
    await db.insert(schema.memberPhoneBrands).values({ userId: PARTNER, brandId: allowed });
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: [secondBrandId] } });
    expect(res.status).toBe(200);
    expect((await membership(PARTNER))?.brandIds).toEqual([secondBrandId]);
    expect(await db.select().from(schema.memberPhoneBrands).where(eq(schema.memberPhoneBrands.userId, PARTNER))).toEqual([]);

    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: null } })).status).toBe(200);
    expect((await membership(PARTNER))?.brandIds).toBeNull();
    // Someone outside the workspace, and another workspace's brand: 404.
    expect((await call(MEMBER, "PATCH", { params: { userId: OTHER }, body: { brandIds: null } })).status).toBe(404);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: [other.brandId] } })).status).toBe(404);
  });

  it("an owner always sees every brand: restricting the owner is refused", async () => {
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { brandIds: [owner.brandId] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("An organization admin always sees every brand.");
    expect((await membership(OWNER))?.brandIds).toBeNull();
  });

  it("changes a member's role; making someone an organization admin clears their brand list", async () => {
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "viewer" } });
    expect(res.status).toBe(200);
    expect(await membership(PARTNER)).toMatchObject({ role: "viewer" });
    expect((await membership(PARTNER))?.brandIds).toHaveLength(1);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "brand_admin", brandIds: [secondBrandId] } })).status).toBe(200);
    expect(await membership(PARTNER)).toMatchObject({ role: "brand_admin", brandIds: [secondBrandId] });
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "organization_admin", brandIds: [secondBrandId] } })).status).toBe(200);
    expect(await membership(PARTNER)).toMatchObject({ role: "organization_admin", brandIds: null });
  });

  it("refuses a patch with neither role nor brands, and the old roles", async () => {
    as(owner.user);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: {} })).status).toBe(400);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "staff" } })).status).toBe(400);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "owner" } })).status).toBe(400);
  });

  it("the only organization admin cannot be demoted, not even by themself", async () => {
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "editor" } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("An organization needs at least one organization admin.");
    // Seeded the old way (stored as "owner"): unchanged.
    expect(await membership(OWNER)).toMatchObject({ role: "owner" });
  });

  it("an organization admin can demote or remove another organization admin, and demote themself while another remains", async () => {
    await db.update(schema.workspaceMembers).set({ role: "organization_admin", brandIds: null }).where(eq(schema.workspaceMembers.userId, PARTNER));
    as(owner.user);
    // Demote themself: PARTNER remains an organization admin.
    expect((await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "brand_admin", brandIds: null } })).status).toBe(200);
    expect(await membership(OWNER)).toMatchObject({ role: "brand_admin" });
    // Now PARTNER is the only one: cannot be demoted or removed.
    as(partner);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "editor" } })).status).toBe(409);
    expect((await call(MEMBER, "DELETE", { params: { userId: PARTNER } })).status).toBe(409);
    // Restore a second admin through PARTNER, then remove the other one.
    expect((await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "organization_admin" } })).status).toBe(200);
    expect((await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "editor" } })).status).toBe(200);
    expect((await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "organization_admin" } })).status).toBe(200);
    expect((await call(MEMBER, "DELETE", { params: { userId: OWNER } })).status).toBe(200);
    expect(await membership(OWNER)).toBeNull();
  });

  it("counts a legacy owner row as an organization admin", async () => {
    // The seeded admin is stored the old way; the partner is the only new-style admin.
    await db.update(schema.workspaceMembers).set({ role: "owner" }).where(eq(schema.workspaceMembers.userId, OWNER));
    await db.update(schema.workspaceMembers).set({ role: "organization_admin", brandIds: null }).where(eq(schema.workspaceMembers.userId, PARTNER));
    as(partner);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { role: "editor" } })).status).toBe(200);
    // The legacy owner is now the only one left.
    as(owner.user);
    expect((await call(MEMBER, "DELETE", { params: { userId: OWNER } })).status).toBe(409);
    expect((await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { role: "editor" } })).status).toBe(409);
  });

  it("the last owner cannot be removed, not even by themself", async () => {
    as(owner.user);
    const res = await call(MEMBER, "DELETE", { params: { userId: OWNER } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("An organization needs at least one organization admin.");
    expect(await membership(OWNER)).not.toBeNull();
  });

  it("removes a member: they lose the workspace's brands at once", async () => {
    as(owner.user);
    expect((await call(MEMBER, "DELETE", { params: { userId: PARTNER } })).status).toBe(200);
    expect(await membership(PARTNER)).toBeNull();
    as(partner);
    expect((await call("app/api/brands/route.ts", "GET")).body.brands).toEqual([]);
    // Another workspace's person cannot be removed from here.
    as(owner.user);
    expect((await call(MEMBER, "DELETE", { params: { userId: OTHER } })).status).toBe(404);
    expect(await membership(OTHER, other.workspaceId)).not.toBeNull();
  });
});
