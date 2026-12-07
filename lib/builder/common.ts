/** What the builder cloud jobs (lib/builder) share: the caller's scope, the plain refusals, and the keys of a job's files. */
import { AccessError } from "@/lib/auth/workspace";
import { RENDER_NOT_SET_UP, builderRenderTarget, type RenderTarget } from "@/lib/media/render-worker";
import { buildBuilderJobKey } from "@/lib/storage/keys";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

/** The brand a builder call is for, and who is calling. `slug` picks the brand's text palette. */
export interface BuilderScope {
  workspaceId: string;
  brandId: string;
  slug: string;
  userId: string;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Presigned links handed to the render service or to the builder: an hour, like every other link here. */
export const BUILDER_LINK_SECONDS = 60 * 60;
/** The most an uploaded audio file may be. */
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
/** How often a builder should ask again. */
export const POLL_HINT = "Ask again with get_cloud_job in about 15 seconds.";

export const refuse = (message: string) => new AccessError(403, message);

/** The render service's address and key, or the plain refusal when cloud rendering is not set up. */
export function requireTarget(): RenderTarget {
  const target = builderRenderTarget();
  if (!target) throw refuse(RENDER_NOT_SET_UP);
  return target;
}

/** Turns a storage failure into a sentence a builder can read. */
export async function withStorage<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) throw refuse("File storage is not set up on this app yet, so cloud jobs cannot run.");
    if (err instanceof StorageRequestError) throw refuse("File storage did not answer. Try again in a moment.");
    throw err;
  }
}

/** The keys of one job's files (derived here from the scope; nothing a builder sends becomes part of a key but the job id). */
export const jobKey = (scope: BuilderScope, jobId: string, file: string): string =>
  buildBuilderJobKey({ workspaceId: scope.workspaceId, brandId: scope.brandId, jobId, file });
export const sheetFile = (index: number): string => `sheet-${String(index).padStart(2, "0")}.jpg`;
