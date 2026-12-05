/**
 * Deleting a person for good (Support > All people). Two steps on purpose: they must be Disabled first.
 *
 * What goes, in this order:
 *  1. Workspaces they alone own. An empty one (no brands, no uploads, conversations or edits) is
 *     deleted with its keys and invitations. One with a brand, or content, REFUSES the whole delete,
 *     and so does one where they are the only owner but other people work in it. Nothing else
 *     (brands, assets, drafts, cuts) is ever deleted by this.
 *  2. Their place in every other workspace, the invitations they sent that are still open (revoked),
 *     and their texting phone number and its brand links.
 *  3. The Supabase account, last.
 * Steps 1 and 2 are one database transaction: a refusal anywhere changes nothing. Everything is safe
 * to repeat: if the account delete fails the admin presses Delete again and only the account is left
 * to remove; an account that is already gone counts as done.
 *
 * Content the person made in other people's workspaces stays; it keeps their id, and the screens
 * that show who did it fall back to a short id when the account no longer exists.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { storedStatus } from "./access";
import { lockWorkspace, MemberError } from "./members";
import { normalizeRole } from "./roles";
import type { SignedInUser } from "./provision";

const { brands, conversations, editorJobs, campaigns, mediaObjects, memberPhoneBrands, memberPhones, workspaceInvites, workspaceMembers, workspaces } = schema;

export const deleteSchema = z.object({ id: z.string().uuid(), action: z.literal("delete") });
export type DeleteRequest = z.infer<typeof deleteSchema>;

export const DELETE_SELF = "You can't delete your own account.";
export const DISABLE_FIRST = "Disable them first.";

/** The slice of Supabase's admin API deleting needs (injected so tests need no Supabase). */
export interface DeleteAdmin {
  /** The account, or null when it is already gone. */
  getUser(userId: string): Promise<SignedInUser | null>;
  /** Removes the account; an account that is already gone is not an error. */
  deleteUser(userId: string): Promise<void>;
}

function displayName(user: SignedInUser | null): string {
  const full = user?.user_metadata?.full_name;
  if (typeof full === "string" && full.trim()) return full.trim();
  return user?.email || "That person";
}

/** "A, B, C" for up to three names, then "and 2 more". */
function nameList(names: string[]): string {
  const shown = names.slice(0, 3).join(", ");
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

/** Whether a workspace with no brands still holds something worth keeping. */
async function hasContent(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], workspaceId: string): Promise<boolean> {
  const live = [
    tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.workspaceId, workspaceId), isNull(mediaObjects.deletedAt))).limit(1),
    tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.workspaceId, workspaceId)).limit(1),
    tx.select({ id: editorJobs.id }).from(editorJobs).where(eq(editorJobs.workspaceId, workspaceId)).limit(1),
    tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.workspaceId, workspaceId)).limit(1),
  ];
  for (const query of live) if ((await query).length > 0) return true;
  return false;
}

/** Steps 1 and 2 in one transaction; throws a MemberError (nothing changed) when something blocks. */
async function removeFromDatabase(userId: string, name: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const mine = await tx
      .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role, workspaceName: workspaces.name })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.workspaceId));
    // A fixed order, so two changes at once cannot wait on each other.
    for (const m of [...mine].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))) await lockWorkspace(tx, m.workspaceId);

    const toDelete: string[] = [];
    for (const m of mine) {
      if (normalizeRole(m.role) !== "organization_admin") continue;
      const others = await tx
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, m.workspaceId), sql`${workspaceMembers.userId} <> ${userId}`));
      if (others.some((o) => normalizeRole(o.role) === "organization_admin")) continue; // someone else still owns it: they just leave
      if (others.length > 0) {
        throw new MemberError(409, `${name} is the only organization admin of ${m.workspaceName}, which other people still use. Make someone else an organization admin or remove them first, or keep this account disabled.`);
      }
      const owned = await tx.select({ name: brands.name }).from(brands).where(eq(brands.workspaceId, m.workspaceId)).orderBy(asc(brands.createdAt));
      if (owned.length > 0) {
        throw new MemberError(409, `${name}'s organization still has brands (${nameList(owned.map((b) => b.name))}). Remove the brands or keep this account disabled.`);
      }
      if (await hasContent(tx, m.workspaceId)) {
        throw new MemberError(409, `${name}'s organization still has uploads, conversations or edits. Remove them or keep this account disabled.`);
      }
      toDelete.push(m.workspaceId);
    }

    // Step 1: the empty workspaces they alone owned (members, invitations and keys go with them).
    if (toDelete.length > 0) await tx.delete(workspaces).where(inArray(workspaces.id, toDelete));
    // Step 2: everywhere else, and what only they could have set up.
    await tx.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId));
    await tx.delete(memberPhoneBrands).where(eq(memberPhoneBrands.userId, userId));
    await tx.delete(memberPhones).where(eq(memberPhones.userId, userId));
    await tx
      .update(workspaceInvites)
      .set({ revokedAt: now })
      .where(and(eq(workspaceInvites.invitedBy, userId), isNull(workspaceInvites.acceptedAt), isNull(workspaceInvites.revokedAt)));
  });
}

/**
 * Deletes one disabled person. `actingAdminId` is who pressed the button (nobody deletes themselves).
 * Throws a MemberError with a plain sentence when it refuses; see the top of this file for what goes.
 */
export async function deletePerson(req: DeleteRequest, actingAdminId: string, admin: DeleteAdmin, now: Date = new Date()): Promise<void> {
  if (req.id === actingAdminId) throw new MemberError(400, DELETE_SELF);
  const user = await admin.getUser(req.id);
  // An account that is already gone is a retry that got past the last step: finish the clean-up.
  if (user && storedStatus(user.app_metadata) !== "disabled") throw new MemberError(400, DISABLE_FIRST);
  await removeFromDatabase(req.id, displayName(user), now);
  if (user) await admin.deleteUser(req.id);
}
