/**
 * Before files go up: fingerprint each one (MD5 of its bytes, read in slices so the page stays responsive) and ask the
 * server which are already in the brand's library or were deleted before (POST /api/assets/uploads/check). Fails open:
 * a file the browser cannot read, or a lookup that fails, just means no notice and the upload goes ahead.
 */
import { md5OfBlob } from "@/lib/assets/md5";
import type { HashLookup } from "@/lib/assets/upload-queue";

const LOOKUP_BATCH = 200;

export interface Checked {
  hashed: Record<string, string | null>;
  lookup: HashLookup | null;
}

export async function hashAndLookup(brandId: string, files: ReadonlyArray<{ id: string; file: File }>, onHashed?: (id: string, md5: string | null) => void): Promise<Checked> {
  const hashed: Record<string, string | null> = {};
  for (const { id, file } of files) {
    hashed[id] = await md5OfBlob(file).catch(() => null);
    onHashed?.(id, hashed[id]);
  }
  const md5s = [...new Set(Object.values(hashed).filter((h): h is string => !!h))];
  if (md5s.length === 0) return { hashed, lookup: { found: [], deleted: [] } };
  const lookup: HashLookup = { found: [], deleted: [] };
  try {
    for (let i = 0; i < md5s.length; i += LOOKUP_BATCH) {
      const res = await fetch("/api/assets/uploads/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, md5s: md5s.slice(i, i + LOOKUP_BATCH) }) });
      if (!res.ok) return { hashed, lookup: null };
      const part = (await res.json()) as HashLookup;
      lookup.found.push(...(part.found ?? []));
      lookup.deleted.push(...(part.deleted ?? []));
    }
  } catch {
    return { hashed, lookup: null };
  }
  return { hashed, lookup };
}
