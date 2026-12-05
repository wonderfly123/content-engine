/**
 * Sends a signed-in user who has no brand yet into onboarding (see `needsOnboarding` for the rule).
 * Fails open: any error, no session, or no organization means no redirect, so nobody is ever trapped.
 */
import { inArray } from "drizzle-orm";
import { hasFlag } from "@/lib/auth/access";
import { activeView } from "@/lib/auth/support-view";
import { listMemberships, requireUser, visibleBrandIds } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { needsOnboarding } from "./flow";

export async function onboardingRedirect(): Promise<string | null> {
  try {
    const user = await requireUser();
    if (hasFlag(user, "skip_onboarding")) return null;
    // Nekter Support looking at an organization is never sent to set up one of their own.
    if (await activeView(user)) return null;
    const memberships = await listMemberships(user.userId);
    // Only the brands they may see (a member's brand list), across every organization they belong to.
    const ids = memberships.length ? await visibleBrandIds(user.userId) : [];
    const rows = ids.length
      ? await db.select({ status: schema.brands.status, settingsJson: schema.brands.settingsJson }).from(schema.brands).where(inArray(schema.brands.id, ids))
      : [];
    // Only an organization admin can add a brand; everyone else is never sent to onboarding.
    return needsOnboarding({ isPlatformAdmin: false, hasWorkspace: memberships.some((m) => m.role === "organization_admin"), brands: rows }) ? "/onboarding" : null;
  } catch {
    return null;
  }
}
