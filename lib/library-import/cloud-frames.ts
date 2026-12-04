/**
 * --frames=cloud for the import and re-tag scripts: after a video's original is in R2, the Cloudflare frames container
 * makes its pictures and the app's callback tags it (lib/media/describe.ts), instead of ffmpeg and Claude on this Mac.
 *
 * Cost: the tagging call happens in the app, after the callback, so this run never sees what it really cost. Each
 * video is counted against --max-cost at its estimate when it is sent, and --max-files caps how many are sent at all
 * (required in cloud mode, lib/library-import/args.ts). Pure.
 */
import { cloudflareFramesTarget } from "@/lib/assets/frames-plan";

type Env = Record<string, string | undefined>;

/** Why cloud mode cannot run here, or null when it can: the container must be set up and the app's callback https. */
export function cloudFramesProblem(env: Env): string | null {
  if (!cloudflareFramesTarget(env)) return "--frames=cloud needs CF_FRAMES_URL (https) and CF_FRAMES_SECRET in the env file (workers/frames/README.md).";
  const app = env.APP_URL?.trim();
  if (!app?.startsWith("https://")) return "--frames=cloud needs APP_URL set to the live app (https): the container calls the app back there, and the app tags the video.";
  return null;
}

/** How many videos a run may still send to the container. */
export class CloudCap {
  private sent = 0;
  private refused = 0;

  constructor(private readonly max: number) {}

  /** True and counted while under --max-files; false (and counted as left for the next run) after. */
  take(): boolean {
    if (this.sent >= this.max) {
      this.refused++;
      return false;
    }
    this.sent++;
    return true;
  }

  /** A slot taken for a video that was not sent after all (already imported, upload failed). */
  giveBack(): void {
    this.sent = Math.max(0, this.sent - 1);
  }

  get queued(): number {
    return this.sent;
  }
  get capped(): number {
    return this.refused;
  }
}
