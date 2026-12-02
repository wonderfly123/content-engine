/**
 * What the folder path of a file says about it, by the config's rules: which folder is its event (the DEEPEST
 * folder named like an event, so a container such as "2026-02 iPhone Camera Roll" is never the event of the folders
 * inside it), the event's canonical name after merging duplicates, the section, the asset kind rules and the capture
 * source. Pure.
 */
import { sourceForMake } from "@/lib/assets/capture-source";
import type { CaptureSource, Section } from "@/lib/assets/vocab";
import { norm, type LibraryConfig } from "./config";

export interface ResolvedFolders {
  /** Path (from the import folder) of the folder that is the event. */
  eventDir: string;
  /** The event's canonical folder name: the alias target when this folder is a duplicate of another. */
  canonicalFolder: string;
  /** True when this folder is an alias that was merged into the canonical one. */
  fromAlias: boolean;
  /** The event's name, from the canonical folder: "Bloomingdale's - Activation". */
  name: string;
  /** "YYYY-MM" from the canonical folder's name (a fallback; capture dates win). */
  folderMonth: string;
  section: Section;
  /** The capture source a container folder sets, if any of the file's folders is one. */
  containerSource: CaptureSource | null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when the keyword appears as a whole word (or phrase) in the text. */
export const hasWord = (text: string, keyword: string): boolean => new RegExp(`(^|[^a-z0-9])${escapeRe(keyword.toLowerCase())}($|[^a-z0-9])`).test(text.normalize("NFC").toLowerCase());

/** The name part of an event folder ("2026-02 iPhone Camera Roll" -> "iPhone Camera Roll"), or the folder name itself. */
export function folderLabel(cfg: LibraryConfig, folder: string): string {
  const m = cfg.eventFolder.exec(folder.normalize("NFC").trim());
  return m ? m[3] : folder;
}

/** The first section whose keyword appears as a whole word in any folder of the path; "events" otherwise. */
export function sectionFor(cfg: LibraryConfig, segments: readonly string[]): Section {
  for (const rule of cfg.sections) {
    for (const kw of rule.keywords) if (segments.some((s) => hasWord(s, kw))) return rule.section;
  }
  return "events";
}

/** The event of a file, from the folders it sits in (not including the file name). Null when no folder is an event. */
export function resolveFolders(cfg: LibraryConfig, dirSegments: readonly string[]): ResolvedFolders | null {
  let at = -1;
  dirSegments.forEach((seg, i) => {
    if (cfg.eventFolder.test(seg.normalize("NFC").trim())) at = i;
  });
  if (at < 0) return null;
  const folder = dirSegments[at].normalize("NFC").trim();
  const canonicalFolder = cfg.aliases.get(norm(folder)) ?? folder;
  const m = cfg.eventFolder.exec(canonicalFolder)!;
  const name = m[3].replace(/\s+/g, " ").trim();
  let containerSource: CaptureSource | null = null;
  for (const seg of dirSegments) {
    const hit = cfg.containers.get(norm(folderLabel(cfg, seg))) ?? cfg.containers.get(norm(seg));
    if (hit) containerSource = hit;
  }
  return {
    eventDir: dirSegments.slice(0, at + 1).join("/"),
    canonicalFolder,
    fromAlias: canonicalFolder !== folder,
    name,
    folderMonth: `${m[1]}-${m[2]}`,
    section: sectionFor(cfg, dirSegments),
    containerSource,
  };
}

/**
 * The capture source: the camera make from the file's own metadata when it is a known one (the config's list first, then
 * the built-in one in lib/assets/capture-source.ts: Apple = iphone, a camera brand = pro_camera), else the container
 * folder's rule, else the config's default.
 */
export function captureSourceFor(cfg: LibraryConfig, make: string | null | undefined, containerSource: CaptureSource | null): CaptureSource {
  const m = make?.trim().toLowerCase();
  if (m) {
    const hit = cfg.makes.get(m) ?? [...cfg.makes].find(([k]) => m.startsWith(k))?.[1];
    if (hit) return hit;
    const known = sourceForMake(make);
    if (known) return known;
  }
  return containerSource ?? cfg.defaultCaptureSource;
}

/**
 * The asset kind the folder rules give a still file (image by default): a logo or a designed piece (graphic).
 * Photos and videos in those folders stay what they are; only vector files and PNGs in a rule's folders are
 * logos or graphics (a logo folder's PDF/SVG is read as a logo, a deck folder's PNG as a graphic).
 */
export function kindFor(cfg: LibraryConfig, segments: readonly string[], fileName: string, base: "image" | "video"): "image" | "video" | "logo" | "graphic" {
  if (base === "video") return "video";
  const ext = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  const nameOnly = fileName.slice(0, fileName.lastIndexOf("."));
  for (const rule of cfg.kinds) {
    const inFolder = rule.folderKeywords.some((kw) => segments.some((s) => hasWord(s, kw)));
    const byName = rule.fileKeywords.some((kw) => hasWord(nameOnly.replace(/[_-]+/g, " "), kw));
    const extOk = rule.extensions.length === 0 || rule.extensions.includes(ext);
    if ((inFolder && extOk) || (byName && extOk)) return rule.kind;
  }
  return "image";
}
