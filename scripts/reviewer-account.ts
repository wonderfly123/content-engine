/**
 * Give an app reviewer's login an organization to work in, as a Brand admin.
 *
 * Usage: npx tsx scripts/reviewer-account.ts --email <email> --org "<organization name>" [--env <file>]
 *
 * The sign-in account must already exist (Supabase > Authentication > Users > Add user, with "Auto Confirm
 * User" ticked); this script never creates it and never sets or prints a password. Safe to run twice.
 * Run it BEFORE that account first signs in: an account with no organization and no invitation is turned
 * away, and removed if it is only a few minutes old.
 */
import { startCli } from "./lib/cli-env";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  startCli(argv);
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  const { parseReviewerArgs, grantReviewer } = await import("@/lib/auth/reviewer-account");
  const { findUserIdByEmail } = await import("@/lib/auth/user-lookup");
  const { ROLE_LABEL } = await import("@/lib/auth/roles");
  const { email, organizationName } = parseReviewerArgs(argv);

  const userId = await findUserIdByEmail(email);
  if (!userId) throw new Error(`No sign-in account exists for ${email}. Add it in Supabase (Authentication > Users > Add user) first. Nothing was changed.`);

  const grant = await grantReviewer(userId, organizationName);
  console.log(`Organization "${grant.organizationName}" ${grant.createdOrganization ? "created" : "already existed"} (id ${grant.workspaceId}).`);
  const did = grant.membership === "added" ? "Added" : grant.membership === "raised" ? "Raised" : "Left unchanged:";
  console.log(`${did} ${email} as ${ROLE_LABEL[grant.role]}.`);
  console.log(`Other members of this organization: ${grant.otherMembers}.`);
  if (grant.otherOrganizations.length) console.log(`This account also belongs to: ${grant.otherOrganizations.join(", ")}.`);
  if (grant.brandNames.length) {
    console.log(`Brands they can reach: ${grant.brandNames.join(", ")}.`);
    return;
  }
  console.log("They can reach no brand here yet, so there is nothing to connect or schedule, and a Brand admin cannot add one.");
  console.log(`Add one with: WORKSPACE_ID=${grant.workspaceId} npx tsx --env-file=.env.local scripts/seed-brand.ts <new-slug> "<brand name>"`);
}

main().then(() => process.exit(0)).catch((err) => { console.error((err as Error).message); process.exit(1); });
