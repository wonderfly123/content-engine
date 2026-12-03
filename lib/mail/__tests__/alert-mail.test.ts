import { describe, expect, it, vi } from "vitest";
import { buildBodies, mailConfig, redactSecrets, sendAlertEmail } from "../alert-mail";

const env = { SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_USER: "alerts@example.test", SMTP_PASSWORD: "pw-never-in-bodies", SMTP_FROM: "Nekter <alerts@example.test>", ALERT_EMAIL_TO: "owner@example.test" };
const transportWith = (sendMail: (m: Record<string, unknown>) => Promise<unknown>) => vi.fn(() => ({ sendMail })) as never;

describe("sendAlertEmail", () => {
  it("is a no-op that says why when SMTP or the recipient is not set, and never opens a connection", async () => {
    const create = vi.fn();
    expect(await sendAlertEmail({ subject: "s", lines: ["a"] }, { env: {}, createTransport: create as never })).toEqual({ sent: false, reason: expect.stringContaining("SMTP is not configured") });
    expect(await sendAlertEmail({ subject: "s", lines: ["a"] }, { env: { ...env, ALERT_EMAIL_TO: "" }, createTransport: create as never })).toEqual({ sent: false, reason: "ALERT_EMAIL_TO is not set." });
    expect(await sendAlertEmail({ subject: "s", lines: ["a"] }, { env: { ...env, SMTP_PASSWORD: undefined }, createTransport: create as never })).toMatchObject({ sent: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("sends plain text and simple HTML to ALERT_EMAIL_TO from SMTP_FROM, with timeouts, on STARTTLS for 587", async () => {
    const sendMail = vi.fn(async () => undefined);
    const create = transportWith(sendMail);
    expect(await sendAlertEmail({ subject: "Upload failed", lines: ["Brand: Windandsea", "File: a.mov <b>"], link: "https://app.test/assets/1" }, { env, createTransport: create })).toEqual({ sent: true });
    const opts = (create as unknown as { mock: { calls: Array<[Record<string, unknown>]> } }).mock.calls[0][0];
    expect(opts).toMatchObject({ host: "smtp.example.test", port: 587, secure: false, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
    const mail = sendMail.mock.calls[0] as unknown as [Record<string, string>];
    expect(mail[0]).toMatchObject({ from: "Nekter <alerts@example.test>", to: "owner@example.test", subject: "Upload failed" });
    expect(mail[0].text).toBe("Brand: Windandsea\nFile: a.mov <b>\nhttps://app.test/assets/1");
    expect(mail[0].html).toContain("File: a.mov &lt;b&gt;");
    expect(mail[0].html).toContain('<a href="https://app.test/assets/1">');
    expect(JSON.stringify(mail)).not.toContain("pw-never-in-bodies");
  });

  it("sends to the addresses a mail names itself, and then needs no ALERT_EMAIL_TO", async () => {
    const sendMail = vi.fn(async () => undefined);
    const { ALERT_EMAIL_TO: _unused, ...withoutTo } = env;
    void _unused;
    expect(await sendAlertEmail({ subject: "s", lines: ["a"], to: ["admin@example.test"] }, { env: withoutTo, createTransport: transportWith(sendMail) })).toEqual({ sent: true });
    expect((sendMail.mock.calls[0] as unknown as [Record<string, string>])[0].to).toBe("admin@example.test");
    // Without its own recipients it still needs ALERT_EMAIL_TO.
    expect(await sendAlertEmail({ subject: "s", lines: ["a"] }, { env: withoutTo, createTransport: transportWith(sendMail) })).toEqual({ sent: false, reason: "ALERT_EMAIL_TO is not set." });
  });

  it("never throws: a failed send returns a short reason without secrets", async () => {
    const boom = transportWith(async () => {
      throw Object.assign(new Error("Invalid login: pw-never-in-bodies"), { code: "EAUTH", responseCode: 535 });
    });
    const r = await sendAlertEmail({ subject: "s", lines: ["a"] }, { env, createTransport: boom });
    expect(r).toMatchObject({ sent: false });
    expect(JSON.stringify(r)).not.toContain("pw-never-in-bodies");
    expect((r as { reason: string }).reason).toContain("EAUTH");
    const broken = vi.fn(() => {
      throw new Error("no transport");
    }) as never;
    expect(await sendAlertEmail({ subject: "s", lines: [] }, { env, createTransport: broken })).toMatchObject({ sent: false });
  });
});

describe("what a body may hold", () => {
  it("removes signed storage links, keeps app links", () => {
    expect(redactSecrets("see https://r2.test/x?X-Amz-Signature=abc and https://app.test/assets/1")).toBe("see [link removed] and https://app.test/assets/1");
    expect(redactSecrets("https://x.test/a?token=1")).toBe("[link removed]");
    const { text } = buildBodies({ subject: "s", lines: ["error at https://r2.test/k?X-Amz-Credential=1"] });
    expect(text).toBe("error at [link removed]");
  });
  it("reads the config from the environment only", () => {
    expect(mailConfig(env)).toMatchObject({ host: "smtp.example.test", port: 587, to: "owner@example.test" });
    expect(mailConfig({ ...env, SMTP_PORT: "x", SMTP_FROM: "" })).toMatchObject({ port: 587, from: "alerts@example.test" });
  });
});
