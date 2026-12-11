import { COVER_PHOTO_FILE, type ReelCutView } from "@/lib/reels/stores/types";

/** The parts of a cut these decisions read: a test can pass a plain object. */
export type PieceLike = Pick<ReelCutView, "kind" | "slides" | "ref">;

/** A carousel or a single picture post (anything that is not a video). */
export const isPicture = (cut: Pick<ReelCutView, "kind">): boolean => cut.kind === "carousel" || cut.kind === "image";

/** Which review screen a row gets: pictures have their own, a row with no kind is a video. */
export const reviewScreen = (cut: Pick<ReelCutView, "kind">): "picture" | "video" => (isPicture(cut) ? "picture" : "video");

/**
 * One slide's picture, or the small list picture (`thumb.jpg`). `clean`: the slide without its text, for editing the text
 * over it. `v` (the slide's stamp, ignored by the server) changes when the picture is replaced, so the browser loads it again.
 */
export const slideUrl = (cut: Pick<ReelCutView, "ref"> & Partial<Pick<ReelCutView, "slideStamps">>, file: string, clean = false): string => {
  const v = cut.slideStamps?.[file];
  return `/api/reels/media?${new URLSearchParams({ ref: cut.ref, file, ...(clean ? { clean: "1" } : {}), ...(v ? { v } : {}) }).toString()}`;
};

/** The frame's shape for a cut's slides (width / height): their own, from 1.91:1 to 4:5, or 4:5 when not known. */
export function slideAspect(cut: Pick<ReelCutView, "slideSize">): number {
  const s = cut.slideSize;
  if (!s || !(s.width > 0) || !(s.height > 0)) return 4 / 5;
  return Math.min(1.91, Math.max(4 / 5, s.width / s.height));
}
export const THUMB_NAME = "thumb.jpg";

/**
 * A video cut's cover photo (a library photo chosen as its cover) through the media route, or null when it has none.
 * `photo` (ignored by the server) gives each photo its own address, so picking another one loads it again.
 */
export const coverPhotoUrl = (cut: Pick<ReelCutView, "ref" | "coverAssetId">): string | null =>
  cut.coverAssetId ? `/api/reels/media?${new URLSearchParams({ ref: cut.ref, file: COVER_PHOTO_FILE, photo: cut.coverAssetId }).toString()}` : null;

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

/** What a picture piece sends to schedule: the cut, caption and time (and its collaborators and people tagged when it has any); no mode, cover or opening text. */
export function pictureScheduleBody(
  cut: Pick<ReelCutView, "ref">,
  caption: string,
  whenLocal: string,
  collaborators: string[] = [],
  userTags: string[] = [],
): { ref: string; caption: string; when: string; collaborators?: string[]; userTags?: string[] } {
  return { ref: cut.ref, caption, when: new Date(whenLocal).toISOString(), ...(collaborators.length > 0 ? { collaborators } : {}), ...(userTags.length > 0 ? { userTags } : {}) };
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
