/**
 * Sets a person up the first time they sign in: gives them their platform role and status, and a
 * place to work. Everyone is active at once. Someone with an open invite (see lib/auth/invites.ts)
 * joins the inviting organization with the invited role and gets none of their own; everyone else gets an
 * organization of their own as its organization admin. Safe to run on every sign-in; it only fills in what is missing.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { initialAccess, ROLE_KEY, STATUS_KEY, storedStatus, WAITING_SINCE_KEY } from "./access";
import { acceptInvitesFor } from "./invites";

export interface SignedInUser {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
  /** Supabase's record of when the email address was confirmed; null/absent until it is. */
  email_confirmed_at?: string | null;
  /** The sign-in methods linked to the account ("google", "email"). */
  identities?: Array<{ provider: string }> | null;
}

/** The slice of Supabase's admin API this needs (injected so tests need no Supabase). */
export interface UserAdmin {
  countActiveSupport(): Promise<number>;
  /** The person's app_metadata as stored right now (the token's copy can be older). */
  getAppMetadata(userId: string): Promise<Record<string, unknown>>;
  setAppMetadata(userId: string, appMetadata: Record<string, unknown>): Promise<void>;
}

function workspaceName(user: SignedInUser): string {
  const full = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
  const first = full.split(/\s+/)[0] || (user.email ?? "").split("@")[0] || "My";
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  return name === "My" ? "My organization" : `${name}'s organization`.slice(0, 80);
}

/**
 * Makes sure the user belongs to a workspace, creating one (with them as owner) if they have
 * none. Returns true when it created one. A per-user lock stops two sign-ins at the same moment
 * from creating two.
 */
export async function ensureWorkspace(user: SignedInUser): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${user.id}))`);
    const [existing] = await tx
      .select({ workspaceId: schema.workspaceMembers.workspaceId })
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, user.id))
      .limit(1);
    if (existing) return false;
    const [workspace] = await tx.insert(schema.workspaces).values({ name: workspaceName(user) }).returning({ id: schema.workspaces.id });
    await tx.insert(schema.workspaceMembers).values({ workspaceId: workspace.id, userId: user.id, role: "organization_admin" });
    return true;
  });
}

/** What `ensureAccess` found or decided. */
export interface AccessOutcome {
  /** The person's status afterwards. */
  status: "active" | "disabled";
  /** True when it wrote something (the session must be re-issued). */
  changed: boolean;
}

/** Whether the person already belongs to any workspace (an account from before approval existed). */
export async function hasMembership(userId: string): Promise<boolean> {
  const [row] = await db.select({ workspaceId: schema.workspaceMembers.workspaceId }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userId)).limit(1);
  return Boolean(row);
}

/**
 * Gives a first-time user their role and status; anyone who already has one is left exactly as they are.
 *  - the very first account ever: Nekter Support, active;
 *  - everyone else (including someone with no status who already belongs to a workspace): ordinary
 *    user, active;
 *  - someone marked "waiting" (an account from the short time sign-ups waited for approval) is let in
 *    as a new sign-up: active, keeping the role they have, with the waiting marks cleared.
 * A per-person lock and a fresh read of their stored data mean two sign-ins at the same moment make
 * the change once.
 */
export async function ensureAccess(user: SignedInUser, admin: UserAdmin, alreadyMember = false): Promise<AccessOutcome> {
  const known = storedStatus(user.app_metadata);
  if (known && known !== "waiting") return { status: known, changed: false };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`access:${user.id}`}))`);
    const fresh = await admin.getAppMetadata(user.id);
    const now = storedStatus(fresh);
    if (now && now !== "waiting") return { status: now, changed: false };
    const first = alreadyMember ? { role: "user" as const, status: "active" as const } : initialAccess(await admin.countActiveSupport());
    const { [WAITING_SINCE_KEY]: _since, ce_admins_emailed_at: _emailed, ...rest } = fresh;
    void _since;
    void _emailed;
    const keptRole = fresh[ROLE_KEY] === "user" ? "user" : fresh[ROLE_KEY] === "admin" || fresh[ROLE_KEY] === "support" ? "support" : null;
    const role = now === "waiting" && keptRole ? keptRole : first.role;
    await admin.setAppMetadata(user.id, { ...rest, [ROLE_KEY]: role, [STATUS_KEY]: first.status });
    return { status: first.status, changed: true };
  });
}

/**
 * Full set-up. Returns whether the session must be re-issued (so the new role and status are
 * inside the token), whether the user is brand new to the app (just got their first workspace, so
 * they start at onboarding), and whether they joined a workspace by invitation (they never see onboarding).
 * Invites are accepted before a workspace is made: once they belong to the inviting workspace,
 * `ensureWorkspace` finds a membership and creates nothing.
 */
export async function provisionUser(user: SignedInUser, admin: UserAdmin): Promise<{ refreshSession: boolean; isNew: boolean; invited: boolean }> {
  const access = await ensureAccess(user, admin, storedStatus(user.app_metadata) ? false : await hasMembership(user.id));
  if (access.status !== "active") return { refreshSession: access.changed, isNew: false, invited: false };
  const accepted = await acceptInvitesFor(user);
  const createdWorkspace = await ensureWorkspace(user);
  return { refreshSession: access.changed, isNew: createdWorkspace, invited: accepted.length > 0 };
}
