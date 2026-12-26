/** Puts new comments from the webhook's table (instagram_comment_events) in line to be answered. Server only. */
import { sql } from "drizzle-orm";
import { db, rowsOf } from "@/lib/db";
import { enabledBrands, settingsOf } from "./settings";

export const DAY_MS = 86_400_000;

/**
 * Queues, for every active brand with replies on, its top-level comments by other people that arrived after the switch
 * was turned on and within the last day. A comment already queued (by any brand) is left alone. Returns how many.
 */
export async function queueNewComments(now: Date = new Date()): Promise<number> {
  let queued = 0;
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  for (const brand of await enabledBrands()) {
    const { enabledAt } = settingsOf(brand);
    // Without the time it was switched on there is no telling old from new: queue nothing.
    if (!enabledAt || Number.isNaN(Date.parse(enabledAt))) continue;
    const added = await db.execute(sql`
      insert into instagram_comment_replies (brand_id, ig_account_id, comment_id, media_id, from_id, from_username, comment_text, comment_at)
      select brand_id, ig_account_id, comment_id, media_id, from_id, from_username, text, received_at
      from instagram_comment_events
      where brand_id = ${brand.id}
        and not from_us
        and parent_comment_id is null
        and received_at > ${enabledAt}::timestamptz
        and received_at >= ${dayAgo}::timestamptz
      on conflict (comment_id) do nothing
      returning id
    `);
    queued += rowsOf(added).length;
  }
  return queued;
}
