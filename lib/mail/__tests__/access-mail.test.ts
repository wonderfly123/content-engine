import { describe, expect, it, vi } from "vitest";
import { approvedEmail, requestReceivedEmail, sendApprovedEmail, sendRequestReceivedEmail } from "../access-mail";

const second = "We're opening the beta a few people at a time so everyone gets a good start. We'll email you at g@example.test the moment it's your turn.";
const note = "Nothing else to do for now. If you didn't ask to join, you can ignore this email.";

describe('the "you\'re on the list" email', () => {
  it("greets by first name when one is known, with no button", () => {
    const mail = requestReceivedEmail({ email: "g@example.test", name: "  Ada   Lovelace " });
    expect(mail.to).toEqual(["g@example.test"]);
    expect(mail.subject).toBe("You're on the Nekter list");
    expect(mail.text).toBe(["You're on the list", "Hi Ada, thanks for asking to join Nekter. This is your confirmation: your spot is saved.", second, note].join("\n\n"));
    expect(mail.html).not.toContain("display:inline-block");
  });

  it("starts at Thanks when there is no name", () => {
    for (const name of [undefined, null, "   "]) {
      expect(requestReceivedEmail({ email: "g@example.test", name }).text).toBe(["You're on the list", "Thanks for asking to join Nekter. This is your confirmation: your spot is saved.", second, note].join("\n\n"));
    }
  });

  it("cuts a long first name to 40 characters and escapes it", () => {
    expect(requestReceivedEmail({ email: "g@example.test", name: "x".repeat(90) }).text).toContain(`Hi ${"x".repeat(40)}, thanks`);
    const { html } = requestReceivedEmail({ email: "g@example.test", name: "<img>" });
    expect(html).toContain("Hi &lt;img&gt;,");
  });
});

describe('the "you\'re in" email', () => {
  it("names the address and links to sign-in", () => {
    const mail = approvedEmail({ email: "g@example.test" });
    expect(mail.to).toEqual(["g@example.test"]);
    expect(mail.subject).toBe("You're in. Welcome to Nekter");
    expect(mail.text).toBe(
      ["You're in", "Your spot on Nekter is open. Sign in with Google, or create a password, using g@example.test.", "Open Nekter: https://app.nekter.io/login", "Sign in with this address so we can match your spot."].join("\n\n"),
    );
    expect(mail.html).toContain('<a href="https://app.nekter.io/login"');
  });
});

describe("sending them", () => {
  it("returns what the mailer says and never throws", async () => {
    const ok = vi.fn(async () => ({ sent: true as const }));
    expect(await sendRequestReceivedEmail({ email: "g@example.test" }, ok)).toEqual({ sent: true });
    expect(await sendApprovedEmail({ email: "g@example.test" }, ok)).toEqual({ sent: true });
    expect(ok).toHaveBeenCalledTimes(2);
    const boom = async () => {
      throw new Error("boom");
    };
    expect(await sendRequestReceivedEmail({ email: "g@example.test" }, boom)).toMatchObject({ sent: false });
    expect(await sendApprovedEmail({ email: "g@example.test" }, boom)).toMatchObject({ sent: false });
  });
});
