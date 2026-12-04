/**
 * The asset columns that may leave the server. `embedding` (512 numbers) and its hash are internal to semantic search
 * (lib/assets/embed.ts, semantic.ts), and the web copy's key, job and bookkeeping are internal to the Reels clip editor
 * (lib/assets/web-copy.ts): select with `assetColumns` instead of the whole table, so list and detail responses never
 * carry them, and `withoutVector` strips them from a row that came from somewhere else.
 */
import type { getTableColumns } from "drizzle-orm";
import { assets } from "@/lib/db/schema";

const INTERNAL_KEYS = [
  "embedding",
  "embeddedTextHash",
  "webCopyKey",
  "webCopyStatus",
  "webCopyJobId",
  "webCopyRequestedAt",
  "webCopyError",
  "webCopySizeBytes",
  "webCopyComputeSeconds",
] as const;
type Internal = (typeof INTERNAL_KEYS)[number];
const INTERNAL = new Set<string>(INTERNAL_KEYS);
// A drizzle table's own string keys are its columns (the table's other parts are symbols).
const columns = Object.fromEntries(Object.entries(assets).filter(([key]) => !INTERNAL.has(key))) as unknown as Omit<ReturnType<typeof getTableColumns<typeof assets>>, Internal>;

/** Every asset column except the vector, its hash and the web copy's bookkeeping. */
export const assetColumns = columns;

/** An asset row as the app sees it: no vector, no web copy bookkeeping. */
export type AssetData = Omit<typeof assets.$inferSelect, Internal>;

export function withoutVector<T extends object>(row: T): Omit<T, Internal> {
  const out = { ...row } as Record<string, unknown>;
  for (const key of INTERNAL_KEYS) delete out[key];
  return out as Omit<T, Internal>;
}
