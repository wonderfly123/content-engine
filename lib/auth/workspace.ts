/**
 * The one place that decides which brands a caller may touch.
 *
 * Rule: a signed-in, active user reaches a brand only through a `workspace_members` row for the
 * workspace that owns it, and, when that row carries a brand list (`brand_ids`), only the brands on
 * it. A brand outside the list answers 404, the same as a brand of another workspace. Owners always
 * reach every brand. Being platform admin grants nothing here; it only opens Admin.
 *
 * `visibleBrandIds` is the one answer to "which brands may this caller see"; every list that spans
 * brands goes through it (via `listBrandIds`). Workspace-level settings use `requireOwner`.
 *
 * Every API route is wrapped in `guard(...)` and calls one of the `require*` functions before it
 * reads or writes anything; server actions and pages use the `try*` forms. A brand or record the
 * caller cannot reach answers 404, the same as one that does not exist.
 * `lib/auth/__tests__/route-coverage.test.ts` fails when a route or action skips this.
 */
import { and, asc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import type { WorkspaceRole } from "@/lib/db/enums";
import type { Access } from "./access";
import { getAccess } from "./session";

export class AccessError extends Error {
  constructor(
    public readonly status: 401 | 403 | 404,
    message: string,
  ) {
    super(message);
    this.name = "AccessError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AccessError(404, "Not found.");

export interface Membership {
  workspaceId: string;
  role: WorkspaceRole;
  /** The brands of the workspace this member may reach; null means every brand (owners are always null). */
  brandIds: string[] | null;
}

/** The answer to a staff member who tries a workspace owner's action. */
export const OWNER_ONLY = "Only the workspace owner can change this.";

/** Whether a membership reaches this brand of its workspace. */
export function membershipReaches(m: Pick<Membership, "brandIds">, brandId: string | null | undefined): boolean {
  if (!brandId) return false;
  return m.brandIds === null || m.brandIds.includes(brandId);
}

/**
 * Whether a membership reaches a record of its workspace that may have no brand yet (a thread, a
 * clip). Every brand: always. A brand list: the record's brand must be on it; a record with no
 * brand only when the caller made it.
 */
export function membershipReachesRecord(m: Pick<Membership, "brandIds">, record: { brandId: string | null; madeBy: string | null }, userId: string): boolean {
  if (m.brandIds === null) return true;
  if (record.brandId) return m.brandIds.includes(record.brandId);
  return record.madeBy === userId;
}

/** In a query joining `brands` and `workspace_members`: the member row reaches the brand row. */
const memberReachesBrand = (): SQL =>
  or(isNull(schema.workspaceMembers.brandIds), sql`${schema.brands.id} = any(${schema.workspaceMembers.brandIds})`)!;

export interface WorkspaceAccess extends Membership {
  user: Access;
}

export interface BrandAccess extends WorkspaceAccess {
  brandId: string;
  slug: string;
  name: string;
}

/** The signed-in, active caller. */
export async function requireUser(): Promise<Access> {
  const access = await getAccess();
  if (!access) throw new AccessError(401, "Sign in required.");
  if (access.status !== "active") throw new AccessError(403, "Your access is not active.");
  return access;
}

/** The caller's workspaces (active ones only), oldest membership first. */
export async function listMemberships(userId: string): Promise<Membership[]> {
  return db
    .select({ workspaceId: schema.workspaceMembers.workspaceId, role: schema.workspaceMembers.role, brandIds: schema.workspaceMembers.brandIds })
    .from(schema.workspaceMembers)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaces.status, "active")))
    .orderBy(asc(schema.workspaceMembers.createdAt));
}

/**
 * The caller's home workspace: their first one (oldest membership). Someone added to another
 * workspace after signing in keeps their own as home; they reach the other one's brands through
 * `requireBrand` and `listBrandIds`, which span every membership.
 */
export async function requireWorkspace(): Promise<WorkspaceAccess> {
  const user = await requireUser();
  const [first] = await listMemberships(user.userId);
  if (!first) throw new AccessError(403, "You are not a member of a workspace.");
  return { user, ...first };
}

/** The caller's home workspace, where they must be the owner (403 for staff): workspace-level settings, people, new brands. */
export async function requireOwner(): Promise<WorkspaceAccess> {
  const access = await requireWorkspace();
  if (access.role !== "owner") throw new AccessError(403, OWNER_ONLY);
  return access;
}

async function findBrand(user: Access, match: ReturnType<typeof eq>): Promise<BrandAccess> {
  const [row] = await db
    .select({
      brandId: schema.brands.id,
      slug: schema.brands.slug,
      name: schema.brands.name,
      workspaceId: schema.workspaceMembers.workspaceId,
      role: schema.workspaceMembers.role,
      brandIds: schema.workspaceMembers.brandIds,
    })
    .from(schema.brands)
    .innerJoin(schema.workspaceMembers, eq(schema.workspaceMembers.workspaceId, schema.brands.workspaceId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.brands.workspaceId))
    .where(and(match, eq(schema.workspaceMembers.userId, user.userId), eq(schema.workspaces.status, "active"), memberReachesBrand()))
    .orderBy(asc(schema.workspaceMembers.createdAt))
    .limit(1);
  if (!row) throw notFound();
  return { user, ...row };
}

/** The caller's access to one brand, by id. Throws 404 when it is not theirs. */
export async function requireBrand(brandId: unknown): Promise<BrandAccess> {
  const user = await requireUser();
  if (typeof brandId !== "string" || !UUID.test(brandId)) throw notFound();
  return findBrand(user, eq(schema.brands.id, brandId));
}

/** `requireBrand`, and the caller must be the owner of the brand's workspace (403 for staff). */
export async function requireBrandOwner(brandId: unknown): Promise<BrandAccess> {
  const access = await requireBrand(brandId);
  if (access.role !== "owner") throw new AccessError(403, OWNER_ONLY);
  return access;
}

/** The caller's access to one brand, by slug (slugs are only unique inside a workspace). */
export async function requireBrandBySlug(slug: unknown): Promise<BrandAccess> {
  const user = await requireUser();
  if (typeof slug !== "string" || !slug) throw notFound();
  return findBrand(user, eq(schema.brands.slug, slug));
}

/** Any table whose rows belong to a brand. */
export type BrandOwnedTable = PgTable & { id: PgColumn; brandId: PgColumn };

/**
 * The caller's access to one record (brief, draft, post, asset, ...), checked through the brand it
 * belongs to. Throws 404 when the record is missing or belongs to someone else.
 */
export async function requireOwned(table: BrandOwnedTable, id: unknown): Promise<BrandAccess> {
  const user = await requireUser();
  if (typeof id !== "string" || !UUID.test(id)) throw notFound();
  const [row] = await db.select({ brandId: table.brandId }).from(table).where(eq(table.id, id)).limit(1);
  if (!row || typeof row.brandId !== "string") throw notFound();
  return findBrand(user, eq(schema.brands.id, row.brandId));
}

/**
 * The brands a person may see: every brand of every active workspace they belong to, cut to their
 * brand list where their membership has one. Pass `workspaceId` to stay inside one workspace.
 */
export async function visibleBrandIds(userId: string, workspaceId?: string): Promise<string[]> {
  const rows = await db
    .select({ id: schema.brands.id })
    .from(schema.brands)
    .innerJoin(schema.workspaceMembers, eq(schema.workspaceMembers.workspaceId, schema.brands.workspaceId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.brands.workspaceId))
    .where(
      and(
        eq(schema.workspaceMembers.userId, userId),
        eq(schema.workspaces.status, "active"),
        memberReachesBrand(),
        ...(workspaceId ? [eq(schema.brands.workspaceId, workspaceId)] : []),
      ),
    );
  return rows.map((r) => r.id);
}

/** Ids of every brand the caller can reach, for lists that span brands (`visibleBrandIds` for the caller). */
export async function listBrandIds(): Promise<string[]> {
  const user = await requireUser();
  return visibleBrandIds(user.userId);
}

/**
 * Reel jobs on this machine's disk (the local video workflow) belong to whoever runs the machine,
 * so only the platform admin may read them. Cloud jobs will carry a workspace of their own.
 */
export async function requireLocalReels(): Promise<Access> {
  const user = await requireUser();
  if (user.role !== "admin") throw notFound();
  return user;
}

async function orNull<T>(check: () => Promise<T>): Promise<T | null> {
  try {
    return await check();
  } catch (err) {
    if (err instanceof AccessError) return null;
    throw err;
  }
}

/** `requireBrand` for server actions and pages: null instead of throwing. */
export const tryBrand = (brandId: unknown): Promise<BrandAccess | null> => orNull(() => requireBrand(brandId));

/** `requireOwned` for server actions and pages: null instead of throwing. */
export const tryOwned = (table: BrandOwnedTable, id: unknown): Promise<BrandAccess | null> => orNull(() => requireOwned(table, id));

/** `requireWorkspace` for server actions and pages: null instead of throwing. */
export const tryWorkspace = (): Promise<WorkspaceAccess | null> => orNull(() => requireWorkspace());

/** `requireOwner` for server actions and pages: null instead of throwing (not signed in, or not the owner). */
export const tryOwner = (): Promise<WorkspaceAccess | null> => orNull(() => requireOwner());

/** Wraps a route handler so a failed access check becomes its 401 / 403 / 404 response. */
export function guard<A extends unknown[]>(handler: (...args: A) => Promise<Response> | Response): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (err) {
      if (err instanceof AccessError) return NextResponse.json({ error: err.message }, { status: err.status });
      throw err;
    }
  };
}
