/**
 * Sets a person up the first time they sign in: gives them their platform role and status. The
 * very first account (and anyone already in a workspace) is active and gets a workspace of their
 * own as owner; a new person waits for an admin to approve them and gets no workspace until then.
 * Safe to run on every sign-in; it only fills in what is missing.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { initialAccess, ROLE_KEY, STATUS_KEY, storedStatus, WAITING_SINCE_KEY } from "./access";

export interface SignedInUser {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
}

/** The slice of Supabase's admin API this needs (injected so tests need no Supabase). */
export interface UserAdmin {
  countActiveAdmins(): Promise<number>;
  /** The person's app_metadata as stored right now (the token's copy can be older). */
  getAppMetadata(userId: string): Promise<Record<string, unknown>>;
  setAppMetadata(userId: string, appMetadata: Record<string, unknown>): Promise<void>;
  /** The email address of every active admin (who to tell about someone waiting). */
  activeAdminEmails(): Promise<string[]>;
}

function workspaceName(user: SignedInUser): string {
  const full = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
  const first = full.split(/\s+/)[0] || (user.email ?? "").split("@")[0] || "My";
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  return name === "My" ? "My workspace" : `${name}'s workspace`.slice(0, 80);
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
    await tx.insert(schema.workspaceMembers).values({ workspaceId: workspace.id, userId: user.id, role: "owner" });
    return true;
  });
}

/** What `ensureAccess` found or decided. */
export interface AccessOutcome {
  /** The person's status afterwards. */
  status: "active" | "waiting" | "disabled";
  /** True when it wrote something (the session must be re-issued). */
  changed: boolean;
  /** True only for the one call that moved a new person into waiting: the moment to tell the admins. */
  joinedWaiting: boolean;
}

/** Whether the person already belongs to any workspace (an account from before approval existed). */
async function hasMembership(userId: string): Promise<boolean> {
  const [row] = await db.select({ workspaceId: schema.workspaceMembers.workspaceId }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userId)).limit(1);
  return Boolean(row);
}

/**
 * Gives a first-time user their role and status; anyone who already has one is left exactly as they are.
 *  - the very first account ever: admin, active;
 *  - someone with no status who already belongs to a workspace (an account made before approval
 *    existed): ordinary user, active, so nobody loses access;
 *  - everyone else: ordinary user, waiting for an admin to approve them, with no workspace yet.
 * A per-person lock and a fresh read of their stored data mean two sign-ins at the same moment make
 * the change once, so `joinedWaiting` is true for exactly one of them.
 */
export async function ensureAccess(user: SignedInUser, admin: UserAdmin, alreadyMember = false): Promise<AccessOutcome> {
  const known = storedStatus(user.app_metadata);
  if (known) return { status: known, changed: false, joinedWaiting: false };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`access:${user.id}`}))`);
    const fresh = await admin.getAppMetadata(user.id);
    const now = storedStatus(fresh);
    if (now) return { status: now, changed: false, joinedWaiting: false };
    const first = alreadyMember ? { role: "user" as const, status: "active" as const } : initialAccess(await admin.countActiveAdmins());
    const meta = { ...fresh, [ROLE_KEY]: first.role, [STATUS_KEY]: first.status, ...(first.status === "waiting" ? { [WAITING_SINCE_KEY]: new Date().toISOString() } : {}) };
    await admin.setAppMetadata(user.id, meta);
    return { status: first.status, changed: true, joinedWaiting: first.status === "waiting" };
  });
}

/**
 * Full set-up. Returns whether the session must be re-issued (so the new role and status are
 * inside the token), whether the user is brand new to the app (just got their first workspace),
 * whether they are waiting for approval, and whether they only just started waiting.
 * Only an active person gets a workspace here; a waiting person gets theirs when an admin approves them.
 */
export async function provisionUser(
  user: SignedInUser,
  admin: UserAdmin,
): Promise<{ refreshSession: boolean; isNew: boolean; waiting: boolean; joinedWaiting: boolean }> {
  const access = await ensureAccess(user, admin, storedStatus(user.app_metadata) ? false : await hasMembership(user.id));
  const createdWorkspace = access.status === "active" ? await ensureWorkspace(user) : false;
  return { refreshSession: access.changed, isNew: createdWorkspace, waiting: access.status === "waiting", joinedWaiting: access.joinedWaiting };
}
