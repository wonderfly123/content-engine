/**
 * Sends one test alert email to ALERT_EMAIL_TO, to check the SMTP settings.
 *   npx tsx --env-file=.env.local scripts/send-test-alert.ts
 * Prints whether it was sent and, if not, why (never any setting's value).
 */
import { sendAlertEmail } from "@/lib/mail/alert-mail";

sendAlertEmail({ subject: "[Nekter] Test alert email", lines: ["If you can read this, error emails from Nekter work.", "Sent by scripts/send-test-alert.ts."], link: "/assets" })
  .then((r) => {
    console.log(r.sent ? "Sent." : `Not sent: ${r.reason}`);
    process.exit(r.sent ? 0 : 1);
  })
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
