/**
 * A paused (disabled) organization. Nekter Support can disable an organization; its people then reach none of its
 * brands (lib/auth/workspace.ts only ever joins active organizations). Without this file such a person fell through as
 * "not a member" and saw an empty app. Here they are told why and whom to contact.
 *
 * This only decides what to SHOW. It grants nothing and checks nothing for access: `listMemberships`, `findBrand` and
 * `visibleBrandIds` still skip disabled organizations, so a paused organization's data stays unreachable to its people.
 */
import { and, asc, eq } from "drizzle-orm";
import { getAccess } from "@/lib/auth/session";
import { activeView } from "@/lib/auth/support-view";
import { db, schema } from "@/lib/db";

export const PAUSED_MESSAGE = "This organization is paused. Contact Nekter Support.";

/** Names of the disabled organizations this person belongs to, oldest membership first. */
export async function pausedOrganizations(userId: string): Promise<string[]> {
  const rows = await db
    .select({ name: schema.workspaces.name })
    .from(schema.workspaceMembers)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaces.status, "disabled")))
    .orderBy(asc(schema.workspaceMembers.createdAt));
  return rows.map((r) => r.name);
}

/** Whether the person belongs to at least one organization that is active. */
async function hasActiveOrganization(userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaces.status, "active")))
    .limit(1);
  return rows.length > 0;
}

export type PausedPageState = { kind: "login" } | { kind: "dashboard" } | { kind: "paused"; organizations: string[]; email: string };

/** What /paused does for the caller: show the notice only when every organization they belong to is paused (and there is one). */
export async function pausedPageState(): Promise<PausedPageState> {
  const access = await getAccess();
  if (!access) return { kind: "login" };
  if (access.status !== "active") return { kind: "dashboard" };
  if (await activeView(access)) return { kind: "dashboard" };
  if (await hasActiveOrganization(access.userId)) return { kind: "dashboard" };
  const organizations = await pausedOrganizations(access.userId);
  return organizations.length ? { kind: "paused", organizations, email: access.email } : { kind: "dashboard" };
}

/** For the app layout: "/paused" for a person whose only organizations are paused, else null. Fails open, like the onboarding check. */
export async function pausedRedirect(): Promise<string | null> {
  try {
    return (await pausedPageState()).kind === "paused" ? "/paused" : null;
  } catch {
    return null;
  }
}
