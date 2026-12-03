/**
 * The invitation email: tells someone they were invited to a workspace and how to join. Plain text,
 * no tracking, and no token in the link: the person signs in with Google using the invited address
 * and that verified email is the key (lib/auth/invites.ts).
 *
 * `sendInviteEmail` never throws. When mail is not configured it says so (`{ sent: false, reason }`),
 * and the caller still has the invite saved and `signInLink` to pass on by hand.
 */
import { sendAlertEmail, type AlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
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
  workspaceName: string;
}

/** The email for one invitation. */
export function inviteEmail(input: InviteMailInput): AlertEmail {
  const inviter = oneLine(input.inviter) || "Someone";
  const workspace = oneLine(input.workspaceName) || "a workspace";
  const email = oneLine(input.email, 320);
  return {
    to: [email],
    subject: `${inviter} invited you to ${workspace} on ${SITE.productName}`,
    lines: [
      `${inviter} invited you to join ${workspace} on ${SITE.productName}.`,
      "",
      `Sign in with Google using this address (${email}):`,
      SIGN_IN_LINK,
      "",
      "This invitation only works for that Google account.",
    ],
  };
}

/** Sends one invitation. Returns whether it went, and if not, why (the invite is saved either way). */
export async function sendInviteEmail(input: InviteMailInput, send: SendMail = sendAlertEmail): Promise<AlertResult> {
  try {
    return await send(inviteEmail(input));
  } catch (err) {
    return { sent: false, reason: `The email could not be sent (${(err as Error).message}).` };
  }
}
