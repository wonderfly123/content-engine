/**
 * Reads the camera make and the capture time from the files themselves with `exiftool` (one process for many files,
 * metadata only; nothing is modified). Optional: without exiftool on the PATH the import still works, using the
 * manifests and the folder rules only.
 *
 * Photos give DateTimeOriginal (the camera's local wall-clock time); videos give the container's CreateDate, which
 * the format records in UTC. Both are kept as the digits given (see lib/library-import/dates.ts), so a video's time
 * can differ from the local time by the zone offset when it has no manifest entry.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { makeFromLocalFile } from "@/lib/assets/camera-make";
import { parseCaptured } from "@/lib/library-import/dates";

const run = promisify(execFile);
const CHUNK = 400;

export interface ExifInfo {
  make: string | null;
  /** ISO string with the time's digits, or null. */
  capturedAt: string | null;
}

export async function exiftoolAvailable(): Promise<boolean> {
  try {
    await run("exiftool", ["-ver"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

interface Row {
  SourceFile?: string;
  Make?: string;
  DateTimeOriginal?: string;
  CreateDate?: string;
  MediaCreateDate?: string;
}

/** Metadata for the given files (paths relative to `root`). Files exiftool cannot read are simply absent. */
export async function readExif(root: string, rels: readonly string[]): Promise<Map<string, ExifInfo>> {
  const out = new Map<string, ExifInfo>();
  for (let i = 0; i < rels.length; i += CHUNK) {
    const chunk = rels.slice(i, i + CHUNK);
    try {
      const { stdout } = await run(
        "exiftool",
        ["-json", "-fast2", "-charset", "filename=utf8", "-Make", "-DateTimeOriginal", "-CreateDate", "-MediaCreateDate", "-d", "%Y-%m-%d %H:%M:%S", "--", ...chunk],
        { cwd: root, timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 },
      );
      for (const r of JSON.parse(stdout) as Row[]) {
        if (!r.SourceFile) continue;
        const make = typeof r.Make === "string" && r.Make.trim() ? r.Make.trim() : null;
        const capturedAt = parseCaptured(r.DateTimeOriginal) ?? parseCaptured(r.CreateDate) ?? parseCaptured(r.MediaCreateDate);
        out.set(r.SourceFile.normalize("NFC"), { make, capturedAt });
      }
    } catch (err) {
      // exiftool exits non-zero when some file is unreadable but still prints JSON for the rest.
      const stdout = (err as { stdout?: string }).stdout;
      if (!stdout) continue;
      try {
        for (const r of JSON.parse(stdout) as Row[]) {
          if (!r.SourceFile) continue;
          out.set(r.SourceFile.normalize("NFC"), { make: r.Make?.trim() || null, capturedAt: parseCaptured(r.DateTimeOriginal) ?? parseCaptured(r.CreateDate) ?? null });
        }
      } catch {
        /* nothing usable */
      }
    }
  }
  return out;
}

/**
 * Fills the camera make of files exiftool gave none for (or all of them when exiftool is not installed) from the files
 * themselves: ffprobe's container tags for videos, the EXIF block for photos. Changes `exif` in place; a file that
 * cannot be read is simply left without a make (the folder rule then decides).
 */
export async function fillMakes(root: string, files: ReadonlyArray<{ rel: string; kind: string }>, exif: Map<string, ExifInfo>, concurrency = 4): Promise<number> {
  const todo = files.filter((f) => !exif.get(f.rel)?.make);
  let next = 0;
  let found = 0;
  const lane = async () => {
    while (next < todo.length) {
      const f = todo[next++];
      const make = await makeFromLocalFile(join(root, f.rel), f.kind);
      if (!make) continue;
      found++;
      exif.set(f.rel, { capturedAt: exif.get(f.rel)?.capturedAt ?? null, make });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, lane));
  return found;
}
