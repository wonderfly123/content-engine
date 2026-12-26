/**
 * Error emails: upload, tagging and import problems go to the owner. Adapted from the WD Capital alert mailer, trimmed
 * to one mailbox. Configured only from the environment (names below, values never read out, logged or put in a body):
 *
 *   SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASSWORD, SMTP_FROM   the sending mailbox (Gmail SMTP, STARTTLS)
 *   ALERT_EMAIL_TO                                                     who gets the alerts
 *
 * `sendAlertEmail` never throws and is a no-op (`{ sent: false, reason }`) when SMTP or ALERT_EMAIL_TO is not set (a mail
 * that names its own recipients in `to`, such as a workspace invitation, does not need ALERT_EMAIL_TO). It
 * has connection, greeting and socket timeouts. An alert's body carries only what is safe to mail: asset ids, file names,
 * brand, event, the recorded error and links into the app; anything that looks like a signed storage link is removed.
 * Mail to people outside the team brings its own HTML (lib/mail/branded-mail.ts).
 */
import nodemailer from "nodemailer";
import { appUrl } from "@/lib/conversations/texting";

export interface AlertEmail {
  subject: string;
  /** The body, one line each. */
  lines: string[];
  /** Send to these addresses instead of ALERT_EMAIL_TO. */
  to?: string[];
  /** Appended as a link line: a path inside the app ("/assets/<id>") or a full link. */
  link?: string;
  /** A ready-made HTML body (lib/mail/branded-mail.ts), sent as it is instead of the plain one; its text must already be escaped. */
  html?: string;
  /** The plain-text copy to send instead of the one built from `lines`. */
  text?: string;
}

export type AlertResult = { sent: true } | { sent: false; reason: string };

const TIMEOUT = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 };

interface MailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string | undefined;
}

type Env = Record<string, string | undefined>;

/** The mail settings, or the reason there are none. */
export function mailConfig(env: Env = process.env, opts: { needsTo?: boolean } = {}): MailConfig | string {
  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASSWORD;
  const to = env.ALERT_EMAIL_TO?.trim();
  if (!host || !user || !pass) return "SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD).";
  if (!to && opts.needsTo !== false) return "ALERT_EMAIL_TO is not set.";
  const port = Number(env.SMTP_PORT || 587);
  return { host, port: Number.isInteger(port) && port > 0 ? port : 587, user, pass, from: env.SMTP_FROM?.trim() || user, to };
}

/** Signed storage links (and anything else that works as a key) never go into an email. */
export function redactSecrets(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"']+/gi, (url) => (/X-Amz-|Signature=|[?&](token|key|secret)=/i.test(url) ? "[link removed]" : url));
}

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The link line for a path in the app, or a full link as given. */
export const appLink = (pathOrUrl: string): string => (pathOrUrl.startsWith("http") ? pathOrUrl : `${appUrl()}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`);

export function buildBodies(m: AlertEmail): { text: string; html: string } {
  const lines = [...m.lines, ...(m.link ? [appLink(m.link)] : [])].map(redactSecrets);
  const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">${lines
    .map((l) => escapeHtml(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>') || "&nbsp;")
    .map((l) => `<div>${l}</div>`)
    .join("")}</div>`;
  return { text: lines.join("\n"), html };
}

export interface MailDeps {
  env?: Env;
  createTransport?: typeof nodemailer.createTransport;
}

/** Sends one alert email. Never throws; the result says whether it went and, if not, why (no secrets in the reason). */
export async function sendAlertEmail(m: AlertEmail, deps: MailDeps = {}): Promise<AlertResult> {
  const recipients = (m.to ?? []).map((a) => a.trim()).filter(Boolean);
  const cfg = mailConfig(deps.env ?? process.env, { needsTo: recipients.length === 0 });
  if (typeof cfg === "string") return { sent: false, reason: cfg };
  try {
    const plain = buildBodies(m);
    const text = m.text === undefined ? plain.text : redactSecrets(m.text);
    const html = m.html ?? plain.html;
    const transport = (deps.createTransport ?? nodemailer.createTransport)({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, auth: { user: cfg.user, pass: cfg.pass }, ...TIMEOUT });
    await transport.sendMail({ from: cfg.from, to: recipients.length ? recipients.join(", ") : cfg.to, subject: redactSecrets(m.subject).slice(0, 200), text, html });
    return { sent: true };
  } catch (err) {
    const e = err as { code?: unknown; responseCode?: unknown } | null;
    const parts = [typeof e?.code === "string" ? e.code : null, typeof e?.responseCode === "number" ? String(e.responseCode) : null].filter(Boolean);
    if (e?.code === "EAUTH" || e?.responseCode === 535) parts.push("(login rejected: the app password is wrong or was revoked)");
    const reason = `The email could not be sent (${parts.join(" ") || "unknown error"}).`;
    console.warn(`[alert-mail] ${reason}`);
    return { sent: false, reason };
  }
}
