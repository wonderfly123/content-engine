/**
 * What the cloud editor's job carries for a brand, for a local Claude Code to edit with: the brand's
 * name and voice, the standing instructions, the compiled editor style, and the active music with
 * short-lived download links. Built from the same functions lib/editor/submit.ts uses for a cloud job
 * (brandVoice, brandStyleFile, musicForJob), so a change in Settings reaches both. Never returns storage keys.
 */
import { eq } from "drizzle-orm";
import { listCredentials } from "@/lib/credentials/store";
import { db, schema } from "@/lib/db";
import { brandVoice } from "@/lib/editor/brand-voice";
import { musicForJob } from "@/lib/editor/submit";
import { brandStyleFile } from "@/lib/editor/style-store";

/** At most this many tracks come back (the cloud job sends up to 200; a local run does not need them all). */
export const MAX_BRIEF_TRACKS = 30;
/** How long a track's download link works. */
export const BRIEF_LINK_SECONDS = 60 * 60;
const AUDIO_EXT = [".mp3", ".m4a", ".aac", ".wav"];

/** The file name a track gets in music/: NN-<safe title>.<ext>, the same rule as workers/editor/contract.py music_filenames. */
export function musicFileName(index: number, title: string, url: string): string {
  const path = url.split("?")[0].toLowerCase();
  const ext = AUDIO_EXT.find((e) => path.endsWith(e)) ?? ".mp3";
  const stem =
    title
      .normalize("NFKD")
      .replace(/[^\x00-\x7f]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 50) || "track";
  return `${String(index).padStart(2, "0")}-${stem}${ext}`;
}

export interface BriefTrack {
  file: string;
  title: string;
  seconds: number;
  bpm: number | null;
  firstBeat: number | null;
  beatStrength: number | null;
  loudestFrom: number | null;
  downloadUrl: string;
}

export interface EditBrief {
  brand: { slug: string; name: string; voice: string };
  /** The workspace's standing instructions for the editor (the app sends none for ordinary chat jobs). */
  instructions: string;
  request: string | null;
  style: null | { text: string; saveAs: string; use: string };
  /** True when the brand's workspace has an Epidemic Sound key that is not marked bad: search_music and get_music_download will work. */
  epidemicSound: boolean;
  music: BriefTrack[];
  next: string;
}

export async function buildEditBrief(brand: { id: string; slug: string; name: string; workspaceId: string }, request?: string): Promise<EditBrief> {
  const [row] = await db.select().from(schema.brands).where(eq(schema.brands.id, brand.id)).limit(1);
  if (!row) throw new Error("A brand-scoped tool ran for a brand that no longer exists.");
  const [style, tracks, credentials] = await Promise.all([
    brandStyleFile(brand.id, row.name).catch(() => null),
    musicForJob(brand.id, brand.workspaceId, "mcp-brief", BRIEF_LINK_SECONDS),
    listCredentials(brand.workspaceId).catch(() => []),
  ]);
  const epidemic = credentials.find((c) => c.provider === "epidemic_sound");
  const music = tracks.slice(0, MAX_BRIEF_TRACKS).map((t, i) => ({
    file: musicFileName(i + 1, t.title, t.url),
    title: t.title,
    seconds: t.seconds,
    bpm: t.bpm,
    firstBeat: t.firstBeat,
    beatStrength: t.beatStrength,
    loudestFrom: t.loudestFrom,
    downloadUrl: t.url,
  }));
  return {
    brand: { slug: row.slug, name: row.name, voice: brandVoice(row) },
    instructions: "",
    request: request?.trim() || null,
    style: style
      ? {
          text: style,
          saveAs: "style.md",
          use: "Save this as style.md next to job.json and read it right after the brief. Where it differs from intake.md, hooks.md, captions.md or the profiles, it wins; the request still wins over it.",
        }
      : null,
    epidemicSound: Boolean(epidemic?.connected && epidemic.status !== "failing"),
    music,
    next: music.length
      ? "Write job.json from this, then download each track: curl -fsSL -o music/<file> <downloadUrl> (links work for one hour). List in job.json only the tracks that arrived."
      : "This brand has no music tracks, so the cuts have no music. Write job.json with an empty music list.",
  };
}
