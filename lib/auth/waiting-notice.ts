/**
 * Tells the admins that someone new is waiting for approval: one email to each active admin, sent
 * once per person. "Once" is recorded on the person themselves (`ce_admins_emailed_at` in their
 * app_metadata), and the caller only runs this for the one sign-in that moved them into waiting.
 *
 * It never throws and never blocks sign-up: when mail is not configured, or an admin's mailbox
 * refuses, it logs one line and carries on (the person still shows up, with a count, in Admin > People).
 */
import { sendAlertEmail, type AlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
import { SITE } from "@/lib/site";
import { ADMINS_EMAILED_KEY } from "./access";
import type { SignedInUser, UserAdmin } from "./provision";

/** The sender, injected so tests can fake the mailer. */
export type SendMail = (mail: AlertEmail) => Promise<AlertResult>;

/** Plain, single-line text from something a person typed about themselves (their name goes into a subject line). */
function oneLine(value: unknown, max = 80): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function displayName(user: SignedInUser): string {
  return oneLine(user.user_metadata?.full_name) || oneLine(user.user_metadata?.name);
}

/** How they signed in, when Supabase says. */
function signInMethod(user: SignedInUser): string | null {
  const provider = oneLine(user.app_metadata?.provider, 40).toLowerCase();
  if (!provider) return null;
  if (provider === "email") return "Email and password";
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** Where the admins approve people. */
export const PEOPLE_LINK = `https://${SITE.appHost}/admin/people`;

/** The email for one waiting person, addressed to one admin. */
export function waitingEmail(user: SignedInUser, to: string): AlertEmail {
  const email = oneLine(user.email, 200) || "(no email)";
  const name = displayName(user);
  const method = signInMethod(user);
  return {
    to: [to],
    subject: `${name || email} is waiting for approval on ${SITE.productName}`,
    lines: [
      `${name || email} signed up and is waiting for approval.`,
      "",
      ...(name ? [`Name: ${name}`] : []),
      `Email: ${email}`,
      ...(method ? [`Signed in with: ${method}`] : []),
      "",
      "Approve or decline them here:",
    ],
    link: PEOPLE_LINK,
  };
}

/** Emails every active admin about this person, then records that it was done. Returns how many mails went. */
export async function notifyAdminsOfWaiting(user: SignedInUser, admin: UserAdmin, send: SendMail = sendAlertEmail): Promise<number> {
  try {
    const admins = [...new Set((await admin.activeAdminEmails()).map((a) => a.trim()).filter(Boolean))];
    if (admins.length === 0) {
      console.warn("[waiting-notice] no active admin to tell about a new sign-up.");
      return 0;
    }
    let sent = 0;
    let firstProblem: string | null = null;
    for (const to of admins) {
      const result = await send(waitingEmail(user, to));
      if (result.sent) sent++;
      else firstProblem ??= result.reason;
    }
    if (firstProblem) console.warn(`[waiting-notice] ${sent} of ${admins.length} admins told: ${firstProblem}`);
    // Recorded only when at least one admin was told, so a mailbox that was down is not remembered as "done".
    if (sent > 0) {
      const current = await admin.getAppMetadata(user.id);
      await admin.setAppMetadata(user.id, { ...current, [ADMINS_EMAILED_KEY]: new Date().toISOString() });
    }
    return sent;
  } catch (err) {
    console.warn("[waiting-notice] could not tell the admins:", (err as Error).message);
    return 0;
  }
}
