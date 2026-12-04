/**
 * Pure rules for scripts/people-backfill.ts (no server, database or file imports): which assets the face matcher can
 * read at all, and how a local `--refs` folder maps to the brand's people.
 */
import { R2_URI_PREFIX } from "@/lib/storage/r2";

/** Why an asset was not looked at because there is no file of ours behind it (an Instagram post's page link, say). */
export const NOT_A_FILE_REASON = "not a file we hold";

const MEDIA_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|jpe?g|png|webp|gif|heic|heif|avif)$/i;

/** A link that points straight at a media file (by the end of its path, ignoring any query), not at a web page. */
export function isDirectMediaUrl(url: string | null | undefined): boolean {
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    return MEDIA_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export interface SourceFacts {
  storageUrl: string | null;
  thumbnailUrl: string | null;
  /** Whether the tagging picture (the contact sheet, lib/storage/keys.ts frameKey) exists in R2. */
  sheetStored: boolean;
}

/**
 * How the matcher can read an asset:
 *   file     the file itself (r2://, or a direct link to a media file): read it the usual way;
 *   picture  no file of ours, but a stored thumbnail or tagging picture: use that one picture as a photo-style check;
 *   skip     nothing to read (a page link such as an Instagram post): skipped and reported, never counted as failed.
 */
export type BackfillSource = { use: "file" } | { use: "picture" } | { use: "skip"; reason: string };

export function classifySource(facts: SourceFacts): BackfillSource {
  const url = facts.storageUrl;
  if ((url && url.startsWith(R2_URI_PREFIX)) || isDirectMediaUrl(url)) return { use: "file" };
  // A post imported from Instagram keeps its cover picture at a direct https link (not in R2): that is a picture we hold too.
  if (facts.sheetStored || (facts.thumbnailUrl && facts.thumbnailUrl.startsWith(R2_URI_PREFIX)) || /^https:\/\//i.test(facts.thumbnailUrl ?? "")) return { use: "picture" };
  return { use: "skip", reason: NOT_A_FILE_REASON };
}

/** Image types the matcher (OpenCV) reads from a `--refs` folder. */
export const REF_IMAGE = /\.(jpe?g|png|webp|bmp)$/i;

export interface RefsFolder {
  /** The subfolder's name: the person's name. */
  name: string;
  /** The files in it (any names; non-images are ignored here). */
  files: string[];
}

export interface RefsPlan {
  /** Image files per person id. */
  byPerson: Map<string, string[]>;
  /** Subfolder names that are not one of the brand's people. */
  unknown: string[];
}

const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** Hidden files (.DS_Store) and non-images are left out; a person's files keep their given order. */
export function planRefs(folders: readonly RefsFolder[], people: ReadonlyArray<{ id: string; name: string }>): RefsPlan {
  const byPerson = new Map<string, string[]>();
  const unknown: string[] = [];
  for (const folder of folders) {
    const person = people.find((p) => same(p.name, folder.name));
    if (!person) {
      unknown.push(folder.name);
      continue;
    }
    const images = folder.files.filter((f) => REF_IMAGE.test(f) && !(f.split("/").pop() ?? f).startsWith("."));
    if (images.length) byPerson.set(person.id, [...(byPerson.get(person.id) ?? []), ...images]);
  }
  return { byPerson, unknown };
}

/** The error for unknown `--refs` subfolders, listing the brand's people. */
export function unknownRefsMessage(unknown: readonly string[], people: ReadonlyArray<{ name: string }>): string {
  return `--refs has folders that are not people of this brand: ${unknown.map((n) => `"${n}"`).join(", ")}. The brand's people: ${people.map((p) => p.name).join(", ")}.`;
}
