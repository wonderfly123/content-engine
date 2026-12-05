/**
 * Sends a signed-in user who has no brand yet into onboarding (see `needsOnboarding` for the rule).
 * Fails open: any error, no session, or no workspace means no redirect, so nobody is ever trapped.
 */
import { inArray } from "drizzle-orm";
import { listMemberships, requireUser, visibleBrandIds } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { needsOnboarding } from "./flow";

export async function onboardingRedirect(): Promise<string | null> {
  try {
    const user = await requireUser();
    if (user.role === "admin") return null;
    const memberships = await listMemberships(user.userId);
    // Only the brands they may see (a staff member's brand list), across every workspace they belong to.
    const ids = memberships.length ? await visibleBrandIds(user.userId) : [];
    const rows = ids.length
      ? await db.select({ status: schema.brands.status, settingsJson: schema.brands.settingsJson }).from(schema.brands).where(inArray(schema.brands.id, ids))
      : [];
    // Only someone who owns a workspace can add a brand; staff are never sent to onboarding.
    return needsOnboarding({ isPlatformAdmin: false, hasWorkspace: memberships.some((m) => m.role === "organization_admin"), brands: rows }) ? "/onboarding" : null;
  } catch {
    return null;
  }
}
