import { isPictureStory } from "@/lib/reels/slide-frame";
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

/** The frame's shape for a cut's slides (width / height): their own, from 1.91:1 to 4:5, or 4:5 when not known; 9:16 for a photo Story. */
export function slideAspect(cut: Pick<ReelCutView, "slideSize"> & { kind?: ReelCutView["kind"] }): number {
  const s = cut.slideSize;
  if (isPictureStory(cut)) return 9 / 16;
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

/** What the piece is: "Story" (a photo Story), "Single picture" or "Carousel". */
export const pictureWhere = (cut: Pick<ReelCutView, "kind"> & { slideSize?: ReelCutView["slideSize"] }): string =>
  isPictureStory(cut) ? "Story" : cut.kind === "image" ? "Single picture" : "Carousel";

/** "Carousel · 5 pictures", "Single picture" or "Photo Story". */
export const pictureSubtitle = (cut: Pick<ReelCutView, "kind" | "slides"> & { slideSize?: ReelCutView["slideSize"] }): string =>
  isPictureStory(cut) ? "Photo Story" : cut.kind === "image" ? "Single picture" : `Carousel · ${cut.slides.length} pictures`;

/** The line under Approve and schedule. */
export const postsToLine = (cut: Pick<ReelCutView, "kind" | "slides"> & { slideSize?: ReelCutView["slideSize"] }): string =>
  isPictureStory(cut) ? "Posts to Instagram as a Story. A Story has no caption." : cut.kind === "image" ? "Posts to Instagram as a single picture" : `Posts to Instagram as a carousel of ${cut.slides.length} pictures`;

/** "carousel" / "picture post" / "photo Story": the scheduled state's word where a video says trial or normal Reel. */
export const pictureTypeLabel = (cut: Pick<ReelCutView, "kind"> & { slideSize?: ReelCutView["slideSize"] }): string =>
  isPictureStory(cut) ? "photo Story" : cut.kind === "image" ? "picture post" : "carousel";

export const slideAlt = (index: number, total: number, title: string): string => `Slide ${index + 1} of ${total}: ${title}`;

/** The previous or next slide index, stopping at both ends. */
export const stepSlide = (index: number, delta: number, total: number): number => Math.min(Math.max(index + delta, 0), Math.max(total - 1, 0));

/**
 * What a picture piece sends to schedule: the cut, caption and time (and its collaborators and people tagged when it has
 * any); no mode, cover or opening text. A photo Story sends mode "story", an empty caption and no
 * collaborators; the people mentioned go with it.
 */
export function pictureScheduleBody(
  cut: Pick<ReelCutView, "ref"> & { kind?: ReelCutView["kind"]; slideSize?: ReelCutView["slideSize"] },
  caption: string,
  whenLocal: string,
  collaborators: string[] = [],
  userTags: string[] = [],
): { ref: string; caption: string; when: string; mode?: "story"; collaborators?: string[]; userTags?: string[] } {
  if (isPictureStory(cut)) return { ref: cut.ref, caption: "", when: new Date(whenLocal).toISOString(), mode: "story", ...(userTags.length > 0 ? { userTags } : {}) };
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
