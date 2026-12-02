/**
 * Walks the import folder and lists its photos and videos with what the folder rules say about each. Never leaves
 * the folder: symbolic links are not followed (counted and ignored), dot-folders and dot-files are ignored, and
 * every path is checked to sit inside the folder before it is recorded.
 *
 * The event of a file is its DEEPEST event-named folder, merged through the config's aliases; files sitting directly
 * in a container folder (one that holds event folders) belong to no event and are left out. Capture times come from
 * each folder's manifest.csv here (EXIF is added by enrich()).
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { LibraryConfig } from "@/lib/library-import/config";
import { captureSourceFor, kindFor, resolveFolders } from "@/lib/library-import/folders";
import { manifestPath, parseManifest } from "@/lib/library-import/manifest";
import { classifyFile, isHidden, relativeInside } from "@/lib/library-import/paths";
import type { ScannedFile } from "@/lib/library-import/plan";
import type { ExifInfo } from "./exif";

export interface ScanResult {
  /** Absolute path of the folder, symbolic links resolved (the one place that may name it). */
  root: string;
  files: ScannedFile[];
  /** Files and folders left out, by reason. */
  ignored: Record<string, number>;
  /** Capture times read from manifests. */
  manifestTimes: number;
}

export async function scanFolder(dir: string, onlyPrefix: string, cfg: LibraryConfig): Promise<ScanResult> {
  const root = await realpath(dir);
  const ignored: Record<string, number> = {};
  const note = (why: string, n = 1) => {
    ignored[why] = (ignored[why] ?? 0) + n;
  };
  const media: Array<{ rel: string; bytes: number; name: string; dirSegments: string[]; type: Extract<ReturnType<typeof classifyFile>, { type: unknown }>["type"] }> = [];
  const manifests: Array<{ dirRel: string; abs: string }> = [];
  const eventDirs: string[] = [];

  async function walk(abs: string, segments: string[]): Promise<void> {
    const entries = await readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const child = join(abs, e.name);
      if (isHidden(e.name)) {
        if (e.isFile()) note(e.name === ".DS_Store" ? ".DS_Store files" : "hidden files");
        else note("hidden folders");
        continue;
      }
      if (e.isSymbolicLink()) {
        note("symbolic links");
        continue;
      }
      if (e.isDirectory()) {
        // At the top level only the folders the run asked for are walked at all.
        if (segments.length === 0 && onlyPrefix && !e.name.startsWith(onlyPrefix)) continue;
        const next = [...segments, e.name];
        if (cfg.eventFolder.test(e.name.normalize("NFC").trim())) eventDirs.push(next.join("/"));
        await walk(child, next);
        continue;
      }
      if (!e.isFile()) {
        note("not a regular file");
        continue;
      }
      if (e.name.toLowerCase() === cfg.manifestFileName.toLowerCase()) {
        manifests.push({ dirRel: segments.join("/"), abs: child });
        continue;
      }
      const c = classifyFile(e.name);
      if ("skip" in c) {
        note(c.skip);
        continue;
      }
      const rel = relativeInside(root, child);
      media.push({ rel, bytes: (await lstat(child)).size, name: e.name, dirSegments: segments, type: c.type });
    }
  }
  await walk(root, []);

  // A folder that holds event folders is a container, not an event.
  const containers = new Set(eventDirs.flatMap((d) => eventDirs.filter((o) => o.startsWith(`${d}/`)).length > 0 ? [d] : []));

  const times = new Map<string, string>();
  for (const m of manifests) {
    let text: string;
    try {
      text = await readFile(m.abs, "utf8");
    } catch {
      note("manifests that could not be read");
      continue;
    }
    for (const row of parseManifest(text)) {
      const p = manifestPath(m.dirRel, row.file);
      if (p && row.capturedAt) times.set(p, row.capturedAt);
    }
  }
  if (manifests.length) note("manifest.csv files (read for capture times)", manifests.length);

  const files: ScannedFile[] = [];
  for (const m of media) {
    const r = resolveFolders(cfg, m.dirSegments);
    const base = { rel: m.rel, bytes: m.bytes, type: m.type };
    if (!r) {
      files.push({ ...base, kind: m.type.kind, event: null, section: "events", captureSource: cfg.defaultCaptureSource, containerSource: null, capturedAt: times.get(m.rel) ?? null });
      continue;
    }
    if (containers.has(r.eventDir)) {
      note("files directly in a container folder");
      continue;
    }
    files.push({
      ...base,
      kind: kindFor(cfg, m.dirSegments, m.name, m.type.kind),
      event: { name: r.name, folderMonth: r.folderMonth, canonicalFolder: r.canonicalFolder, fromAlias: r.fromAlias },
      section: r.section,
      captureSource: captureSourceFor(cfg, null, r.containerSource),
      containerSource: r.containerSource,
      capturedAt: times.get(m.rel) ?? null,
    });
  }
  return { root, files, ignored, manifestTimes: times.size };
}

/**
 * Adds what the files themselves say: the capture time when no manifest gave one (EXIF), and the camera make, which
 * decides the capture source (Apple = iphone, a camera brand = pro_camera) before the folder rules do.
 */
export function enrich(files: ScannedFile[], exif: ReadonlyMap<string, ExifInfo>, cfg: LibraryConfig): ScannedFile[] {
  return files.map((f) => {
    const x = exif.get(f.rel);
    if (!x) return f;
    return { ...f, capturedAt: f.capturedAt ?? x.capturedAt, captureSource: captureSourceFor(cfg, x.make, f.containerSource) };
  });
}
