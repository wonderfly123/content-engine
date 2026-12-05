/**
 * Invitations to a workspace, for people who have not signed in yet (Settings > People).
 *
 * An owner invites an email address and picks brands. If that person already has an account the
 * route adds them straight away (lib/auth/members.ts) and no invite is made. Otherwise an invite row
 * is saved, an email goes out (lib/mail/invite-mail.ts), and when someone signs in with that address
 * and a VERIFIED email, `acceptInvitesFor` (called from provisionUser, before a workspace of their
 * own would be made) puts them in the inviting workspace as staff with the invite's brands.
 * The verified email is the only key: the link in the email carries no token.
 *
 * Rules, enforced here:
 *  - an invite belongs to the owner's own workspace (callers pass the workspace from `requireOrganizationAdmin`);
 *  - brand ids are checked with `checkBrandIds`; inviting an open email again updates its brands;
 *  - at most 50 open invites per workspace; no inviting yourself or someone already in;
 *  - an email goes out at most once a minute per invite;
 *  - an unverified email never accepts an invite, and an invite to a disabled workspace is ignored.
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ALREADY_MEMBER, checkBrandIds, insertStaff, lockWorkspace, MemberError } from "./members";
import { AccessError } from "./workspace";

const { workspaceInvites, workspaces, brands } = schema;

export const MAX_OPEN_INVITES = 50;
export const RESEND_WAIT_MS = 60_000;
export const TOO_MANY_INVITES = `A workspace can have ${MAX_OPEN_INVITES} invitations waiting at once. Cancel one first.`;
export const OWN_EMAIL = "That's your own email address.";
export const RESEND_TOO_SOON = "That invitation was just sent. Try again in a minute.";

export interface InviteRow {
  id: string;
  email: string;
  /** null means every brand. */
  brandIds: string[] | null;
  invitedBy: string;
  createdAt: Date;
  lastSentAt: Date;
}

const invitePick = {
  id: workspaceInvites.id,
  email: workspaceInvites.email,
  brandIds: workspaceInvites.brandIds,
  invitedBy: workspaceInvites.invitedBy,
  createdAt: workspaceInvites.createdAt,
  lastSentAt: workspaceInvites.lastSentAt,
};

const openInvite = () => and(isNull(workspaceInvites.acceptedAt), isNull(workspaceInvites.revokedAt));

/** An email as stored and compared: trimmed and lowercased. */
export const normalizeEmail = (email: string | null | undefined): string => (email ?? "").trim().toLowerCase();

export interface CreateInviteInput {
  workspaceId: string;
  inviter: { id: string; email: string };
  email: string;
  /** null: every brand. */
  brandIds: string[] | null;
  /** When the caller already looked the email up and found an account: that user id. */
  existingUserId?: string | null;
}

export interface CreateInviteResult {
  invite: InviteRow;
  /** True when this updated an invite that was already open (it counts as a resend). */
  resent: boolean;
  /** False when an email for this invite already went out less than a minute ago. */
  sendEmail: boolean;
}

/**
 * Saves an invite for an email that has no account. Inviting an email that is already open updates
 * its brands and counts as a resend (the email is skipped only if one went out under a minute ago).
 */
export async function createInvite(input: CreateInviteInput, now: Date = new Date()): Promise<CreateInviteResult> {
  const email = normalizeEmail(input.email);
  if (email === normalizeEmail(input.inviter.email)) throw new MemberError(400, OWN_EMAIL);
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const [workspace] = await tx.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, input.workspaceId)).limit(1);
    if (!workspace) throw new AccessError(404, "Not found.");
    if (workspace.status !== "active") throw new MemberError(400, "That workspace is disabled.");
    const ids = await checkBrandIds(input.workspaceId, input.brandIds, tx);
    if (input.existingUserId) {
      const [member] = await tx
        .select({ userId: schema.workspaceMembers.userId })
        .from(schema.workspaceMembers)
        .where(and(eq(schema.workspaceMembers.workspaceId, input.workspaceId), eq(schema.workspaceMembers.userId, input.existingUserId)))
        .limit(1);
      if (member) throw new MemberError(409, ALREADY_MEMBER);
    }
    const [open] = await tx
      .select(invitePick)
      .from(workspaceInvites)
      .where(and(eq(workspaceInvites.workspaceId, input.workspaceId), eq(workspaceInvites.email, email), openInvite()))
      .limit(1);
    if (open) {
      const sendEmail = now.getTime() - open.lastSentAt.getTime() >= RESEND_WAIT_MS;
      const [row] = await tx
        .update(workspaceInvites)
        .set({ brandIds: ids, invitedBy: input.inviter.id, ...(sendEmail ? { lastSentAt: now } : {}) })
        .where(eq(workspaceInvites.id, open.id))
        .returning(invitePick);
      return { invite: row, resent: true, sendEmail };
    }
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(workspaceInvites)
      .where(and(eq(workspaceInvites.workspaceId, input.workspaceId), openInvite()));
    if (n >= MAX_OPEN_INVITES) throw new MemberError(409, TOO_MANY_INVITES);
    const [row] = await tx
      .insert(workspaceInvites)
      .values({ workspaceId: input.workspaceId, email, brandIds: ids, invitedBy: input.inviter.id, createdAt: now, lastSentAt: now })
      .returning(invitePick);
    return { invite: row, resent: false, sendEmail: true };
  });
}

/** The workspace's invitations that nobody has accepted or cancelled, newest first. */
export async function listOpenInvites(workspaceId: string): Promise<InviteRow[]> {
  return db
    .select(invitePick)
    .from(workspaceInvites)
    .where(and(eq(workspaceInvites.workspaceId, workspaceId), openInvite()))
    .orderBy(desc(workspaceInvites.createdAt));
}

/** Cancels an open invite of this workspace (404 when there is none, so a stranger's id looks the same). */
export async function revokeInvite(workspaceId: string, inviteId: string, now: Date = new Date()): Promise<void> {
  const rows = await db
    .update(workspaceInvites)
    .set({ revokedAt: now })
    .where(and(eq(workspaceInvites.id, inviteId), eq(workspaceInvites.workspaceId, workspaceId), openInvite()))
    .returning({ id: workspaceInvites.id });
  if (rows.length === 0) throw new AccessError(404, "Not found.");
}

/** Marks an open invite as sent now, at most once a minute (429 otherwise), and returns it for the email. */
export async function resendInvite(workspaceId: string, inviteId: string, now: Date = new Date()): Promise<InviteRow> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const [open] = await tx
      .select(invitePick)
      .from(workspaceInvites)
      .where(and(eq(workspaceInvites.id, inviteId), eq(workspaceInvites.workspaceId, workspaceId), openInvite()))
      .limit(1);
    if (!open) throw new AccessError(404, "Not found.");
    if (now.getTime() - open.lastSentAt.getTime() < RESEND_WAIT_MS) throw new MemberError(429, RESEND_TOO_SOON);
    const [row] = await tx.update(workspaceInvites).set({ lastSentAt: now }).where(eq(workspaceInvites.id, inviteId)).returning(invitePick);
    return row;
  });
}

/** What `acceptInvitesFor` needs to know about the person who just signed in. */
export interface InvitedUser {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  identities?: Array<{ provider: string }> | null;
}

/**
 * Whether the address was proved to belong to this person: Supabase has confirmed the email
 * (`email_confirmed_at`), or they signed in with Google (Google only returns verified addresses).
 * An email and password sign-up that has not clicked its confirmation link is not verified.
 */
export function isEmailVerified(user: InvitedUser): boolean {
  if (user.email_confirmed_at) return true;
  return (user.identities ?? []).some((i) => i.provider === "google");
}

/**
 * Puts a person who has just signed in into every workspace that invited their (verified) email,
 * as staff with the invited brands, and marks those invites accepted. Returns the workspaces joined.
 *
 *  - Retry-safe: already a member is fine, and an accepted invite is never used twice.
 *  - Race-safe: a per-person lock (like ensureAccess's) means two sign-ins at once accept once.
 *  - A brand deleted since the invite is skipped. If none of the invited brands remain, the person is
 *    still added with an empty brand list: a member who reaches no brand until an owner gives them some.
 *  - An invite to a disabled workspace is ignored (it stays open).
 */
export async function acceptInvitesFor(user: InvitedUser): Promise<Array<{ workspaceId: string }>> {
  const email = normalizeEmail(user.email);
  if (!email || !isEmailVerified(user)) return [];
  // Most sign-ins have no invite: look first, without taking a lock.
  const [any] = await db.select({ id: workspaceInvites.id }).from(workspaceInvites).where(and(eq(workspaceInvites.email, email), openInvite())).limit(1);
  if (!any) return [];
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invites:${user.id}`}))`);
    const open = await tx
      .select({ id: workspaceInvites.id, workspaceId: workspaceInvites.workspaceId, brandIds: workspaceInvites.brandIds })
      .from(workspaceInvites)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
      .where(and(eq(workspaceInvites.email, email), openInvite(), eq(workspaces.status, "active")))
      .orderBy(asc(workspaceInvites.createdAt));
    const joined: Array<{ workspaceId: string }> = [];
    for (const invite of open) {
      await lockWorkspace(tx, invite.workspaceId);
      let ids: string[] | null = null;
      if (invite.brandIds) {
        const alive = await tx
          .select({ id: brands.id })
          .from(brands)
          .where(and(eq(brands.workspaceId, invite.workspaceId), inArray(brands.id, invite.brandIds)));
        const keep = new Set(alive.map((b) => b.id));
        ids = invite.brandIds.filter((id) => keep.has(id));
      }
      try {
        await insertStaff(tx, invite.workspaceId, user.id, ids);
      } catch (err) {
        if (!(err instanceof MemberError && err.message === ALREADY_MEMBER)) throw err;
      }
      await tx.update(workspaceInvites).set({ acceptedAt: new Date(), acceptedBy: user.id }).where(eq(workspaceInvites.id, invite.id));
      joined.push({ workspaceId: invite.workspaceId });
    }
    return joined;
  });
}
