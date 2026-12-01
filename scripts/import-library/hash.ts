/**
 * MD5 of a file's bytes (lowercase hex, lib/assets/md5.ts), streamed so a multi-GB video is never held in memory. It is the
 * only hash the importer reads files for: it finds files that are the same bytes inside one event, files the library already
 * has under another path, and is stored on every imported asset (assets.content_md5). A cache next to the repo's ignored
 * files (`.import-cache/<brand>-md5.json`, keyed by path + size + modified time) means a repeat run does not read the
 * folder again.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { resolveInside } from "@/lib/library-import/paths";

export function md5File(root: string, rel: string): Promise<string> {
  const abs = resolveInside(root, rel);
  return new Promise((resolve, reject) => {
    const h = createHash("md5");
    createReadStream(abs)
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
}

interface Entry {
  size: number;
  mtimeMs: number;
  md5: string;
}

/** Where a brand's fingerprints are kept: `.import-cache/<brand>-md5.json` in the folder the script is run from (git-ignored). */
export const cachePathFor = (brand: string, cwd = process.cwd()): string => resolve(cwd, ".import-cache", `${brand.replace(/[^A-Za-z0-9_-]+/g, "_")}-md5.json`);

export class Md5Cache {
  hits = 0;
  hashed = 0;
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    private entries: Record<string, Entry> = {},
  ) {}

  static async load(file: string): Promise<Md5Cache> {
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as { files?: Record<string, Entry> };
      const ok = Object.entries(raw.files ?? {}).filter(([, e]) => typeof e?.md5 === "string" && /^[0-9a-f]{32}$/.test(e.md5) && Number.isFinite(e.size) && Number.isFinite(e.mtimeMs));
      return new Md5Cache(file, Object.fromEntries(ok));
    } catch {
      return new Md5Cache(file);
    }
  }

  get(rel: string, size: number, mtimeMs: number): string | null {
    const e = this.entries[rel];
    return e && e.size === size && e.mtimeMs === mtimeMs ? e.md5 : null;
  }

  set(rel: string, size: number, mtimeMs: number, md5: string): void {
    this.entries[rel] = { size, mtimeMs, md5 };
    this.dirty = true;
  }

  /** Writes the cache (whole file, then rename, so an interrupted run never leaves half a file). Safe to call often. */
  save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: 1, files: this.entries }));
      await rename(tmp, this.file);
    });
    return this.saving;
  }
}

/** A function that gives a file's MD5 from the cache when its size and modified time match, else reads it (and remembers it). */
export function fingerprinter(root: string, cache: Md5Cache): (rel: string) => Promise<string> {
  return async (rel) => {
    const st = await stat(resolveInside(root, rel));
    const known = cache.get(rel, st.size, st.mtimeMs);
    if (known) {
      cache.hits++;
      return known;
    }
    const md5 = await md5File(root, rel);
    cache.set(rel, st.size, st.mtimeMs, md5);
    cache.hashed++;
    return md5;
  };
}

/** Fingerprints `rels`, `concurrency` at a time, saving the cache as it goes. Returns rel -> md5. */
export async function fingerprintAll(rels: readonly string[], fingerprint: (rel: string) => Promise<string>, cache: Md5Cache, concurrency = 4): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, rels.length) }, async () => {
      while (next < rels.length) {
        const rel = rels[next++];
        // A file that cannot be read gets no fingerprint here; the import itself reports it as failed.
        const md5 = await fingerprint(rel).catch(() => null);
        if (md5) out.set(rel, md5);
        if (++done % 200 === 0) {
          console.log(`  fingerprinted ${done} of ${rels.length}`);
          await cache.save();
        }
      }
    }),
  );
  await cache.save();
  return out;
}
