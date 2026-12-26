/**
 * Sends the three branded emails (invitation, on the list, approved) with sample values, to check how they look.
 *   npx tsx --env-file=.env.local scripts/send-test-emails.ts --to you@example.com
 * Refuses to run without --to. Prints whether each was sent and, if not, why (never any setting's value).
 */
import { z } from "zod";
import { sendApprovedEmail, sendRequestReceivedEmail } from "@/lib/mail/access-mail";
import { sendInviteEmail } from "@/lib/mail/invite-mail";

async function main(): Promise<boolean> {
  const at = process.argv.indexOf("--to");
  const to = z.string().email().safeParse(at === -1 ? undefined : process.argv[at + 1]);
  if (!to.success) throw new Error("Usage: scripts/send-test-emails.ts --to <email address>");
  const email = to.data;
  const results = {
    invitation: await sendInviteEmail({ email, inviter: "Jordan", workspaceName: "Sample Organization", role: "editor" }),
    "on the list": await sendRequestReceivedEmail({ email, name: "Jordan" }),
    approved: await sendApprovedEmail({ email }),
  };
  for (const [name, r] of Object.entries(results)) console.log(`${name}: ${r.sent ? "sent" : `not sent: ${r.reason}`}`);
  return Object.values(results).every((r) => r.sent);
}

main()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
