/**
 * The music tools: search the workspace's own Epidemic Sound account and get a download link for a
 * track, for a teammate's local Claude Code editing a brand. The key is the BRAND'S workspace's and
 * never leaves the server; the model sees results, a signed link and the file name to save it under.
 * Each person has a daily share (lib/mcp/usage.ts). Both tools are brand-scoped and sit behind the
 * `reels` switch.
 */
import { z } from "zod";
import { AccessError } from "@/lib/auth/workspace";
import { getCredentialState } from "@/lib/credentials/store";
import { EpidemicClient, EpidemicError, recordingIdSchema, trackFilename, type Track } from "@/lib/music/epidemic-client";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";
import { limitMessage, refundUsage, takeUsage, type UsageKind } from "../usage";

export const NOT_CONNECTED =
  "Epidemic Sound is not connected for this organization. An organization admin can connect it in Settings → Integrations; use the brand's saved music for now.";
export const KEY_FAILING =
  "This organization's Epidemic Sound key was not accepted the last time it was checked. An organization admin can replace it in Settings → Integrations; use the brand's saved music for now.";

/** What the tools need from outside; tests pass fakes. */
export interface MusicDeps {
  keyFor(workspaceId: string): Promise<{ secret: string; failing: boolean } | null>;
  clientFor(key: string): Pick<EpidemicClient, "search" | "lookup" | "downloadUrl">;
  take: typeof takeUsage;
  refund: typeof refundUsage;
}

export const realMusicDeps: MusicDeps = {
  keyFor: (workspaceId) => getCredentialState(workspaceId, "epidemic_sound"),
  clientFor: (key) => new EpidemicClient(key),
  take: takeUsage,
  refund: refundUsage,
};

const refuse = (message: string) => new AccessError(403, message);

/** Runs `work` with the brand's workspace's client and one slot of the person's share. */
async function withEpidemic<T>(
  deps: MusicDeps,
  ctx: ToolContext,
  kind: UsageKind,
  what: string,
  work: (client: ReturnType<MusicDeps["clientFor"]>, left: number) => Promise<T>,
): Promise<T> {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  const state = await deps.keyFor(ctx.brand.workspaceId);
  if (!state) throw refuse(NOT_CONNECTED);
  if (state.failing) throw refuse(KEY_FAILING);
  const slot = await deps.take({ workspaceId: ctx.brand.workspaceId, userId: ctx.user.userId, kind });
  if (!slot.ok) throw refuse(limitMessage(what, slot.limit, slot.retryAt));
  try {
    return await work(deps.clientFor(state.secret), slot.left);
  } catch (err) {
    await deps.refund(slot.slotId);
    if (err instanceof EpidemicError) throw refuse(err.message);
    throw err;
  }
}

const curlLine = (file: string, url: string) => `curl -fsSL -o "music/${file}" "${url}"`;

/** One track and its signed download link, from the client: what get_music_download and a cloud render both need. */
async function lookupDownload(client: ReturnType<MusicDeps["clientFor"]>, recordingId: string) {
  const id = recordingId.toLowerCase();
  const track: Track | null = await client.lookup(id);
  if (!track) throw new EpidemicError("Epidemic Sound has no track with that id. Use an id from search_music.");
  const downloadUrl = await client.downloadUrl(id);
  return { id, track, downloadUrl, file: trackFilename(track.title, id) };
}

/**
 * A download link for a track, through the same path as get_music_download: the brand's workspace's key, and one slot of
 * the caller's daily music downloads. For a cloud render, which fetches the track itself (lib/mcp/tools/cloud-build.ts).
 */
export const musicDownloadLink = (ctx: ToolContext, recordingId: string, deps: MusicDeps = realMusicDeps) =>
  withEpidemic(deps, ctx, "music_download", "music downloads", async (client, left) => ({ ...(await lookupDownload(client, recordingId)), left }));

export function createMusicTools(deps: MusicDeps = realMusicDeps) {
  const searchMusic = defineTool({
    name: "search_music",
    title: "Search Epidemic Sound",
    description:
      "Searches the organization's own Epidemic Sound account for music (mood, genre, feel in a few plain words). Returns up to 10 tracks " +
      "(id, title, artist, bpm, seconds, tags) and how many searches you have left today. Pick one, then call get_music_download with its id.",
    feature: "reels",
    mode: "read",
    brandScoped: true,
    input: {
      term: z.string().trim().min(2, "Give a few words for the mood, genre or feel.").max(120).describe("A few plain words, like \"warm acoustic morning\"."),
      bpm_min: z.number().int().min(1).max(400).optional().describe("Slowest tempo."),
      bpm_max: z.number().int().min(1).max(400).optional().describe("Fastest tempo."),
      vocals: z.boolean().default(false).describe("True only when a song with singing is wanted."),
    },
    handler: (args, ctx) =>
      withEpidemic(deps, ctx, "music_search", "searches", async (client, left) => {
        const found = await client.search(args.term, { bpmMin: args.bpm_min, bpmMax: args.bpm_max, vocals: args.vocals });
        return { tracks: found.filter((t) => t.seconds), searchesLeftToday: left };
      }),
  });

  const getMusicDownload = defineTool({
    name: "get_music_download",
    title: "Get an Epidemic Sound download",
    description:
      "Gets a one-use download link for a track found with search_music, plus the file name and the exact curl line that saves it into the job's music/ folder. " +
      "The link is short-lived: run the curl line right away. Pass the same track as `music` to start_cut_upload when the cut uses it.",
    feature: "reels",
    mode: "read",
    brandScoped: true,
    input: { recording_id: recordingIdSchema.describe("A track's id from search_music.") },
    handler: (args, ctx) =>
      withEpidemic(deps, ctx, "music_download", "music downloads", async (client, left) => {
        const { id, track, downloadUrl, file } = await lookupDownload(client, args.recording_id);
        return {
          file,
          downloadUrl,
          title: track.title,
          artist: track.artist,
          bpm: track.bpm,
          seconds: track.seconds,
          recordingId: id,
          expiresNote: "The link is signed and works for a short time only. Save the file now; do not share the link.",
          save: curlLine(file, downloadUrl),
          downloadsLeftToday: left,
          next: "After saving, use music/<file> like any other track. When you upload the cut, pass music: { source: \"epidemic_sound\", recording_id, title, artist, file } to start_cut_upload.",
        };
      }),
  });

  return [searchMusic, getMusicDownload];
}

export const musicTools = createMusicTools();
