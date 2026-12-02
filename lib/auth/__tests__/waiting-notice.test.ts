import { describe, expect, it, vi } from "vitest";
import { buildBodies, sendAlertEmail } from "@/lib/mail/alert-mail";
import type { UserAdmin } from "../provision";
import { notifyAdminsOfWaiting, PEOPLE_LINK, waitingEmail } from "../waiting-notice";

const user = { id: "u1", email: "sam@example.test", user_metadata: { full_name: "Sam Lee" }, app_metadata: { provider: "google" } };

function fakeAdmin(admins: string[], stored: Record<string, unknown> = { ce_status: "waiting" }) {
  const writes: Array<Record<string, unknown>> = [];
  const admin: UserAdmin = {
    countActiveAdmins: async () => admins.length,
    activeAdminEmails: async () => admins,
    getAppMetadata: async () => ({ ...stored }),
    setAppMetadata: async (_id, meta) => {
      writes.push(meta);
    },
  };
  return { admin, writes };
}

describe("the email to the admins", () => {
  it("names the person, says how they signed in, and links to the Admin page on the app host", () => {
    const mail = waitingEmail(user, "jordan@example.test");
    expect(mail.subject).toBe("Sam Lee is waiting for approval on Nekter");
    expect(mail.to).toEqual(["jordan@example.test"]);
    expect(mail.lines).toEqual(["Sam Lee signed up and is waiting for approval.", "", "Name: Sam Lee", "Email: sam@example.test", "Signed in with: Google", "", "Approve or decline them here:"]);
    expect(mail.link).toBe("https://app.nekter.io/admin/people");
    expect(buildBodies(mail).text.split("\n").at(-1)).toBe(PEOPLE_LINK);
  });
  it("falls back to the email address when there is no name, and leaves out an unknown sign-in method", () => {
    const mail = waitingEmail({ id: "u2", email: "x@example.test" }, "a@example.test");
    expect(mail.subject).toBe("x@example.test is waiting for approval on Nekter");
    expect(mail.lines.join("\n")).not.toContain("Signed in with");
    expect(mail.lines.join("\n")).not.toContain("Name:");
    expect(waitingEmail({ ...user, app_metadata: { provider: "email" } }, "a@example.test").lines).toContain("Signed in with: Email and password");
  });
  it("keeps a typed name to one short line (it goes in a subject)", () => {
    const mail = waitingEmail({ ...user, user_metadata: { full_name: "Sam\r\nBcc: evil@example.test " + "x".repeat(200) } }, "a@example.test");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject.length).toBeLessThan(140);
  });
});

describe("notifyAdminsOfWaiting", () => {
  it("emails every active admin once each, then records that it was done", async () => {
    const send = vi.fn(async () => ({ sent: true as const }));
    const { admin, writes } = fakeAdmin(["a@example.test", "b@example.test", "a@example.test"]);
    expect(await notifyAdminsOfWaiting(user, admin, send)).toBe(2);
    expect(send.mock.calls.map((c) => (c as unknown as [{ to: string[] }])[0].to)).toEqual([["a@example.test"], ["b@example.test"]]);
    expect(writes).toEqual([{ ce_status: "waiting", ce_admins_emailed_at: expect.any(String) }]);
  });

  it("when mail is not configured it logs one line, sends nothing, records nothing, and does not throw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const create = vi.fn();
    const { admin, writes } = fakeAdmin(["a@example.test", "b@example.test"]);
    const send = (m: Parameters<typeof sendAlertEmail>[0]) => sendAlertEmail(m, { env: {}, createTransport: create as never });
    expect(await notifyAdminsOfWaiting(user, admin, send)).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("SMTP is not configured");
    warn.mockRestore();
  });

  it("sends to the admins' own addresses even when ALERT_EMAIL_TO is not set", async () => {
    const sendMail = vi.fn(async () => undefined);
    const env = { SMTP_HOST: "smtp.example.test", SMTP_USER: "u@example.test", SMTP_PASSWORD: "pw" };
    const { admin } = fakeAdmin(["a@example.test"]);
    const send = (m: Parameters<typeof sendAlertEmail>[0]) => sendAlertEmail(m, { env, createTransport: (() => ({ sendMail })) as never });
    expect(await notifyAdminsOfWaiting(user, admin, send)).toBe(1);
    expect((sendMail.mock.calls[0] as unknown as [Record<string, string>])[0]).toMatchObject({ to: "a@example.test", subject: "Sam Lee is waiting for approval on Nekter" });
  });

  it("never throws when the mailer or Supabase blows up, and does not record a send that did not happen", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { admin, writes } = fakeAdmin(["a@example.test"]);
    expect(await notifyAdminsOfWaiting(user, admin, async () => { throw new Error("boom"); })).toBe(0);
    expect(await notifyAdminsOfWaiting(user, { ...admin, activeAdminEmails: async () => { throw new Error("down"); } }, async () => ({ sent: true }))).toBe(0);
    expect(await notifyAdminsOfWaiting(user, fakeAdmin([]).admin, async () => ({ sent: true }))).toBe(0);
    expect(writes).toEqual([]);
    warn.mockRestore();
  });
});
