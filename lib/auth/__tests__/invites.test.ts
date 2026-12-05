import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

import * as schema from "@/lib/db/schema";
import { acceptInvitesFor, createInvite, isEmailVerified, listOpenInvites, MAX_OPEN_INVITES, resendInvite, revokeInvite, type InvitedUser } from "../invites";

let db: TestDb;
let owner: Seeded;
let other: Seeded;
let secondBrandId: string;
const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const GUEST = "00000000-0000-4000-8000-0000000000aa";
const T0 = new Date("2026-12-02T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

const google = (over: Partial<InvitedUser> = {}): InvitedUser => ({ id: GUEST, email: "Guest@Example.test", identities: [{ provider: "google" }], ...over });
const memberRows = async (userId = GUEST) => (await db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userId))).sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
const invite = (email = "guest@example.test", brandIds: string[] | null = null, workspaceId = owner.workspaceId) =>
  createInvite({ workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email, brandIds }, T0);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  owner = await seedWorkspace(db, "Owner", OWNER);
  other = await seedWorkspace(db, "Other", OTHER);
  const [second] = await db.insert(schema.brands).values({ workspaceId: owner.workspaceId, name: "Second brand", slug: "second", status: "active" }).returning();
  secondBrandId = second.id;
});

describe("createInvite", () => {
  it("saves a lowercased, trimmed email with its brands, open and sent now", async () => {
    const { invite: row, resent, sendEmail } = await invite("  Guest@Example.TEST ", [secondBrandId]);
    expect(row).toMatchObject({ email: "guest@example.test", brandIds: [secondBrandId], invitedBy: OWNER });
    expect(resent).toBe(false);
    expect(sendEmail).toBe(true);
    expect((await listOpenInvites(owner.workspaceId)).map((i) => i.id)).toEqual([row.id]);
  });

  it("refuses another workspace's brand, an empty brand list, your own email, and someone already in", async () => {
    await expect(invite("guest@example.test", [other.brandId])).rejects.toMatchObject({ status: 404 });
    await expect(invite("guest@example.test", [])).rejects.toMatchObject({ status: 400 });
    await expect(invite("OWNER@example.test")).rejects.toMatchObject({ status: 400 });
    await expect(createInvite({ workspaceId: owner.workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email: "x@example.test", brandIds: null, existingUserId: OWNER })).rejects.toMatchObject({ status: 409 });
    expect(await listOpenInvites(owner.workspaceId)).toEqual([]);
  });

  it("inviting an open email again updates its brands and counts as a resend, without a second row", async () => {
    const first = await invite("guest@example.test", [secondBrandId]);
    const again = await createInvite({ workspaceId: owner.workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email: "guest@example.test", brandIds: null }, later(2 * 60_000));
    expect(again).toMatchObject({ resent: true, sendEmail: true });
    expect(again.invite.id).toBe(first.invite.id);
    expect(again.invite.brandIds).toBeNull();
    expect(again.invite.lastSentAt).toEqual(later(2 * 60_000));
    expect(await listOpenInvites(owner.workspaceId)).toHaveLength(1);
  });

  it("an update inside the minute still changes the brands but does not ask for another email", async () => {
    await invite("guest@example.test", [secondBrandId]);
    const quick = await createInvite({ workspaceId: owner.workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email: "guest@example.test", brandIds: [owner.brandId] }, later(10_000));
    expect(quick).toMatchObject({ resent: true, sendEmail: false });
    expect(quick.invite.brandIds).toEqual([owner.brandId]);
    expect(quick.invite.lastSentAt).toEqual(T0);
  });

  it("allows 50 open invites and refuses the 51st, but still lets you update one of the 50", async () => {
    for (let i = 0; i < MAX_OPEN_INVITES; i++) await invite(`p${i}@example.test`);
    await expect(invite("one-more@example.test")).rejects.toMatchObject({ status: 409 });
    await expect(invite("p0@example.test", [secondBrandId])).resolves.toMatchObject({ resent: true });
    // The cap is per workspace.
    await expect(invite("one-more@example.test", null, other.workspaceId)).resolves.toMatchObject({ resent: false });
  });

  it("the same email can be invited by two workspaces", async () => {
    await invite("guest@example.test");
    await invite("guest@example.test", null, other.workspaceId);
    expect(await listOpenInvites(other.workspaceId)).toHaveLength(1);
  });

  it("only one open invite per workspace and email, even when two requests race", async () => {
    await Promise.all([invite("guest@example.test"), invite("guest@example.test"), invite("guest@example.test")]);
    expect(await listOpenInvites(owner.workspaceId)).toHaveLength(1);
  });
});

describe("revoke and resend", () => {
  it("lists only open invites; cancelling one removes it, and its email can be invited again", async () => {
    const { invite: a } = await invite("a@example.test");
    await invite("b@example.test");
    await revokeInvite(owner.workspaceId, a.id);
    expect((await listOpenInvites(owner.workspaceId)).map((i) => i.email)).toEqual(["b@example.test"]);
    await expect(invite("a@example.test")).resolves.toMatchObject({ resent: false });
  });

  it("cancelling answers 404 for a missing, already cancelled or other workspace's invite", async () => {
    const { invite: a } = await invite("a@example.test");
    await expect(revokeInvite(other.workspaceId, a.id)).rejects.toMatchObject({ status: 404 });
    await revokeInvite(owner.workspaceId, a.id);
    await expect(revokeInvite(owner.workspaceId, a.id)).rejects.toMatchObject({ status: 404 });
    await expect(revokeInvite(owner.workspaceId, "11111111-1111-4111-8111-111111111111")).rejects.toMatchObject({ status: 404 });
  });

  it("resends at most once a minute per invite", async () => {
    const { invite: a } = await invite("a@example.test");
    const { invite: b } = await invite("b@example.test");
    await expect(resendInvite(owner.workspaceId, a.id, later(59_000))).rejects.toMatchObject({ status: 429 });
    expect((await resendInvite(owner.workspaceId, a.id, later(60_000))).lastSentAt).toEqual(later(60_000));
    await expect(resendInvite(owner.workspaceId, a.id, later(90_000))).rejects.toMatchObject({ status: 429 });
    // Another invite has its own clock.
    await expect(resendInvite(owner.workspaceId, b.id, later(61_000))).resolves.toMatchObject({ email: "b@example.test" });
  });

  it("will not resend an invite of another workspace, a cancelled one or an accepted one", async () => {
    const { invite: a } = await invite("guest@example.test");
    await expect(resendInvite(other.workspaceId, a.id, later(120_000))).rejects.toMatchObject({ status: 404 });
    await acceptInvitesFor(google());
    await expect(resendInvite(owner.workspaceId, a.id, later(120_000))).rejects.toMatchObject({ status: 404 });
  });
});

describe("who counts as verified", () => {
  it("a confirmed email or a Google sign-in does; an unconfirmed email sign-up does not", () => {
    expect(isEmailVerified({ id: "u", email_confirmed_at: "2026-12-02T00:00:00Z" })).toBe(true);
    expect(isEmailVerified({ id: "u", identities: [{ provider: "google" }] })).toBe(true);
    expect(isEmailVerified({ id: "u", identities: [{ provider: "email" }] })).toBe(false);
    expect(isEmailVerified({ id: "u", email_confirmed_at: null, identities: [] })).toBe(false);
    expect(isEmailVerified({ id: "u" })).toBe(false);
  });
});

describe("acceptInvitesFor", () => {
  it("puts a verified person in the inviting workspace as staff with the invited brands, and marks the invite accepted", async () => {
    await invite("guest@example.test", [secondBrandId]);
    const joined = await acceptInvitesFor(google());
    expect(joined).toEqual([{ workspaceId: owner.workspaceId }]);
    expect(await memberRows()).toMatchObject([{ workspaceId: owner.workspaceId, role: "editor", brandIds: [secondBrandId] }]);
    expect(await listOpenInvites(owner.workspaceId)).toEqual([]);
    const [row] = await db.select().from(schema.workspaceInvites);
    expect(row.acceptedBy).toBe(GUEST);
    expect(row.acceptedAt).toBeInstanceOf(Date);
  });

  it("joins with the role the invite carries", async () => {
    await createInvite({ workspaceId: owner.workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email: "guest@example.test", brandIds: [secondBrandId], role: "viewer" }, T0);
    await acceptInvitesFor(google());
    expect(await memberRows()).toMatchObject([{ role: "viewer", brandIds: [secondBrandId] }]);
  });

  it("an organization admin invite keeps no brand list", async () => {
    const { invite: row } = await createInvite({ workspaceId: owner.workspaceId, inviter: { id: OWNER, email: "owner@example.test" }, email: "guest@example.test", brandIds: [secondBrandId], role: "organization_admin" }, T0);
    expect(row).toMatchObject({ role: "organization_admin", brandIds: null });
  });

  it("gives every brand when the invite named none", async () => {
    await invite("guest@example.test", null);
    await acceptInvitesFor(google());
    expect((await memberRows())[0].brandIds).toBeNull();
  });

  it("accepts with a confirmed email too (an email sign-in after clicking the confirmation link)", async () => {
    await invite("guest@example.test");
    expect(await acceptInvitesFor({ id: GUEST, email: "guest@example.test", email_confirmed_at: "2026-12-02T00:00:00Z" })).toHaveLength(1);
  });

  it("never accepts for an unverified email, and the invite stays open for the real owner of the address", async () => {
    await invite("guest@example.test");
    expect(await acceptInvitesFor({ id: GUEST, email: "guest@example.test", email_confirmed_at: null, identities: [{ provider: "email" }] })).toEqual([]);
    expect(await memberRows()).toEqual([]);
    expect(await listOpenInvites(owner.workspaceId)).toHaveLength(1);
  });

  it("matches the exact address only", async () => {
    await invite("guest@example.test");
    expect(await acceptInvitesFor(google({ email: "guest2@example.test" }))).toEqual([]);
    expect(await acceptInvitesFor(google({ email: "other-guest@example.test" }))).toEqual([]);
    expect(await acceptInvitesFor(google({ email: null }))).toEqual([]);
    expect(await memberRows()).toEqual([]);
  });

  it("does nothing for a cancelled invite", async () => {
    const { invite: a } = await invite("guest@example.test");
    await revokeInvite(owner.workspaceId, a.id);
    expect(await acceptInvitesFor(google())).toEqual([]);
    expect(await memberRows()).toEqual([]);
  });

  it("joins every workspace that invited the address", async () => {
    await invite("guest@example.test", [secondBrandId]);
    await invite("guest@example.test", [other.brandId], other.workspaceId);
    expect(await acceptInvitesFor(google())).toHaveLength(2);
    expect((await memberRows()).map((m) => m.workspaceId).sort()).toEqual([owner.workspaceId, other.workspaceId].sort());
  });

  it("is retry-safe: an invite accepted once is not used again, and a membership that already exists is fine", async () => {
    await invite("guest@example.test", [secondBrandId]);
    await acceptInvitesFor(google());
    expect(await acceptInvitesFor(google())).toEqual([]);
    // Already a member (the owner added them by hand first): the invite is still closed, their brands are left alone.
    await db.update(schema.workspaceMembers).set({ brandIds: [owner.brandId] }).where(and(eq(schema.workspaceMembers.userId, GUEST)));
    await invite("guest@example.test", null);
    expect(await acceptInvitesFor(google())).toHaveLength(1);
    expect(await memberRows()).toHaveLength(1);
    expect((await memberRows())[0].brandIds).toEqual([owner.brandId]);
    expect(await listOpenInvites(owner.workspaceId)).toEqual([]);
  });

  it("accepts once when sign-ins land at the same moment", async () => {
    await invite("guest@example.test", [secondBrandId]);
    const results = await Promise.all([acceptInvitesFor(google()), acceptInvitesFor(google()), acceptInvitesFor(google())]);
    expect(results.filter((r) => r.length > 0)).toHaveLength(1);
    expect(await memberRows()).toHaveLength(1);
  });

  it("skips a brand deleted since the invite and adds the rest", async () => {
    await invite("guest@example.test", [owner.brandId, secondBrandId]);
    await db.delete(schema.brands).where(eq(schema.brands.id, secondBrandId));
    await acceptInvitesFor(google());
    expect((await memberRows())[0].brandIds).toEqual([owner.brandId]);
  });

  it("when every invited brand is gone, still adds them with an empty brand list: a member who reaches no brand until given some", async () => {
    await invite("guest@example.test", [secondBrandId]);
    await db.delete(schema.brands).where(eq(schema.brands.id, secondBrandId));
    expect(await acceptInvitesFor(google())).toHaveLength(1);
    expect((await memberRows())[0]).toMatchObject({ role: "editor", brandIds: [] });
    expect(await listOpenInvites(owner.workspaceId)).toEqual([]);
  });

  it("ignores an invite to a disabled workspace, and takes it up when the workspace is enabled again", async () => {
    await invite("guest@example.test");
    await db.update(schema.workspaces).set({ status: "disabled" }).where(eq(schema.workspaces.id, owner.workspaceId));
    expect(await acceptInvitesFor(google())).toEqual([]);
    expect(await memberRows()).toEqual([]);
    expect(await listOpenInvites(owner.workspaceId)).toHaveLength(1);
    await db.update(schema.workspaces).set({ status: "active" }).where(eq(schema.workspaces.id, owner.workspaceId));
    expect(await acceptInvitesFor(google())).toHaveLength(1);
  });
});
