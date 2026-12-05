/**
 * People in an organization (Settings > Team): their role and which brands they reach.
 *
 * Built beside lib/auth/workspace.ts: the routes (app/api/workspace/members) call `requireOrganizationAdmin`
 * first and pass its workspace here, so everything below acts inside the owner's own workspace.
 *
 * Rules, enforced here so no route can skip them:
 *  - a brand list only names brands of this workspace (anything else answers 404, like a stranger's);
 *  - an organization admin always reaches every brand (their list is null);
 *  - an organization always keeps at least one organization admin (old "owner" rows count);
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

export const LAST_ADMIN = "An organization needs at least one organization admin.";
export const ADMIN_SEES_ALL = "An organization admin always sees every brand.";
export const ALREADY_MEMBER = "They're already in this organization.";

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
 * Adds someone with `role` inside an open transaction that already holds the organization lock. `ids` are
 * brand ids already known to be valid (or null: every brand); an organization admin always gets null. An empty
 * list is allowed here: the person is a member who reaches no brand until an admin gives them some (see invites.ts).
 */
export async function insertMember(tx: Tx, workspaceId: string, userId: string, ids: string[] | null, role: OrganizationRole = "editor"): Promise<MemberRow> {
  const [existing] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  if (existing) throw new MemberError(409, ALREADY_MEMBER);
  const [row] = await tx
    .insert(workspaceMembers)
    .values({ workspaceId, userId, role, brandIds: role === "organization_admin" ? null : ids })
    .returning({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt });
  return { ...row, role: normalizeRole(row.role) };
}

/** Adds someone who has signed in before with `role` (default editor), limited to `brandIds` (null: every brand; ignored for an organization admin). */
export async function addMember(workspaceId: string, userId: string, brandIds: string[] | null, role: OrganizationRole = "editor"): Promise<MemberRow> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const ids = role === "organization_admin" ? null : await checkBrandIds(workspaceId, brandIds, tx);
    return insertMember(tx, workspaceId, userId, ids, role);
  });
}

/** Whether taking this person out of the admin rank (or out of the organization) would leave none. */
async function assertAnotherAdmin(tx: Tx, workspaceId: string): Promise<void> {
  const [{ admins }] = await tx
    .select({ admins: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.role, ADMIN_ROW_VALUES)));
  if (admins <= 1) throw new MemberError(409, LAST_ADMIN);
}

export interface MemberChange {
  /** A new role. Moving to organization admin clears the brand list; moving away from it needs another admin to remain. */
  role?: OrganizationRole;
  /** A new brand list (null: every brand). Not allowed for someone who stays an organization admin, unless null. */
  brandIds?: string[] | null;
}

/** Changes a member's role and/or which brands they reach. The only organization admin cannot be demoted. */
export async function updateMember(workspaceId: string, userId: string, change: MemberChange): Promise<MemberRow> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const member = await memberOf(tx, workspaceId, userId);
    const role = change.role ?? member.role;
    const ids = change.brandIds === undefined ? undefined : await checkBrandIds(workspaceId, change.brandIds, tx);
    if (member.role === "organization_admin" && role !== "organization_admin") await assertAnotherAdmin(tx, workspaceId);
    if (role === "organization_admin" && change.role === undefined && ids !== undefined && ids !== null) throw new MemberError(400, ADMIN_SEES_ALL);
    const brandIds = role === "organization_admin" ? null : ids;
    const [row] = await tx
      .update(workspaceMembers)
      .set({ role, ...(brandIds === undefined ? {} : { brandIds }) })
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .returning({ userId: workspaceMembers.userId, role: workspaceMembers.role, brandIds: workspaceMembers.brandIds, createdAt: workspaceMembers.createdAt });
    if (brandIds !== undefined && brandIds !== null) await dropPhoneLinks(tx, workspaceId, userId, brandIds);
    return { ...row, role: normalizeRole(row.role) };
  });
}

/** Takes someone out of the organization. The only organization admin cannot be removed (not even by themselves). */
export async function removeMember(workspaceId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const member = await memberOf(tx, workspaceId, userId);
    if (member.role === "organization_admin") await assertAnotherAdmin(tx, workspaceId);
    await dropPhoneLinks(tx, workspaceId, userId, null);
    await tx.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  });
}
