import { describe, expect, it, vi } from "vitest";
import { inviteEmail, oneLine, sendInviteEmail, SIGN_IN_LINK } from "../invite-mail";

describe("the invitation email", () => {
  const mail = inviteEmail({ email: "guest@example.test", inviter: "Jordan Millhausen", workspaceName: "Windandsea", role: "brand_admin" });

  it("goes to the invited address with who invited them and to what in the subject", () => {
    expect(mail.to).toEqual(["guest@example.test"]);
    expect(mail.subject).toBe("Jordan Millhausen invited you to Windandsea on Nekter");
  });

  it("says who invited them, their role, the button to the sign-in page, and either way to sign in with that address", () => {
    expect(mail.text).toBe(
      [
        "You're invited to Windandsea",
        "Jordan Millhausen invited you to join Windandsea on Nekter as a Brand admin.",
        "Brand admin: Settings, social accounts, approving and posting for their brands.",
        "Accept invitation: https://app.nekter.io/login",
        "Sign in with Google or with an email and password, using this address (guest@example.test). The invitation only works for that address.",
      ].join("\n\n"),
    );
    expect(mail.html).toContain('<a href="https://app.nekter.io/login"');
    expect(mail.html).toContain(">Accept invitation</a>");
    expect(mail.text).not.toContain("Google account");
    expect(mail.html).not.toContain("Google account");
    expect(SIGN_IN_LINK).toBe("https://app.nekter.io/login");
  });

  it("carries a plain link: no token, no query, no tracking", () => {
    expect(mail.text).not.toMatch(/[?&=]|token/i);
    expect(mail.text!.match(/https?:\/\/\S+/g)).toEqual(["https://app.nekter.io/login"]);
    expect(mail.html).not.toMatch(/href="[^"]*[?&]/);
  });

  it("escapes what people typed", () => {
    const { html } = inviteEmail({ email: "g@example.test", inviter: "<b>Eve</b>", workspaceName: 'A"><script>', role: "editor" });
    expect(html).not.toMatch(/<script>|<b>/);
    expect(html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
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
