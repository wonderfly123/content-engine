/**
 * Posting the editor's own messages into a thread outside a request's reply (the worker's callback,
 * the stuck-job sweep, the clips-added hand-off, the Approve button).
 */
import { addMessage, type ConversationRow, type MessageRow } from "@/lib/conversations/store";

export async function postEditorMessage(thread: ConversationRow, body: string): Promise<MessageRow> {
  return addMessage({ conversationId: thread.id, direction: "out", body });
}
