/**
 * Access to one thread by id. Threads reach their workspace directly (not through a brand), so
 * this sits beside lib/auth/workspace.ts and is built from its parts: the signed-in caller
 * (`requireUser`) and their workspaces (`listMemberships`). A thread outside the caller's
 * workspaces answers 404, the same as one that does not exist; so does a thread of a brand outside
 * the caller's brand list (`membershipReachesRecord`: a thread with no brand yet only if they started it).
 *
 * Everything that reads or writes a thread by id goes through `requireConversation`, which also
 * refuses a thread whose brand has Chats off (lib/auth/chats.ts).
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Access } from "@/lib/auth/access";
import { requireChats } from "@/lib/auth/chats";
import { AccessError, listMemberships, membershipReachesRecord, requireUser } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import type { WorkspaceRole } from "@/lib/db/enums";
import type { ConversationRow } from "./store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConversationAccess {
  user: Access;
  workspaceId: string;
  role: WorkspaceRole;
  /** The caller's brand list in this workspace; null means every brand. */
  brandIds?: string[] | null;
  conversation: ConversationRow;
}

export async function requireConversation(id: unknown): Promise<ConversationAccess> {
  const user = await requireUser();
  if (typeof id !== "string" || !UUID.test(id)) throw new AccessError(404, "Not found.");
  const memberships = await listMemberships(user.userId);
  if (memberships.length === 0) throw new AccessError(404, "Not found.");
  const [conversation] = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.id, id), inArray(schema.conversations.workspaceId, memberships.map((m) => m.workspaceId))))
    .limit(1);
  if (!conversation) throw new AccessError(404, "Not found.");
  const membership = memberships.find((m) => m.workspaceId === conversation.workspaceId)!;
  // A brand outside the caller's brand list is the same as another workspace's: 404.
  if (!membershipReachesRecord(membership, { brandId: conversation.brandId, madeBy: conversation.startedBy }, user.userId)) {
    throw new AccessError(404, "Not found.");
  }
  // A thread of a brand with Chats off is unreachable (403 chats_disabled); the thread itself is kept.
  await requireChats(conversation);
  return { user, workspaceId: conversation.workspaceId, role: membership.role, brandIds: membership.brandIds, conversation };
}
