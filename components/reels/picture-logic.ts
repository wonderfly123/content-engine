import type { ReelCutView } from "@/lib/reels/stores/types";

/** The parts of a cut these decisions read: a test can pass a plain object. */
export type PieceLike = Pick<ReelCutView, "kind" | "slides" | "ref">;

/** A carousel or a single picture post (anything that is not a video). */
export const isPicture = (cut: Pick<ReelCutView, "kind">): boolean => cut.kind === "carousel" || cut.kind === "image";

/** Which review screen a row gets: pictures have their own, a row with no kind is a video. */
export const reviewScreen = (cut: Pick<ReelCutView, "kind">): "picture" | "video" => (isPicture(cut) ? "picture" : "video");

/** One slide's picture, or the small list picture (`thumb.jpg`). */
export const slideUrl = (cut: Pick<ReelCutView, "ref">, file: string): string => `/api/reels/media?${new URLSearchParams({ ref: cut.ref, file }).toString()}`;
export const THUMB_NAME = "thumb.jpg";

/** "Carousel · 5 pictures" or "Single picture". */
export const pictureSubtitle = (cut: Pick<ReelCutView, "kind" | "slides">): string =>
  cut.kind === "image" ? "Single picture" : `Carousel · ${cut.slides.length} pictures`;

/** The line under Approve and schedule. */
export const postsToLine = (cut: Pick<ReelCutView, "kind" | "slides">): string =>
  cut.kind === "image" ? "Posts to Instagram as a single picture" : `Posts to Instagram as a carousel of ${cut.slides.length} pictures`;

/** "carousel" / "picture post": the scheduled state's word where a video says trial or normal Reel. */
export const pictureTypeLabel = (cut: Pick<ReelCutView, "kind">): string => (cut.kind === "image" ? "picture post" : "carousel");

export const slideAlt = (index: number, total: number, title: string): string => `Slide ${index + 1} of ${total}: ${title}`;

/** The previous or next slide index, stopping at both ends. */
export const stepSlide = (index: number, delta: number, total: number): number => Math.min(Math.max(index + delta, 0), Math.max(total - 1, 0));

/** What a picture piece sends to schedule: exactly these three fields, no mode, cover or opening text. */
export function pictureScheduleBody(cut: Pick<ReelCutView, "ref">, caption: string, whenLocal: string): { ref: string; caption: string; when: string } {
  return { ref: cut.ref, caption, when: new Date(whenLocal).toISOString() };
}

/** Accept for a picture piece sends only the ref: no trim, voice or opening-text fields. */
export function pictureAcceptForm(cut: Pick<ReelCutView, "ref">): FormData {
  const form = new FormData();
  form.set("ref", cut.ref);
  // Accept takes a voice-over choice and opening text for every cut; a picture piece has neither.
  form.set("voice", "0");
  form.set("hook", "");
  return form;
}
