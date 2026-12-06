/**
 * Remembers the first time each person's Claude did anything through the connector, so the dashboard can stop showing
 * "Set up the Claude connector". Never throws and never slows a tool call: callers do not wait on it.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const { connectorFirstUse } = schema;

/** People already recorded by this server process, so a busy person costs one write, not one per call. */
const recorded = new Set<string>();

/** Records the person's first use (insert, ignoring a row that is already there). Failures are logged and ignored, and retried on the next call. */
export async function recordConnectorUse(userId: string): Promise<void> {
  if (recorded.has(userId)) return;
  try {
    await db.insert(connectorFirstUse).values({ userId }).onConflictDoNothing();
    recorded.add(userId);
  } catch (err) {
    console.error("connector first use not recorded:", err);
  }
}

/** True when the person's Claude has used the connector. False if the lookup fails (for instance before the table exists). */
export async function hasUsedConnector(userId: string): Promise<boolean> {
  if (recorded.has(userId)) return true;
  try {
    const rows = await db.select({ userId: connectorFirstUse.userId }).from(connectorFirstUse).where(eq(connectorFirstUse.userId, userId)).limit(1);
    return rows.length > 0;
  } catch (err) {
    console.error("connector first use lookup failed:", err);
    return false;
  }
}

/** For tests: forget who has been recorded. */
export function resetRecordedForTests(): void {
  recorded.clear();
}
