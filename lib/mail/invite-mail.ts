/**
 * The invitation email: tells someone they were invited to an organization, in which role, and how to join. In the Nekter
 * design with a plain-text copy, no tracking, and no token in the link: the person signs in with Google, or with an email
 * and password, using the invited address, and that verified email is the key (lib/auth/invites.ts).
 *
 * `sendInviteEmail` never throws. When mail is not configured it says so (`{ sent: false, reason }`),
 * and the caller still has the invite saved and `signInLink` to pass on by hand.
 */
import { sendAlertEmail, type AlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
import { brandedMail } from "@/lib/mail/branded-mail";
import { ROLE_DESCRIPTION, ROLE_LABEL, type OrganizationRole } from "@/lib/auth/roles";
import { SITE } from "@/lib/site";

/** The sender, injected so tests can fake the mailer. */
export type SendMail = (mail: AlertEmail) => Promise<AlertResult>;

/** Where the person signs in. */
export const SIGN_IN_LINK = `https://${SITE.appHost}/login`;

/** Plain, single-line text from something a person typed about themselves (it goes into a subject line). */
export function oneLine(value: unknown, max = 80): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export interface InviteMailInput {
  /** The invited address. */
  email: string;
  /** The inviter's name, or their email when they have no name. */
  inviter: string;
  /** The organization's name. */
  workspaceName: string;
  /** The role they join with. */
  role: OrganizationRole;
}

/** The email for one invitation. */
export function inviteEmail(input: InviteMailInput): AlertEmail {
  const inviter = oneLine(input.inviter) || "Someone";
  const organization = oneLine(input.workspaceName) || "an organization";
  const label = ROLE_LABEL[input.role];
  const article = /^[aeiou]/i.test(label) ? "an" : "a";
  const email = oneLine(input.email, 320);
  const mail = brandedMail({
    subject: `${inviter} invited you to ${organization} on ${SITE.productName}`,
    title: `You're invited to ${organization}`,
    paragraphs: [`${inviter} invited you to join ${organization} on ${SITE.productName} as ${article} ${label}.`, `${label}: ${ROLE_DESCRIPTION[input.role]}`],
    button: { label: "Accept invitation", href: SIGN_IN_LINK },
    note: `Sign in with Google or with an email and password, using this address (${email}). The invitation only works for that address.`,
  });
  return { to: [email], subject: mail.subject, lines: mail.text.split("\n"), text: mail.text, html: mail.html };
}

/** Sends one invitation. Returns whether it went, and if not, why (the invite is saved either way). */
export async function sendInviteEmail(input: InviteMailInput, send: SendMail = sendAlertEmail): Promise<AlertResult> {
  try {
    return await send(inviteEmail(input));
  } catch (err) {
    return { sent: false, reason: `The email could not be sent (${(err as Error).message}).` };
  }
}
