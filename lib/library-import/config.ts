/**
 * The folder rules of an import, read from a JSON file (config/library-import/<brand>.json) and checked here:
 * what an event folder looks like, which container folders set the capture source, which duplicate folders merge
 * into one event, and which folder-name keywords put footage in a section. Pure apart from reading the file.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { captureSourceValues, sectionValues, type CaptureSource, type Section } from "@/lib/assets/vocab";

const rawSchema = z.object({
  version: z.literal(1),
  brand: z.string().min(1).optional(),
  /** A folder name "YYYY-MM Name": three groups, year, month, name. */
  eventFolderPattern: z.string().min(1),
  manifestFileName: z.string().min(1).default("manifest.csv"),
  containers: z.array(z.object({ folder: z.string().min(1), captureSource: z.enum(captureSourceValues) })).default([]),
  defaultCaptureSource: z.enum(captureSourceValues).default("unknown"),
  exifMakes: z.object({ iphone: z.array(z.string()).default([]), pro_camera: z.array(z.string()).default([]) }).default({}),
  /** Reviewed cleaned names for NEW events: folder-derived name -> name to use. Filled by --write-name-map, edited by the owner. */
  eventNames: z.record(z.string().min(1), z.string().trim().min(1).max(160)).default({}),
  aliases: z.array(z.object({ canonical: z.string().min(1), aliases: z.array(z.string().min(1)).min(1) })).default([]),
  sections: z.array(z.object({ section: z.enum(sectionValues), keywords: z.array(z.string().min(1)).min(1) })).default([]),
  /** Which still files are logos or designed pieces (graphics): first matching rule wins; anything else is an image. */
  kinds: z
    .array(
      z.object({
        kind: z.enum(["logo", "graphic"]),
        folderKeywords: z.array(z.string().min(1)).default([]),
        fileKeywords: z.array(z.string().min(1)).default([]),
        /** Lower-case extensions the rule applies to; empty = any still file. */
        extensions: z.array(z.string().min(1).transform((e) => e.toLowerCase().replace(/^\./, ""))).default([]),
      }),
    )
    .default([]),
});

/** Case, accents' composition and runs of spaces do not matter when comparing folder names. */
export const norm = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export interface LibraryConfig {
  eventFolder: RegExp;
  manifestFileName: string;
  /** Normalised container name (the part after the month, or the whole folder name) -> source. */
  containers: Map<string, CaptureSource>;
  defaultCaptureSource: CaptureSource;
  /** Lower-case camera make -> source. */
  makes: Map<string, CaptureSource>;
  /** Normalised alias folder name -> canonical folder name as written. */
  aliases: Map<string, string>;
  /** Normalised folder-derived name -> reviewed cleaned name. */
  eventNames: Map<string, string>;
  sections: Array<{ section: Section; keywords: string[] }>;
  kinds: Array<{ kind: "logo" | "graphic"; folderKeywords: string[]; fileKeywords: string[]; extensions: string[] }>;
}

export function parseConfig(raw: unknown): LibraryConfig {
  const c = rawSchema.parse(raw);
  let eventFolder: RegExp;
  try {
    eventFolder = new RegExp(c.eventFolderPattern, "u");
  } catch {
    throw new Error("eventFolderPattern is not a valid regular expression.");
  }
  // The pattern must give the year, the month and the name, in that order, so the code can read them.
  const probe = eventFolder.exec("2026-05 Probe Name");
  if (!probe || probe[1] !== "2026" || probe[2] !== "05" || probe[3] !== "Probe Name") {
    throw new Error('eventFolderPattern must capture (year)(month)(name) in a folder named like "2026-05 Probe Name".');
  }
  const aliases = new Map<string, string>();
  for (const a of c.aliases) {
    if (!eventFolder.test(a.canonical)) throw new Error(`Alias target "${a.canonical}" is not an event folder name.`);
    for (const alias of a.aliases) {
      if (!eventFolder.test(alias)) throw new Error(`Alias "${alias}" is not an event folder name.`);
      if (norm(alias) === norm(a.canonical)) throw new Error(`Alias "${alias}" is its own canonical name.`);
      const key = norm(alias);
      if (aliases.has(key) && aliases.get(key) !== a.canonical) throw new Error(`Alias "${alias}" is listed under two canonical names.`);
      aliases.set(key, a.canonical);
    }
  }
  for (const target of aliases.values()) if (aliases.has(norm(target))) throw new Error(`"${target}" is both a canonical name and an alias; chains are not allowed.`);
  const makes = new Map<string, CaptureSource>();
  for (const [source, list] of [["iphone", c.exifMakes.iphone], ["pro_camera", c.exifMakes.pro_camera]] as const) for (const m of list) makes.set(m.toLowerCase(), source);
  return {
    eventFolder,
    manifestFileName: c.manifestFileName,
    containers: new Map(c.containers.map((x) => [norm(x.folder), x.captureSource])),
    defaultCaptureSource: c.defaultCaptureSource,
    makes,
    aliases,
    eventNames: new Map(Object.entries(c.eventNames).map(([k, v]) => [norm(k), v])),
    sections: c.sections.map((s) => ({ section: s.section, keywords: s.keywords.map((k) => k.toLowerCase()) })),
    kinds: c.kinds,
  };
}

export async function loadConfig(path: string): Promise<LibraryConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`Cannot read the config file ${path}.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON.`);
  }
  try {
    return parseConfig(json);
  } catch (err) {
    throw new Error(`${path}: ${err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (err as Error).message}`);
  }
}
