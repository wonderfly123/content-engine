/**
 * Approving someone who signed up: their platform role, and where they go. Either into an existing
 * organization as an editor, limited to some brands or all of them (a teammate), or into a organization of
 * their own as its Organization admin (a new customer).
 *
 * Retry-safe, and never leaves anyone active without an organization: the placement goes first and the
 * status flip to "active" goes last. If the first part fails the person is still waiting and the
 * person approving simply presses Approve again; every step is a no-op the second time (already a member of
 * that organization, already has one), so a retry never makes a second membership or workspace.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { ROLE_KEY, STATUS_KEY, WAITING_SINCE_KEY, storedStatus } from "./access";
import { ALREADY_MEMBER, MemberError, addMember } from "./members";
import { ensureWorkspace, type SignedInUser } from "./provision";
import { AccessError } from "./workspace";

export const placementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("workspace"),
    workspaceId: z.string().uuid(),
    /** null: every brand of the workspace. */
    brandIds: z.array(z.string().uuid()).min(1).max(500).nullable(),
  }),
  z.object({ kind: z.literal("own") }),
]);
export type Placement = z.infer<typeof placementSchema>;

export const approveSchema = z.object({
  id: z.string().uuid(),
  action: z.literal("approve"),
  role: z.enum(["user", "support"]),
  placement: placementSchema,
});
export type ApproveRequest = z.infer<typeof approveSchema>;

/** The slice of Supabase's admin API approving needs (injected so tests need no Supabase). */
export interface ApproveAdmin {
  getUser(userId: string): Promise<SignedInUser>;
  setAppMetadata(userId: string, appMetadata: Record<string, unknown>): Promise<void>;
}

/** Puts the person where the admin chose. Safe to repeat. */
async function place(user: SignedInUser, placement: Placement): Promise<void> {
  if (placement.kind === "own") {
    // A no-op when they already belong to any workspace (a retry, or someone re-enabled).
    await ensureWorkspace(user);
    return;
  }
  const [workspace] = await db.select({ status: schema.workspaces.status }).from(schema.workspaces).where(eq(schema.workspaces.id, placement.workspaceId)).limit(1);
  if (!workspace) throw new AccessError(404, "Not found.");
  if (workspace.status !== "active") throw new MemberError(400, "That organization is disabled.");
  try {
    await addMember(placement.workspaceId, user.id, placement.brandIds);
  } catch (err) {
    // Already in it (a retry): fine, leave their existing brand list alone.
    if (!(err instanceof MemberError && err.message === ALREADY_MEMBER)) throw err;
  }
}

/**
 * Approves one person. Someone who is already active is left exactly as they are (a double click or a
 * second admin's click changes nothing); a waiting, not-yet-set-up or declined person is placed and activated.
 */
export async function approveUser(req: ApproveRequest, admin: ApproveAdmin): Promise<{ changed: boolean }> {
  const user = await admin.getUser(req.id);
  const meta = { ...(user.app_metadata ?? {}) } as Record<string, unknown>;
  if (storedStatus(meta) === "active") return { changed: false };
  // 1. Placement first: if this throws the person is still not active and nothing is half done.
  await place(user, req.placement);
  // 2. Status last.
  delete meta[WAITING_SINCE_KEY];
  await admin.setAppMetadata(req.id, { ...meta, [ROLE_KEY]: req.role, [STATUS_KEY]: "active" });
  return { changed: true };
}
