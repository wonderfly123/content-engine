/**
 * What the invite routes share (Settings > Team): send the invitation email and report the outcome in the shape the
 * Settings > Team page reads. Never throws; the invite is already saved when this runs.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { SIGN_IN_LINK, sendInviteEmail, type InviteMailInput } from "@/lib/mail/invite-mail";

export interface InviteSendOutcome {
  /** Whether the email went out. */
  emailSent: boolean;
  /** Why it did not (only when `emailSent` is false). */
  emailProblem?: string;
  /** The page to sign in on, for the admin to pass on when the email did not go. */
  signInLink: string;
}

export async function workspaceNameOf(workspaceId: string): Promise<string> {
  const [row] = await db.select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).limit(1);
  return row?.name ?? "an organization";
}

export async function sendWorkspaceInvite(email: string, input: Omit<InviteMailInput, "email">): Promise<InviteSendOutcome> {
  const result = await sendInviteEmail({ ...input, email });
  return result.sent ? { emailSent: true, signInLink: SIGN_IN_LINK } : { emailSent: false, emailProblem: result.reason, signInLink: SIGN_IN_LINK };
}
