import { describe, expect, it, vi } from "vitest";
import { buildBodies } from "../alert-mail";
import { inviteEmail, oneLine, sendInviteEmail, SIGN_IN_LINK } from "../invite-mail";

describe("the invitation email", () => {
  const mail = inviteEmail({ email: "guest@example.test", inviter: "Jordan Millhausen", workspaceName: "Windandsea", role: "brand_admin" });

  it("goes to the invited address with who invited them and to what in the subject", () => {
    expect(mail.to).toEqual(["guest@example.test"]);
    expect(mail.subject).toBe("Jordan Millhausen invited you to Windandsea on Nekter");
  });

  it("says who invited them, to sign in with Google using that address, the sign-in link, and that it only works for that account", () => {
    expect(mail.lines).toEqual([
      "Jordan Millhausen invited you to join Windandsea on Nekter as a Brand admin.",
      "Brand admin: Settings, social accounts, approving and posting for their brands.",
      "",
      "Sign in with Google using this address (guest@example.test):",
      "https://app.nekter.io/login",
      "",
      "This invitation only works for that Google account.",
    ]);
    expect(SIGN_IN_LINK).toBe("https://app.nekter.io/login");
  });

  it("is plain text with a plain link: no token, no query, no tracking", () => {
    const { text } = buildBodies(mail);
    expect(text).not.toMatch(/[?&=]|token/i);
    expect(text.match(/https?:\/\/\S+/g)).toEqual(["https://app.nekter.io/login"]);
  });

  it("puts names on one line, at most 80 characters, so nothing can break the subject", () => {
    const nasty = inviteEmail({ email: "g@example.test", inviter: "Eve\r\nBcc: someone@else.test\n" + "x".repeat(200), workspaceName: "A\nB", role: "editor" });
    expect(nasty.subject).not.toMatch(/[\r\n]/);
    expect(nasty.subject).toBe(`Eve Bcc: someone@else.test ${"x".repeat(53)} invited you to A B on Nekter`);
    expect(oneLine("  a \n b  ")).toBe("a b");
    expect(oneLine(42)).toBe("");
    expect(oneLine("y".repeat(200))).toHaveLength(80);
  });

  it("falls back to plain words when a name is empty", () => {
    expect(inviteEmail({ email: "g@example.test", inviter: " ", workspaceName: "", role: "viewer" }).subject).toBe("Someone invited you to an organization on Nekter");
  });
});

describe("sending it", () => {
  const input = { email: "g@example.test", inviter: "Sam", workspaceName: "Sam's organization", role: "editor" as const };
  it("returns what the mailer says", async () => {
    const send = vi.fn(async () => ({ sent: true as const }));
    expect(await sendInviteEmail(input, send)).toEqual({ sent: true });
    expect(send).toHaveBeenCalledOnce();
    expect(await sendInviteEmail(input, async () => ({ sent: false, reason: "SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD)." }))).toEqual({ sent: false, reason: "SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD)." });
  });
  it("never throws", async () => {
    const result = await sendInviteEmail(input, async () => {
      throw new Error("boom");
    });
    expect(result.sent).toBe(false);
  });
});
