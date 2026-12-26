/**
 * The access-list emails: "You're on the list" when an address is first listed, and "You're in" when Nekter
 * Support approves it (lib/auth/access-requests.ts). Declining sends nothing.
 *
 * The senders never throw. When mail is not configured they say so (`{ sent: false, reason }`), and the request or
 * the approval is saved either way.
 */
import { sendAlertEmail, type AlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
import { brandedMail, type BrandedMail } from "@/lib/mail/branded-mail";
import { oneLine, SIGN_IN_LINK, type SendMail } from "@/lib/mail/invite-mail";
import { SITE } from "@/lib/site";

export interface RequestReceivedInput {
  email: string;
  /** The name saved with the request; only its first word is used. */
  name?: string | null;
}

export interface ApprovedInput {
  email: string;
}

const toMail = (to: string, mail: BrandedMail): AlertEmail => ({ to: [to], subject: mail.subject, lines: mail.text.split("\n"), text: mail.text, html: mail.html });

export function requestReceivedEmail(input: RequestReceivedInput): AlertEmail {
  const email = oneLine(input.email, 320);
  const firstName = oneLine(input.name, 200).split(" ")[0].slice(0, 40);
  const confirmation = "This is your confirmation: your spot is saved.";
  return toMail(
    email,
    brandedMail({
      subject: `You're on the ${SITE.productName} list`,
      title: "You're on the list",
      paragraphs: [
        firstName ? `Hi ${firstName}, thanks for asking to join ${SITE.productName}. ${confirmation}` : `Thanks for asking to join ${SITE.productName}. ${confirmation}`,
        `We're opening the beta a few people at a time so everyone gets a good start. We'll email you at ${email} the moment it's your turn.`,
      ],
      note: "Nothing else to do for now. If you didn't ask to join, you can ignore this email.",
    }),
  );
}

export function approvedEmail(input: ApprovedInput): AlertEmail {
  const email = oneLine(input.email, 320);
  return toMail(
    email,
    brandedMail({
      subject: `You're in. Welcome to ${SITE.productName}`,
      title: "You're in",
      paragraphs: [`Your spot on ${SITE.productName} is open. Sign in with Google, or create a password, using ${email}.`],
      button: { label: `Open ${SITE.productName}`, href: SIGN_IN_LINK },
      note: "Sign in with this address so we can match your spot.",
    }),
  );
}

async function deliver(build: () => AlertEmail, send: SendMail): Promise<AlertResult> {
  try {
    return await send(build());
  } catch (err) {
    return { sent: false, reason: `The email could not be sent (${(err as Error).message}).` };
  }
}

export const sendRequestReceivedEmail = (input: RequestReceivedInput, send: SendMail = sendAlertEmail): Promise<AlertResult> => deliver(() => requestReceivedEmail(input), send);

export const sendApprovedEmail = (input: ApprovedInput, send: SendMail = sendAlertEmail): Promise<AlertResult> => deliver(() => approvedEmail(input), send);
