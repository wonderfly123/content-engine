/**
 * The one place that decides which brands a caller may touch.
 *
 * Rule: a signed-in, active user reaches a brand only through a `workspace_members` row for the
 * workspace that owns it, and, when that row carries a brand list (`brand_ids`), only the brands on
 * it. A brand outside the list answers 404, the same as a brand of another workspace. Organization
 * admins always reach every brand. Being platform admin grants nothing here; it only opens Admin.
 *
 * Roles (lib/auth/roles.ts), lowest first: viewer, editor, brand_admin, organization_admin. Rows written
 * before the rename say owner / staff and read as organization_admin / editor. A viewer may look and
 * download but not change anything: the rule is applied here, centrally (see `guard` and `refuseViewerWrite`).
 *
 * Viewing as Nekter Support (lib/auth/support-view.ts): while a Support person has an open view, they act as a viewer of
 * the viewed organization with every brand, and their own memberships are not used at all. `callerMemberships`, `findBrand`
 * and `listBrandIds` (so every require* below) apply it; `listMemberships(userId)` and `visibleBrandIds(userId)` stay the
 * plain answer for a person's own rows, for the places that ask about someone who is not the caller (a texter, a link's starter).
 *
 * `visibleBrandIds` is the one answer to "which brands may this caller see"; every list that spans
 * brands goes through it (via `listBrandIds`). Organization-level settings use `requireOrganizationAdmin`.
 *
 * Every API route is wrapped in `guard(...)` and calls one of the `require*` functions before it
 * reads or writes anything; server actions and pages use the `try*` forms. A brand or record the
 * caller cannot reach answers 404, the same as one that does not exist.
 * `lib/auth/__tests__/route-coverage.test.ts` fails when a route or action skips this.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, asc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { hasFlag, type Access } from "./access";
import { atLeast, normalizeRole, VIEWER_READ_ONLY, type OrganizationRole } from "./roles";
import { PAUSED_MESSAGE, pausedOrganizations } from "./paused";
import { getAccess } from "./session";
import { activeView } from "./support-view";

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
  /** Always one of the four roles: old owner / staff rows are already translated. */
  role: OrganizationRole;
  /** The brands of the workspace this member may reach; null means every brand (organization admins are always null). */
  brandIds: string[] | null;
}

export const ORGANIZATION_ADMIN_ONLY = "Only an organization admin can change this.";
export const BRAND_ADMIN_ONLY = "Only a brand admin can change this.";
export { VIEWER_READ_ONLY };

/** What the running request is, for the Viewer write rule. Set by `guard`; absent in pages and server actions. */
const requestContext = new AsyncLocalStorage<{ method: string; viewerMayPost: boolean }>();

/**
 * A viewer's request may not change anything. Inside `guard` the request method decides: GET and HEAD
 * pass, everything else is refused unless the route opted out with `viewerMayPost`. Outside `guard` there
 * is no method (pages read); server actions use the `try*Write` helpers instead.
 */
export function refuseViewerWrite(role: OrganizationRole): void {
  if (role !== "viewer") return;
  const ctx = requestContext.getStore();
  if (!ctx || ctx.viewerMayPost) return;
  if (ctx.method === "GET" || ctx.method === "HEAD") return;
  throw new AccessError(403, VIEWER_READ_ONLY);
}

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

/** A person's own workspaces (active ones only), oldest membership first. For the signed-in caller use `callerMemberships`, which applies a Support view. */
export async function listMemberships(userId: string): Promise<Membership[]> {
  const rows = await db
    .select({ workspaceId: schema.workspaceMembers.workspaceId, role: schema.workspaceMembers.role, brandIds: schema.workspaceMembers.brandIds })
    .from(schema.workspaceMembers)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaces.status, "active")))
    .orderBy(asc(schema.workspaceMembers.createdAt));
  return rows.map((r) => ({ ...r, role: normalizeRole(r.role) }));
}

/** What a viewing Support person acts as: a viewer of the viewed organization, every brand. */
const viewMembership = (workspaceId: string): Membership => ({ workspaceId, role: "viewer", brandIds: null });

/**
 * The signed-in caller's workspaces. While a Support view is open this is exactly the viewed organization (as a viewer,
 * every brand) and nothing of their own; otherwise `listMemberships`. The viewed organization may be disabled.
 */
export async function callerMemberships(user: Access): Promise<Membership[]> {
  const viewed = await activeView(user);
  return viewed ? [viewMembership(viewed)] : listMemberships(user.userId);
}

/**
 * The caller's home workspace: their first one (oldest membership). Someone added to another
 * workspace after signing in keeps their own as home; they reach the other one's brands through
 * `requireBrand` and `listBrandIds`, which span every membership.
 */
export async function requireWorkspace(): Promise<WorkspaceAccess> {
  const user = await requireUser();
  const [first] = await callerMemberships(user);
  if (!first) {
    // Still a refusal. Only the words change for a person whose organizations are paused: they are told why.
    const paused = await pausedOrganizations(user.userId).catch(() => []);
    throw new AccessError(403, paused.length ? PAUSED_MESSAGE : "You are not a member of an organization.");
  }
  refuseViewerWrite(first.role);
  return { user, ...first };
}

/** The caller's home workspace, where they must be an organization admin (403 otherwise): organization settings, people, new brands. */
export async function requireOrganizationAdmin(): Promise<WorkspaceAccess> {
  const access = await requireWorkspace();
  if (!atLeast(access.role, "organization_admin")) throw new AccessError(403, ORGANIZATION_ADMIN_ONLY);
  return access;
}

async function findBrand(user: Access, match: ReturnType<typeof eq>): Promise<BrandAccess> {
  const viewed = await activeView(user);
  if (viewed) {
    // Viewing as Nekter Support: only a brand of the viewed organization (disabled or not), as a viewer. Their own memberships are not consulted.
    const [brand] = await db
      .select({ brandId: schema.brands.id, slug: schema.brands.slug, name: schema.brands.name, workspaceId: schema.brands.workspaceId })
      .from(schema.brands)
      .where(and(match, eq(schema.brands.workspaceId, viewed)))
      .limit(1);
    if (!brand) throw notFound();
    const view = viewMembership(viewed);
    refuseViewerWrite(view.role);
    return { user, ...brand, role: view.role, brandIds: view.brandIds };
  }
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
  const role = normalizeRole(row.role);
  refuseViewerWrite(role);
  return { user, ...row, role };
}

/** The caller's access to one brand, by id. Throws 404 when it is not theirs. */
export async function requireBrand(brandId: unknown): Promise<BrandAccess> {
  const user = await requireUser();
  if (typeof brandId !== "string" || !UUID.test(brandId)) throw notFound();
  return findBrand(user, eq(schema.brands.id, brandId));
}

/** `requireBrand`, and the caller must be a brand admin or above for this brand (403 for editors and viewers). */
export async function requireBrandAdmin(brandId: unknown): Promise<BrandAccess> {
  const access = await requireBrand(brandId);
  if (!atLeast(access.role, "brand_admin")) throw new AccessError(403, BRAND_ADMIN_ONLY);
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

/** `requireOwned`, and the caller must be a brand admin or above for the record's brand (403 for editors and viewers). */
export async function requireOwnedBrandAdmin(table: BrandOwnedTable, id: unknown): Promise<BrandAccess> {
  const access = await requireOwned(table, id);
  if (!atLeast(access.role, "brand_admin")) throw new AccessError(403, BRAND_ADMIN_ONLY);
  return access;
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

/** Ids of every brand the caller can reach, for lists that span brands (`visibleBrandIds` for the caller; the viewed organization's brands during a Support view). */
export async function listBrandIds(): Promise<string[]> {
  const user = await requireUser();
  const viewed = await activeView(user);
  if (!viewed) return visibleBrandIds(user.userId);
  const rows = await db.select({ id: schema.brands.id }).from(schema.brands).where(eq(schema.brands.workspaceId, viewed));
  return rows.map((r) => r.id);
}

/**
 * Reel jobs on this machine's disk (the local video workflow) belong to whoever runs the machine,
 * so only a person with the `local_reels` flag may read them (see `hasFlag`). Cloud jobs carry an organization of their own.
 */
export async function requireLocalReels(): Promise<Access> {
  const user = await requireUser();
  if (!hasFlag(user, "local_reels")) throw notFound();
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

/** `requireOrganizationAdmin` for server actions and pages: null instead of throwing (not signed in, or not an organization admin). */
export const tryOrganizationAdmin = (): Promise<WorkspaceAccess | null> => orNull(() => requireOrganizationAdmin());

/**
 * Server actions have no request method, so a write goes through one of these: the same access as
 * `tryBrand` / `tryOwned` / `tryWorkspace`, and null for a viewer.
 */
async function writable<T extends { role: OrganizationRole }>(access: Promise<T>): Promise<T> {
  const found = await access;
  if (found.role === "viewer") throw new AccessError(403, VIEWER_READ_ONLY);
  return found;
}
export const tryBrandWrite = (brandId: unknown): Promise<BrandAccess | null> => orNull(() => writable(requireBrand(brandId)));
export const tryOwnedWrite = (table: BrandOwnedTable, id: unknown): Promise<BrandAccess | null> => orNull(() => writable(requireOwned(table, id)));
export const tryWorkspaceWrite = (): Promise<WorkspaceAccess | null> => orNull(() => writable(requireWorkspace()));

export interface GuardOptions {
  /** A POST that only reads (a search, a signed download link): a viewer may call it. */
  viewerMayPost?: boolean;
}

/**
 * Wraps a route handler so a failed access check becomes its 401 / 403 / 404 response. When the
 * handler's first argument is a `Request`, its method is what the Viewer write rule looks at.
 */
export function guard<A extends unknown[]>(handler: (...args: A) => Promise<Response> | Response, options: GuardOptions = {}): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      const first = args[0];
      if (first instanceof Request) {
        return await requestContext.run({ method: first.method.toUpperCase(), viewerMayPost: options.viewerMayPost === true }, async () => handler(...args));
      }
      return await handler(...args);
    } catch (err) {
      if (err instanceof AccessError) return NextResponse.json({ error: err.message }, { status: err.status });
      throw err;
    }
  };
}
