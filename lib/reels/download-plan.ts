/**
 * Pure rules for Download on Review and edit (lib/reels/cloud-download.ts does the database and storage work): which
 * cuts need a side render to give the reviewer what the player shows, the fingerprint of what such a render is made
 * of, and whether a stored download can be reused. No database, no storage.
 *
 * The fingerprint is taken from the render job's own inputs (the shots, the sound, and the text and captions exactly as
 * the job would send them, lib/reels/render-job.ts), so a download made from the same choices is the same video an
 * Accept would make, and any change of choice, clip or version renders afresh.
 */
import { createHash } from "node:crypto";
import type { ResolvedCaptions } from "./captions";
import { RENDER_TIMEOUT_MS } from "./cloud-clips";
import { jobCaptions, jobText } from "./render-job";
import type { CloudClip, CutText, CutVoice } from "./stores/types";

/**
 * A side render for Download on Review and edit: the current clips with the opening text, captions and voice-over the
 * reviewer has chosen, as Accept would render them, without accepting. `fingerprint` names those settings. The key
 * never leaves the server.
 */
export interface CloudDownload {
  jobId: string;
  requestedAt: string;
  by: string;
  fingerprint: string;
  key: string;
  status: "rendering" | "ready" | "failed";
  text?: CutText | null;
  voice?: CutVoice | null;
  captions?: ResolvedCaptions | null;
  sizeBytes?: number;
  error?: string;
}

export const DOWNLOAD_TOO_LONG = "The download took too long to make. Press Download again.";
export const DOWNLOAD_CHANGED = "Something on this cut changed. Press Download again.";
export const DOWNLOAD_FAILED = "The download could not be made.";

/** What a cut is, as far as Download cares. */
export interface DownloadFacts {
  picture: boolean;
  /** Shots from the library (`cut.clips`), so the cloud can render them. */
  cloudClips: boolean;
  /** Its local files are on this server: the editing computer renders it, not the cloud. */
  local: boolean;
  /** In Review and edit (not accepted yet). */
  firstReview: boolean;
  /** Cloud rendering is set up on this app. */
  renderer: boolean;
}

/**
 * Whether Download may need a side render: only a cut with cloud clips still in Review and edit, rendered in the cloud.
 * Every other cut downloads its current file as it is: Final review, scheduled and posted cuts already have their text
 * in the video, and a cut without a clip list or with local files cannot be rendered here.
 */
export const mayRenderDownload = (f: DownloadFacts): boolean => !f.picture && f.cloudClips && !f.local && f.firstReview && f.renderer;

/** What a download render is made of: the video it starts from, its sound and shots, and what it burns in or plays. */
export interface DownloadInputs {
  /** The cut's current video key (a new version always renders afresh). */
  preview: string;
  /** The sound the render plays under the shots (lib/reels/cloud-clips.ts renderAudioKey). */
  audioKey: string | null;
  list: readonly CloudClip[];
  text: CutText | null;
  voice: CutVoice | null;
  captions: ResolvedCaptions | null;
}

/** A short name for the inputs: equal for the same video, any change gives another. Keys go in only hashed. */
export function downloadFingerprint(i: DownloadInputs): string {
  const body = {
    v: 1,
    preview: i.preview,
    audio: i.audioKey,
    list: i.list.map((c) => [c.assetId.toLowerCase(), c.in, c.dur, c.speed, c.cropX ?? null, Boolean(c.sound), c.lut ?? null]),
    text: i.text ? jobText(i.text) : null,
    voice: i.voice ? [i.voice.key, i.voice.sizeBytes] : null,
    captions: i.captions ? jobCaptions(i.captions) : null,
  };
  return createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 32);
}

/** A download still being made that counts (less than 30 minutes old, like a clip edit). */
export function downloadLive(d: CloudDownload | null | undefined, now: Date): boolean {
  if (!d || d.status !== "rendering") return false;
  const at = Date.parse(d.requestedAt);
  return Number.isFinite(at) && now.getTime() - at < RENDER_TIMEOUT_MS;
}

export type DownloadStep = { step: "ready" } | { step: "rendering" } | { step: "start" } | { step: "failed"; error: string };

/**
 * What to do with the stored download for these settings. `start` is a press of Download (a new render when there is
 * no usable file); without it (the page checking on a render) nothing new starts.
 */
export function downloadStep(stored: CloudDownload | null | undefined, fingerprint: string, now: Date, start: boolean): DownloadStep {
  if (!stored || stored.fingerprint !== fingerprint) return start ? { step: "start" } : { step: "failed", error: DOWNLOAD_CHANGED };
  if (stored.status === "ready") return { step: "ready" };
  if (downloadLive(stored, now)) return { step: "rendering" };
  if (start) return { step: "start" };
  return { step: "failed", error: stored.status === "failed" ? stored.error ?? DOWNLOAD_FAILED : DOWNLOAD_TOO_LONG };
}
