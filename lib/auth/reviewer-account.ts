/**
 * Gives an app reviewer's existing account a place to work (scripts/reviewer-account.ts). It never
 * creates a sign-in account and never touches a password: only an organization and a membership.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { atLeast, normalizeRole, type OrganizationRole } from "./roles";

const { workspaces, workspaceMembers, brands } = schema;

/**
 * The lowest role that can connect a social account and schedule a post: both are refused below Brand
 * admin (requireBrandAdmin in the Meta callback, requireOwnedBrandAdmin in the schedule routes), and
 * Settings > Social accounts is shown only from Brand admin up.
 */
export const REVIEWER_ROLE: OrganizationRole = "brand_admin";

const argsSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  organizationName: z.string().trim().min(1).max(80),
});
export type ReviewerArgs = z.infer<typeof argsSchema>;

export const USAGE = 'Usage: npx tsx scripts/reviewer-account.ts --email <email> --org "<organization name>" [--env <file>]';

/** Reads `--email` and `--org` (each once, nothing else). Throws the usage line when they are wrong. */
export function parseReviewerArgs(argv: string[]): ReviewerArgs {
  const found: Record<string, string> = {};
  const names: Record<string, keyof ReviewerArgs> = { "--email": "email", "--org": "organizationName" };
  for (let i = 0; i < argv.length; i += 2) {
    const key = names[argv[i]];
    const value = argv[i + 1];
    if (!key || key in found || value === undefined || value.startsWith("--")) throw new Error(USAGE);
    found[key] = value;
  }
  const parsed = argsSchema.safeParse(found);
  if (!parsed.success) throw new Error(USAGE);
  return parsed.data;
}

export interface ReviewerGrant {
  workspaceId: string;
  organizationName: string;
  createdOrganization: boolean;
  membership: "added" | "raised" | "unchanged";
  /** The role they hold afterwards. */
  role: OrganizationRole;
  /** The brands of this organization they can reach. */
  brandNames: string[];
  otherMembers: number;
  /** Other organizations this account already belongs to. */
  otherOrganizations: string[];
}

/**
 * Makes sure the organization exists and `userId` is at least a Brand admin in it. Safe to run twice.
 * A higher role, and a member's brand list, are left as they are.
 */
export async function grantReviewer(userId: string, organizationName: string): Promise<ReviewerGrant> {
  return db.transaction(async (tx) => {
    // Names are not unique in the database: the lock stops two runs from each creating one.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`reviewer-organization:${organizationName.toLowerCase()}`}))`);
    const matches = await tx
      .select({ id: workspaces.id, name: workspaces.name, status: workspaces.status })
      .from(workspaces)
      .where(sql`lower(trim(${workspaces.name})) = ${organizationName.toLowerCase()}`)
      .limit(2);
    if (matches.length > 1) throw new Error(`More than one organization is called "${organizationName}". Rename one first.`);
    if (matches[0] && matches[0].status !== "active") throw new Error(`The organization "${matches[0].name}" is disabled.`);
    const createdOrganization = !matches[0];
    const organization = matches[0] ?? (await tx.insert(workspaces).values({ name: organizationName }).returning({ id: workspaces.id, name: workspaces.name }))[0];

    const own = and(eq(workspaceMembers.workspaceId, organization.id), eq(workspaceMembers.userId, userId));
    const [existing] = await tx.select({ role: workspaceMembers.role, brandIds: workspaceMembers.brandIds }).from(workspaceMembers).where(own).limit(1);
    let membership: ReviewerGrant["membership"] = "unchanged";
    let role = REVIEWER_ROLE;
    if (!existing) {
      await tx.insert(workspaceMembers).values({ workspaceId: organization.id, userId, role: REVIEWER_ROLE, brandIds: null });
      membership = "added";
    } else if (atLeast(normalizeRole(existing.role), REVIEWER_ROLE)) {
      role = normalizeRole(existing.role);
    } else {
      await tx.update(workspaceMembers).set({ role: REVIEWER_ROLE }).where(own);
      membership = "raised";
    }

    const allBrands = await tx.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.workspaceId, organization.id)).orderBy(asc(brands.name));
    const listed = existing?.brandIds ?? null;
    const members = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, organization.id));
    const all = await tx
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaceMembers.createdAt));

    return {
      workspaceId: organization.id,
      organizationName: organization.name,
      createdOrganization,
      membership,
      role,
      brandNames: allBrands.filter((b) => listed === null || listed.includes(b.id)).map((b) => b.name),
      otherMembers: members.filter((m) => m.userId !== userId).length,
      otherOrganizations: all.filter((w) => w.id !== organization.id).map((w) => w.name),
    };
  });
}
