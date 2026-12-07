/**
 * Reads the batch's output folder: `<dir>/copies/<asset id>.json` (the sidecar) and `<dir>/copies/<asset id>.mp4` (the
 * copy, absent for "keep as is"). Only `<uuid>.json` and `<uuid>.mp4` are looked at; anything else there (LUT files,
 * trial encodes) is counted as ignored. Reads files only; ffprobe runs on the copies (local, no network).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CopyEntry, CopyProbe } from "./plan";
import { parseSidecar } from "./sidecar";

const run = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Prober = (file: string) => Promise<CopyProbe>;

const rate = (v: string | undefined): number | null => {
  const [n, d] = (v ?? "").split("/").map(Number);
  return n > 0 && d > 0 ? n / d : null;
};

/** ffprobe on one local file: length, frame rate and displayed size (rotation applied). */
export const ffprobeCopy: Prober = async (file) => {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation:format=duration", "-of", "json", file], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  const j = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; side_data_list?: Array<{ rotation?: number }> }>; format?: { duration?: string } };
  const s = j.streams?.[0];
  const duration = Number(j.format?.duration);
  if (!s || !Number.isFinite(duration) || duration <= 0) throw new Error("no video stream or no length");
  const quarter = Math.abs(Number(s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0)) % 180 === 90;
  return { durationSec: duration, fps: rate(s.avg_frame_rate) ?? rate(s.r_frame_rate), width: (quarter ? s.height : s.width) ?? null, height: (quarter ? s.width : s.height) ?? null };
};

/** MD5 of a local file, streamed (lowercase hex, as assets.content_md5). */
export function md5OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("md5");
    createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
}

export interface Scan {
  copiesDir: string;
  entries: CopyEntry[];
  /** Files that are not `<uuid>.json` / `<uuid>.mp4`, by extension. */
  ignored: Record<string, number>;
}

/** Scans `<dir>/copies`. `only` (lowercase ids) limits it to those assets. */
export async function scanCopies(dir: string, opts: { only?: ReadonlySet<string>; probe?: Prober } = {}): Promise<Scan> {
  const copiesDir = join(dir, "copies");
  const probe = opts.probe ?? ffprobeCopy;
  const names = await readdir(copiesDir);
  const ids = new Set<string>();
  const ignored: Record<string, number> = {};
  const present = new Set(names);
  for (const name of names) {
    const m = /^(.+)\.(json|mp4)$/.exec(name);
    const id = m?.[1].toLowerCase();
    if (!m || !id || !UUID.test(id) || m[1] !== id) {
      const ext = /\.[^.]+$/.exec(name)?.[0] ?? "(none)";
      ignored[ext] = (ignored[ext] ?? 0) + 1;
      continue;
    }
    if (!opts.only || opts.only.has(id)) ids.add(id);
  }
  const entries: CopyEntry[] = [];
  for (const id of [...ids].sort()) {
    const e: CopyEntry = { id, sidecar: null, sidecarError: null, copyPath: null, copyBytes: null, probe: null, probeError: null };
    if (!present.has(`${id}.json`)) e.sidecarError = "no sidecar";
    else {
      try {
        const parsed = parseSidecar(JSON.parse(await readFile(join(copiesDir, `${id}.json`), "utf8")));
        if (parsed.ok) e.sidecar = parsed.sidecar;
        else e.sidecarError = parsed.error;
      } catch (err) {
        e.sidecarError = `unreadable: ${(err as Error).message.slice(0, 120)}`;
      }
    }
    if (present.has(`${id}.mp4`)) {
      e.copyPath = join(copiesDir, `${id}.mp4`);
      e.copyBytes = (await stat(e.copyPath)).size;
      try {
        e.probe = await probe(e.copyPath);
      } catch (err) {
        e.probeError = (err as Error).message.slice(0, 200);
      }
    }
    entries.push(e);
  }
  return { copiesDir, entries, ignored };
}
