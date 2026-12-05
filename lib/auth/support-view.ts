/**
 * "View as an organization": a Nekter Support person opens one organization to look at it, read-only, for up to
 * an hour, and every view is logged (`support_views`).
 *
 * The active view lives in the database, not in a cookie, so there is nothing for the browser to forge or copy.
 * `activeView` is the one question the rest of the app asks (lib/auth/workspace.ts and its neighbours): it
 * answers an organization id only when ALL of these hold, and null otherwise:
 *   - the caller's platform role is `support` and their status is `active` (an ordinary person, or a Support
 *     person who was demoted, gets null here WITHOUT any database query, even if a row exists for their id);
 *   - the call is not a connector token (`clientId` set): a connector token never gets a view;
 *   - a row for their user id has no `ended_at` and started less than 60 minutes ago.
 * While a view is active the caller acts as a Viewer of that organization with every brand, and nothing else
 * (workspace.ts then ignores their own memberships), so what they see is exactly that organization and the
 * central Viewer rule refuses every write.
 */
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Access } from "@/lib/auth/access";
import { db, schema } from "@/lib/db";

const { supportViews, workspaces } = schema;

/** How long a view lasts from the moment it starts. */
export const VIEW_MINUTES = 60;
const VIEW_MS = VIEW_MINUTES * 60_000;

export interface SupportViewRow {
  id: string;
  supportUserId: string;
  workspaceId: string;
  startedAt: Date;
  endedAt: Date | null;
}

/** Only an active Nekter Support caller, signed in as themself (not a connector token), can have a view. */
function mayView(access: Pick<Access, "role" | "status" | "clientId">): boolean {
  return access.role === "support" && access.status === "active" && !access.clientId;
}

/** The open, unexpired view of this person (the newest one), or null. No other check: callers check `mayView` first. */
async function openView(userId: string): Promise<SupportViewRow | null> {
  const since = new Date(Date.now() - VIEW_MS);
  const [row] = await db
    .select()
    .from(supportViews)
    .where(and(eq(supportViews.supportUserId, userId), isNull(supportViews.endedAt), gt(supportViews.startedAt, since)))
    .orderBy(desc(supportViews.startedAt))
    .limit(1);
  return row ?? null;
}

/** The organization this caller is viewing right now, or null (see the file comment for exactly when). */
export async function activeView(access: Pick<Access, "userId" | "role" | "status" | "clientId">): Promise<string | null> {
  if (!mayView(access)) return null;
  return (await openView(access.userId))?.workspaceId ?? null;
}

export interface ViewState {
  workspaceId: string;
  organization: string;
  startedAt: Date;
  minutesLeft: number;
}

/** The active view with the organization's name and the minutes left, for the banner and GET /api/support/view. */
export async function currentView(access: Pick<Access, "userId" | "role" | "status" | "clientId">): Promise<ViewState | null> {
  if (!mayView(access)) return null;
  const view = await openView(access.userId);
  if (!view) return null;
  const [org] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, view.workspaceId)).limit(1);
  const left = Math.ceil((view.startedAt.getTime() + VIEW_MS - Date.now()) / 60_000);
  return { workspaceId: view.workspaceId, organization: org?.name ?? "", startedAt: view.startedAt, minutesLeft: Math.max(0, left) };
}

/** Thrown when the organization to view does not exist. */
export class ViewNotFoundError extends Error {
  constructor() {
    super("Not found.");
    this.name = "ViewNotFoundError";
  }
}

/**
 * Starts a view: ends any open view of this person, writes a new row, returns it. A disabled organization can be
 * viewed. Callers must have checked that the person is Nekter Support (the routes use requireSupport).
 */
export async function startView(supportUserId: string, workspaceId: string): Promise<SupportViewRow> {
  const [org] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!org) throw new ViewNotFoundError();
  return db.transaction(async (tx) => {
    await tx.update(supportViews).set({ endedAt: new Date() }).where(and(eq(supportViews.supportUserId, supportUserId), isNull(supportViews.endedAt)));
    const [row] = await tx.insert(supportViews).values({ supportUserId, workspaceId }).returning();
    return row;
  });
}

/** Ends this person's open view (if any). */
export async function endView(supportUserId: string): Promise<void> {
  await db.update(supportViews).set({ endedAt: new Date() }).where(and(eq(supportViews.supportUserId, supportUserId), isNull(supportViews.endedAt)));
}

export interface ViewLogRow extends SupportViewRow {
  organization: string;
}

/** The log, newest first. */
export async function listViews(limit = 200): Promise<ViewLogRow[]> {
  const rows = await db
    .select({
      id: supportViews.id,
      supportUserId: supportViews.supportUserId,
      workspaceId: supportViews.workspaceId,
      startedAt: supportViews.startedAt,
      endedAt: supportViews.endedAt,
      organization: workspaces.name,
    })
    .from(supportViews)
    .innerJoin(workspaces, eq(workspaces.id, supportViews.workspaceId))
    .orderBy(desc(supportViews.startedAt))
    .limit(Math.min(Math.max(1, Math.floor(limit)), 500));
  return rows;
}
