import { describe, expect, it, vi } from "vitest";
import { sendAlertEmail } from "../alert-mail";
import { brandedMail } from "../branded-mail";

const input = {
  subject: "Subject",
  title: "Title <1>",
  paragraphs: ["First & second", 'Say "hi"'],
  button: { label: "Go <now>", href: "https://app.nekter.io/login" },
  note: "It's a <note>",
};

describe("the branded layout", () => {
  it("escapes every piece of text in the HTML and leaves the plain copy readable", () => {
    const { subject, html, text } = brandedMail(input);
    expect(subject).toBe("Subject");
    for (const escaped of ["Title &lt;1&gt;", "First &amp; second", "Say &quot;hi&quot;", "Go &lt;now&gt;", "It&#39;s a &lt;note&gt;"]) expect(html).toContain(escaped);
    expect(text).toBe(["Title <1>", "First & second", 'Say "hi"', "Go <now>: https://app.nekter.io/login", "It's a <note>"].join("\n\n"));
  });

  it("has the logo with an empty alt, the footer, and tighter margins on all but the last paragraph", () => {
    const { html } = brandedMail(input);
    expect(html).toContain('<img src="https://app.nekter.io/brand/nekter-icon-1024.png" width="36" height="36" alt=""');
    expect(html).toContain('<a href="https://nekter.io" style="color:#a8a29e">nekter.io</a>');
    expect(html).toContain('margin:0 0 12px">First');
    expect(html).toContain('margin:0 0 24px">Say');
  });

  it("refuses a button link that is not https", () => {
    for (const href of ["http://app.nekter.io", "javascript:alert(1)", "/login", ""]) expect(() => brandedMail({ ...input, button: { label: "Go", href } })).toThrow();
  });

  it("has no button and no note when none are given", () => {
    const { html, text } = brandedMail({ subject: "s", title: "t", paragraphs: ["p"] });
    expect(html).not.toContain("display:inline-block");
    expect(html).not.toContain("margin:28px 0 0\">");
    expect(text).toBe("t\n\np");
  });

  it("is what the sender sends, HTML untouched and the text still redacted", async () => {
    const sendMail = vi.fn(async () => undefined);
    const env = { SMTP_HOST: "smtp.example.test", SMTP_USER: "u@example.test", SMTP_PASSWORD: "pw" };
    const html = '<a href="https://app.test/x?token=1">x</a>';
    await sendAlertEmail({ to: ["g@example.test"], subject: "s", lines: ["unused"], html, text: "see https://r2.test/k?token=1" }, { env, createTransport: vi.fn(() => ({ sendMail })) as never });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ html, text: "see [link removed]" }));
  });
});
