/**
 * The asset columns that may leave the server. `embedding` (512 numbers) and its hash are internal to semantic search
 * (lib/assets/embed.ts, semantic.ts): select with `assetColumns` instead of the whole table, so list and detail
 * responses never carry the vector, and `withoutVector` strips it from a row that came from somewhere else.
 */
import type { getTableColumns } from "drizzle-orm";
import { assets } from "@/lib/db/schema";

const INTERNAL = new Set(["embedding", "embeddedTextHash"]);
// A drizzle table's own string keys are its columns (the table's other parts are symbols).
const columns = Object.fromEntries(Object.entries(assets).filter(([key]) => !INTERNAL.has(key))) as unknown as Omit<ReturnType<typeof getTableColumns<typeof assets>>, "embedding" | "embeddedTextHash">;

/** Every asset column except the vector and its hash. */
export const assetColumns = columns;

/** An asset row as the app sees it: no vector. */
export type AssetData = Omit<typeof assets.$inferSelect, "embedding" | "embeddedTextHash">;

export function withoutVector<T extends object>(row: T): Omit<T, "embedding" | "embeddedTextHash"> {
  const { embedding: _e, embeddedTextHash: _h, ...rest } = row as T & { embedding?: unknown; embeddedTextHash?: unknown };
  return rest;
}
