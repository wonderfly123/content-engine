/**
 * What Instagram accepts for a video Story (Meta Graph API, IG User Media reference, "Story Video Specs",
 * checked Dec 2026): MP4 or MOV, 3 to 60 seconds, 100 MB at most. A Story longer than a minute is refused by
 * Instagram when it is posted, so the app refuses it first, when the person schedules it.
 */
export const STORY_MIN_SECONDS = 3;
export const STORY_MAX_SECONDS = 60;
export const STORY_MAX_BYTES = 100 * 1024 * 1024;

/** A photo Story: a JPEG of at most 8 MB (the same reference, "Image Specs"); 9:16 recommended. */
export const STORY_MAX_PICTURE_BYTES = 8 * 1024 * 1024;
export const STORY_PICTURE_TOO_BIG = "A Story picture can be at most 8 MB. Upload a smaller one.";

/** A plain sentence saying why a video cannot be a Story, or null when it fits. Unknown values are not checked. */
export function storyProblem(video: { seconds?: number | null; sizeBytes?: number | null }): string | null {
  const { seconds, sizeBytes } = video;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) {
    if (seconds > STORY_MAX_SECONDS + 0.5) {
      return `A Story can be at most ${STORY_MAX_SECONDS} seconds and this video is ${Math.round(seconds)} seconds. Post it as a Reel, or make a shorter cut.`;
    }
    if (seconds < STORY_MIN_SECONDS - 0.5) {
      return `A Story must be at least ${STORY_MIN_SECONDS} seconds and this video is ${seconds.toFixed(1)} seconds.`;
    }
  }
  if (typeof sizeBytes === "number" && sizeBytes > STORY_MAX_BYTES) {
    return `A Story video can be at most ${Math.round(STORY_MAX_BYTES / 1024 / 1024)} MB and this one is ${Math.round(sizeBytes / 1024 / 1024)} MB.`;
  }
  return null;
}
