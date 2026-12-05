/**
 * People in a workspace (Settings > People): their role and which brands they reach.
 *
 * Built beside lib/auth/workspace.ts: the routes (app/api/workspace/members) call `requireOrganizationAdmin`
 * first and pass its workspace here, so everything below acts inside the owner's own workspace.
 *
 * Rules, enforced here so no route can skip them:
 *  - a brand list only names brands of this workspace (anything else answers 404, like a stranger's);
 *  - an owner always reaches every brand (their list is null);
 *  - a workspace always keeps at least one owner;
 *  - when someone loses a brand (or leaves), their phone stops texting for it.
 */
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { WorkspaceRole } from "@/lib/db/enums";
import { normalizeRole, type OrganizationRole } from "./roles";
import { AccessError } from "./workspace";

const { brands, memberPhoneBrands, workspaceMembers } = schema;

/** A refused change: `status` is the HTTP answer, `message` is shown as it is. */
export class MemberError extends Error {
  constructor(
    public readonly status: 400 | 409 | 422 | 429,
    message: string,
  ) {
    super(message);
    this.name = "MemberError";
  }
}

export interface MemberRow {
  userId: string;
  /** Old owner / staff rows are already translated to the four roles. */
  role: OrganizationRole;
  /** null means every brand. */
  brandIds: string[] | null;
  createdAt: Date;
}

/** Stored values that mean organization admin: the new one and the old "owner". */
const ADMIN_ROW_VALUES: WorkspaceRole[] = ["organization_admin", "owner"];

export const LAST_OWNER = "A workspace needs at least one owner.";
export const OWNER_SEES_ALL = "An owner always sees every brand.";
export const ALREADY_MEMBER = "They're already in this workspace.";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** One change at a time per workspace, so two owners can never both leave at once. */
export async function lockWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`members:${workspaceId}`}))`);
}

export async function listMembers(workspaceId: string): Promise<MemberRow[]> {
  const rows = await db
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(workspaceMembers.createdAt));
  return rows.map((r) => ({ ...r, role: normalizeRole(r.role) }));
}

/** The workspace's brands that can be handed out (not archived), for the brand picker. */
export async function workspaceBrands(workspaceId: string): Promise<Array<{ id: string; name: string }>> {
  return db
    .select({ id: brands.id, name: brands.name })
    .from(brands)
    .where(and(eq(brands.workspaceId, workspaceId), sql`${brands.status} <> 'archived'`))
    .orderBy(asc(brands.name));
}

/**
 * A brand list made safe: null stays null (every brand); otherwise duplicates go, it must not be
 * empty, and every id must be a brand of this workspace (else 404, the same as a stranger's brand).
 */
export async function checkBrandIds(workspaceId: string, brandIds: string[] | null, exec: Pick<typeof db, "select"> = db): Promise<string[] | null> {
  if (brandIds === null) return null;
  const ids = [...new Set(brandIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) throw new MemberError(400, "Pick at least one brand, or All brands.");
  const found = await exec
    .select({ id: brands.id })
    .from(brands)
    .where(and(eq(brands.workspaceId, workspaceId), inArray(brands.id, ids)));
  if (found.length !== ids.length) throw new AccessError(404, "Not found.");
  return ids;
}

/** Phone links for brands of this workspace that the person no longer reaches (all of them when `keep` is null). */
async function dropPhoneLinks(tx: Tx, workspaceId: string, userId: string, keep: string[] | null): Promise<void> {
  const inWorkspace = tx.select({ id: brands.id }).from(brands).where(eq(brands.workspaceId, workspaceId));
  await tx
    .delete(memberPhoneBrands)
    .where(and(eq(memberPhoneBrands.userId, userId), inArray(memberPhoneBrands.brandId, inWorkspace), ...(keep && keep.length ? [notInArray(memberPhoneBrands.brandId, keep)] : [])));
}

async function memberOf(tx: Tx, workspaceId: string, userId: string): Promise<MemberRow> {
  const [row] = await tx
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  if (!row) throw new AccessError(404, "Not found.");
  return { ...row, role: normalizeRole(row.role) };
}

/**
 * Adds someone as staff inside an open transaction that already holds the workspace lock. `ids` are
 * brand ids already known to be valid (or null: every brand). An empty list is allowed here: the
 * person is a member who reaches no brand until an owner gives them some (see invites.ts).
 */
export async function insertStaff(tx: Tx, workspaceId: string, userId: string, ids: string[] | null): Promise<MemberRow> {
  const [existing] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  if (existing) throw new MemberError(409, ALREADY_MEMBER);
  const [row] = await tx
    .insert(workspaceMembers)
    .values({ workspaceId, userId, role: "editor", brandIds: ids })
    .returning({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt });
  return { ...row, role: normalizeRole(row.role) };
}

/** Adds someone who has signed in before as staff, limited to `brandIds` (null: every brand). */
export async function addMember(workspaceId: string, userId: string, brandIds: string[] | null): Promise<MemberRow> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const ids = await checkBrandIds(workspaceId, brandIds, tx);
    return insertStaff(tx, workspaceId, userId, ids);
  });
}

/** Changes which brands a member reaches. An owner can only have every brand. */
export async function setMemberBrands(workspaceId: string, userId: string, brandIds: string[] | null): Promise<MemberRow> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const member = await memberOf(tx, workspaceId, userId);
    const ids = await checkBrandIds(workspaceId, brandIds, tx);
    if (member.role === "organization_admin" && ids !== null) throw new MemberError(400, OWNER_SEES_ALL);
    const [row] = await tx
      .update(workspaceMembers)
      .set({ brandIds: ids })
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .returning({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt });
    if (ids !== null) await dropPhoneLinks(tx, workspaceId, userId, ids);
    return { ...row, role: normalizeRole(row.role) };
  });
}

/** Takes someone out of the workspace. The last owner cannot be removed (not even by themselves). */
export async function removeMember(workspaceId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const member = await memberOf(tx, workspaceId, userId);
    if (member.role === "organization_admin") {
      const [{ owners }] = await tx
        .select({ owners: sql<number>`count(*)::int` })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.role, ADMIN_ROW_VALUES)));
      if (owners <= 1) throw new MemberError(409, LAST_OWNER);
    }
    await dropPhoneLinks(tx, workspaceId, userId, null);
    await tx.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  });
}
