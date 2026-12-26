/**
 * When the access-list emails go: "on the list" only when an address is first listed, "you're in" only when an
 * approval changes the request. A mail failure never fails the request, the sign-in or the approval.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callRoute } from "@/app/api/__tests__/separation/call";
import { tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

const mail = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { received: vi.fn(), approved: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null, requireSupport: async () => ({ userId: "00000000-0000-4000-8000-0000000000cc" }) }));
vi.mock("@/lib/mail/access-mail", () => ({ sendRequestReceivedEmail: mail.received, sendApprovedEmail: mail.approved }));

import * as schema from "@/lib/db/schema";
import { gateNewcomer, submitFormRequest, upsertRequest, type GateAdmin } from "../access-requests";

let db: TestDb;
const noAccount = { findUserIdByEmail: async () => null };
const form = (email: string) => submitFormRequest({ email, name: "Ada Lovelace" }, noAccount);
const rows = () => db.select().from(schema.accessRequests);
const patch = async (id: string, action: string) => {
  const res = await callRoute("app/api/support/access-requests/route.ts", "PATCH", { body: { id, action } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const listed = async (status: "new" | "approved" | "joined" = "new") => {
  await upsertRequest({ email: "a@example.test", source: "form" });
  await db.update(schema.accessRequests).set({ status });
  return (await rows())[0].id;
};
const turnAway = () => {
  const admin: GateAdmin = { countActiveSupport: async () => 1, getUser: async () => ({ app_metadata: {}, created_at: new Date().toISOString() }), deleteUser: async () => {} };
  return gateNewcomer({ id: "00000000-0000-4000-8000-0000000000aa", email: "New@Example.test", user_metadata: { full_name: "New Person" }, identities: [{ provider: "google" }] }, admin, async () => {});
};

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  mail.received.mockReset().mockResolvedValue({ sent: true });
  mail.approved.mockReset().mockResolvedValue({ sent: true });
});

describe('the "on the list" email', () => {
  it("goes once, when the form first lists an address", async () => {
    expect(await upsertRequest({ email: "b@example.test", source: "form" })).toEqual({ inserted: true });
    expect(await upsertRequest({ email: "B@example.test", source: "google" })).toEqual({ inserted: false });
    await form(" A@Example.test ");
    await form("a@example.test");
    expect(mail.received.mock.calls).toEqual([[{ email: "a@example.test", name: "Ada Lovelace" }]]);
  });

  it("goes once from a turned-away sign-in", async () => {
    await turnAway();
    await turnAway();
    expect(mail.received.mock.calls).toEqual([[{ email: "new@example.test", name: "New Person" }]]);
  });

  it.each(["approved", "joined"] as const)("does not go for an address already %s", async (status) => {
    await listed(status);
    await form("a@example.test");
    expect(mail.received).not.toHaveBeenCalled();
  });

  it("does not go for someone with an account", async () => {
    await submitFormRequest({ email: "a@example.test" }, { findUserIdByEmail: async () => "u" });
    expect(mail.received).not.toHaveBeenCalled();
  });

  it("failing never fails the request or the sign-in redirect", async () => {
    mail.received.mockRejectedValue(new Error("down"));
    await expect(form("a@example.test")).resolves.toBeUndefined();
    expect(await turnAway()).toEqual({ allow: false, to: "/login?requested=1" });
    expect(await rows()).toHaveLength(2);
  });
});

describe('the "you\'re in" email', () => {
  it("goes once on approval, and not for approving again", async () => {
    const id = await listed();
    expect(await patch(id, "approve")).toMatchObject({ status: 200, body: { emailSent: true } });
    const again = await patch(id, "approve");
    expect(again.status).toBe(200);
    expect(again.body).not.toHaveProperty("emailSent");
    expect(mail.approved.mock.calls).toEqual([[{ email: "a@example.test" }]]);
  });

  it("does not go on decline or reopen", async () => {
    const id = await listed();
    for (const action of ["decline", "reopen"]) expect((await patch(id, action)).body).not.toHaveProperty("emailSent");
    expect(mail.approved).not.toHaveBeenCalled();
  });

  it("does not go for a joined request", async () => {
    expect((await patch(await listed("joined"), "approve")).status).toBe(409);
    expect(mail.approved).not.toHaveBeenCalled();
  });

  it.each([
    ["is refused", () => mail.approved.mockResolvedValue({ sent: false, reason: "no" })],
    ["throws", () => mail.approved.mockRejectedValue(new Error("down"))],
  ])("failing (the send %s) still approves", async (_how, fail) => {
    fail();
    const id = await listed();
    expect(await patch(id, "approve")).toMatchObject({ status: 200, body: { emailSent: false } });
    expect((await rows())[0].status).toBe("approved");
  });
});
