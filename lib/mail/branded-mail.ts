/**
 * The Nekter look for every email sent to someone outside the team: logo, title, paragraphs, an optional
 * button and note, with a plain-text copy. Pure: it builds strings and sends nothing. Inline styles and tables only,
 * because inboxes drop style sheets. Every piece of text passed in is HTML-escaped here.
 */
import { escapeHtml } from "@/lib/mail/alert-mail";
import { SITE } from "@/lib/site";

export interface BrandedMailInput {
  subject: string;
  title: string;
  paragraphs: string[];
  /** `href` must start with https://. */
  button?: { label: string; href: string };
  note?: string;
}

export interface BrandedMail {
  subject: string;
  text: string;
  html: string;
}

const LOGO_URL = `https://${SITE.appHost}/brand/nekter-icon-1024.png`;
const SITE_URL = `https://${SITE.siteHost}`;

/** One email in the Nekter design. Throws on a button link that is not https. */
export function brandedMail(input: BrandedMailInput): BrandedMail {
  const { subject, title, paragraphs, button, note } = input;
  if (button && !button.href.startsWith("https://")) throw new Error("A button link must start with https://");

  const body = paragraphs
    .map((p, i) => `<p style="font-size:15px;line-height:23px;color:#4b5563;margin:0 0 ${i === paragraphs.length - 1 ? "24px" : "12px"}">${escapeHtml(p)}</p>`)
    .join("");
  const link = button
    ? `<a href="${escapeHtml(button.href)}" style="display:inline-block;background:#f26a1b;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:9px">${escapeHtml(button.label)}</a>`
    : "";
  const foot = note ? `<p style="font-size:13px;line-height:20px;color:#9ca3af;margin:28px 0 0">${escapeHtml(note)}</p>` : "";

  // The logo's alt is empty so an inbox preview does not read the name twice.
  const html =
    `<div style="background:#f6f5f2;padding:36px 16px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">` +
    `<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:14px;border:1px solid #e7e5e4"><tr><td style="padding:36px 36px 32px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td><img src="${LOGO_URL}" width="36" height="36" alt="" style="display:block;border-radius:9px"></td><td style="padding-left:10px;font-size:19px;font-weight:700;color:#111827">${escapeHtml(SITE.productName)}</td></tr></table>` +
    `<h1 style="font-size:22px;line-height:28px;color:#111827;margin:28px 0 8px">${escapeHtml(title)}</h1>` +
    body +
    link +
    foot +
    `</td></tr></table>` +
    `<p style="text-align:center;font-size:12px;color:#a8a29e;margin:18px 0 0">${escapeHtml(SITE.productName)} &middot; Quality content at scale &middot; <a href="${SITE_URL}" style="color:#a8a29e">${SITE.siteHost}</a></p>` +
    `</div>`;

  const text = [title, ...paragraphs, ...(button ? [`${button.label}: ${button.href}`] : []), ...(note ? [note] : [])].join("\n\n");
  return { subject, text, html };
}
