/**
 * Pictures finished on a teammate's own computer (their local Claude Code), sent through the connector into the
 * Reels review pipeline as ONE piece: one picture is a single picture post (`kind: "image"`), two to ten are a
 * carousel (`kind: "carousel"`). It is an ordinary `reel_cuts` row (same row per brand, job and cut id, same
 * versions, same history) whose `cut` also carries `kind`, `slides` and `thumb`; there is no schema change.
 *
 *   start   { title, slideSizes, caption?, job?, cutId?, hookOptions?, slideText?, shape?, focus? } -> cut_ref + one-hour links for slide-01.jpg ...
 *                                                                          and thumb.jpg, and the exact commands that make and send the files
 *
 * The pictures are sent WHOLE: each scaled to cover the post's frame (portrait 1080x1350 by default, 1080x1920 for a photo Story, or the `shape`
 * asked for), never cropped to it, so the reviewer can move what shows on Review and edit (lib/reels/slide-frame.ts);
 * `focus` gives a slide's first frame. Accept cuts each slide to the frame. Older editors that still crop every slide to
 * one size inside 4:5..1.91:1 and send no `shape` keep that size as the post's shape, exactly as before.
 *
 * The pictures are sent CLEAN: words on a slide come as settings (`slideText`, at most one block per slide) that the
 * reviewer can move, resize, recolour and retype, and Accept burns them into copies (lib/reels/picture-render.ts).
 *   finish  { cutRef, focus? }                                            -> checks every file, then shows the piece on Review and edit
 *
 * Safety properties:
 *   - It lands in stage `cut_review` and nowhere else. Nothing here approves, schedules, posts or deletes a
 *     stored file; a replaced version's files stay on R2 and are kept in `history`.
 *   - The kind never changes: pictures cannot replace a video, a video cannot replace pictures, and an image
 *     row takes exactly one picture while a carousel row takes two or more.
 *   - Every key is built here from ids the server checked (lib/storage/keys.ts), one fresh upload id for the
 *     whole upload; the pending upload sits on the row, and `finish` takes the cut_ref, so another brand's or
 *     workspace's ref reads as missing.
 *   - `finish` checks EVERYTHING before it writes anything: each file arrived, each slide is the declared size,
 *     each file is a real JPEG with no Exif, XMP or IPTC (location must never be stored), each slide covers the post's
 *     frame with no side over 4096 (or, for an older editor's same-size slides inside Instagram's range, that size is
 *     the frame). A refusal leaves the row and `media_objects` untouched.
 *   - The write is one transaction on the locked row, which re-checks that this upload is still the pending
 *     one and that the cut has not been scheduled or posted meanwhile.
 * Every refusal is an AccessError with a plain sentence: the connector shows its message as is.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { startSchema, withStorage, type BrandAccess } from "@/lib/editor/external-cut";
import { storageRoom } from "@/lib/limits/storage";
import { buildReelSlideKey } from "@/lib/storage/keys";
import { StorageRequestError, headObject, presignGet, presignPut } from "@/lib/storage/r2";
import { JPEG_SCAN_BYTES, jpegMetadataMarkers, jpegSize, ratioInRange } from "./picture-scan";
import { coversFrame, frameBox, parseSlideFrame, PICTURE_MAX_SIDE, POST_SHAPES, STORY_ONE_PICTURE, type PictureSize, type PostShape } from "./slide-frame";
import { brandTextPalette } from "./brand-text-color";
import { slideTextSchema, slideTextMap } from "./picture-upload-text";
import { type ReelCutRow } from "./stores/cloud";
import { MAX_SLIDES, THUMB_FILE, isPictureKind, kindForSlides, slideFile, type CutVersion, type PendingUpload, type PictureKind, type SlideFile, type UploadedCut } from "./stores/types";
import { DEFAULT_JOB, FINISH_WITHIN_MS, UPLOAD_LINK_SECONDS, defaultCutId, name, notFound, refuse, refuseWhileScheduled, reviewUrl } from "./uploads";

const { mediaObjects, reelCuts } = schema;

export const MAX_SLIDE_BYTES = 8 * 1024 * 1024;
/** The thumbnail is a small picture for lists: it must be at least a real file and at most this big. */
export const THUMB_BOUNDS = { min: 256, max: 2 * 1024 * 1024 } as const;
export const PICTURE_CONTENT_TYPE = "image/jpeg";
const THUMB_ROOM_BYTES = THUMB_BOUNDS.max;

/** Each slide's point to keep in view (0 to 1 across and down), in slide order; null for the centre. */
const unit = z.number().min(0, "focus x and y are from 0 to 1.").max(1, "focus x and y are from 0 to 1.");
export const focusSchema = z
  .array(z.object({ x: unit, y: unit }).strict().nullable(), { message: "focus must be a list with one point (or null) per slide." })
  .max(MAX_SLIDES, `A carousel has at most ${MAX_SLIDES} pictures.`);

export const pictureSchema = z.object({
  title: startSchema.shape.title,
  slideSizes: z
    .array(z.number().int("Each number in slide_sizes must be a picture's size in bytes.").positive("Each number in slide_sizes must be a picture's size in bytes, more than 0.").max(MAX_SLIDE_BYTES, "A picture is over 8 MB. Export it smaller."), {
      message: "slide_sizes must be a list with the size in bytes of each picture.",
    })
    .min(1, "Send at least one picture: slide_sizes lists the size in bytes of each one.")
    .max(MAX_SLIDES, `A carousel has at most ${MAX_SLIDES} pictures.`),
  caption: startSchema.shape.caption,
  job: name("job").optional(),
  cutId: name("cut_id").optional(),
  hookOptions: startSchema.shape.hookOptions,
  slideText: slideTextSchema.optional(),
  shape: z.enum(["portrait", "square", "landscape", "story"], { message: "shape must be portrait, square, landscape or story." }).optional(),
  focus: focusSchema.optional(),
});
export type StartPictureUploadInput = z.input<typeof pictureSchema>;

export interface PictureUploadLink {
  file: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
}

export interface PictureUploadStarted {
  cutRef: string;
  version: number;
  kind: PictureKind;
  files: PictureUploadLink[];
  /** The ffmpeg commands that make each file from the original pictures, with every piece of metadata removed. */
  prepare: string[];
  /** The curl lines that send each prepared file. */
  upload: string[];
  expiresAt: string;
}

export interface PictureUploadFinished {
  cutRef: string;
  version: number;
  kind: PictureKind;
  slideCount: number;
  reviewUrl: string;
}

/** What `finish` needs from outside the database and storage head: a ranged read of the start of a stored file. */
export interface PictureDeps {
  readHead(key: string, bytes: number): Promise<Buffer>;
}

/** The first bytes of a stored object, by a ranged read of a short presigned link (as lib/assets/camera-make.ts does for photos). */
export async function readStoredHead(key: string, bytes: number): Promise<Buffer> {
  const res = await fetch(presignGet(key, 120), { headers: { range: `bytes=0-${bytes - 1}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new StorageRequestError("get", res.status, "RangeRead");
  // A server that ignores the range sends the whole (at most 8 MiB) file: keep only the window.
  return Buffer.from(await res.arrayBuffer()).subarray(0, bytes);
}
const realDeps: PictureDeps = { readHead: readStoredHead };

/** The filter that keeps a whole picture, scaled to cover the frame, a side past 4096 cut down to it from the centre (both sides even). */
export const wholePictureFilter = (frame: PictureSize): string =>
  `scale=${frame.width}:${frame.height}:force_original_aspect_ratio=increase,crop='trunc(min(iw,${PICTURE_MAX_SIDE})/2)*2':'trunc(min(ih,${PICTURE_MAX_SIDE})/2)*2'`;

/**
 * The commands the editor's machine runs: one per slide (the whole picture scaled to cover the post's frame, no
 * metadata), then the thumbnail: picture 1 cut to the frame's shape from the centre, 512 wide.
 */
export function prepareCommands(slideCount: number, frame: PictureSize = POST_SHAPES.portrait): string[] {
  const base = "ffmpeg -hide_banner -loglevel error -y";
  const source = (n: number) => `"<image-${String(n).padStart(2, "0")}>"`;
  const slides = Array.from({ length: slideCount }, (_, i) => `${base} -i ${source(i + 1)} -map_metadata -1 -frames:v 1 -vf "${wholePictureFilter(frame)}" -q:v 2 -update 1 "<dir>/${slideFile(i)}"`);
  const th = Math.round((512 * frame.height) / frame.width / 2) * 2;
  return [...slides, `${base} -i ${source(1)} -map_metadata -1 -frames:v 1 -vf "scale=512:${th}:force_original_aspect_ratio=increase,crop=512:${th}" -q:v 4 -update 1 "<dir>/${THUMB_FILE}"`];
}

export const uploadLine = (file: string, url: string): string => `curl -fsS -X PUT --upload-file "<dir>/${file}" -H "Content-Type: ${PICTURE_CONTENT_TYPE}" "${url}"`;

const kindName = (kind: PictureKind) => (kind === "carousel" ? "a carousel" : "a single picture post");

/** The kind rules for sending `count` pictures to a row at `version`: a video row is refused, and a picture row keeps its kind. */
function refuseWrongKind(row: Pick<ReelCutRow, "version" | "cut">, count: number): void {
  if (row.version < 1) return;
  const existing = row.cut.kind ?? "video";
  if (existing === "video") throw refuse("That cut is a video, so pictures cannot replace it. Send the video with start_cut_upload, or use a different cut_id.");
  if (existing === "image" && count !== 1) {
    throw refuse(`That cut is a single picture post, so it takes exactly one picture; you sent ${count}. Send one picture, or use a different cut_id to make a new carousel.`);
  }
  if (existing === "carousel" && count < 2) {
    throw refuse(`That cut is a carousel, so it takes two or more pictures; you sent ${count}. Send two or more, or use a different cut_id to make a new single picture post.`);
  }
}

/** Checks the details, reserves the row (or the next version of it) and returns the links to send the files to. */
export async function startPictureUpload(access: BrandAccess, input: StartPictureUploadInput): Promise<PictureUploadStarted> {
  const parsed = pictureSchema.safeParse(input);
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "Those picture details are not valid.");
  const d = parsed.data;
  if (d.shape === "story" && d.slideSizes.length !== 1) throw refuse(STORY_ONE_PICTURE);
  const job = d.job ?? DEFAULT_JOB;
  const cutId = d.cutId ?? defaultCutId(d.title);
  const kind = kindForSlides(d.slideSizes.length);
  const total = d.slideSizes.reduce((sum, n) => sum + n, 0);
  const slideText = d.slideText?.length ? slideTextMap(d.slideText, d.slideSizes.length, await brandTextPalette(access.brandId)) : null;
  if (d.focus && d.focus.length > d.slideSizes.length) throw refuse(`focus has ${d.focus.length} points but you are sending ${d.slideSizes.length} pictures. Send one point (or null) per slide, in order.`);

  const room = await storageRoom(access.workspaceId);
  if (room.full || room.usedBytes + total + THUMB_ROOM_BYTES > room.limitBytes) {
    throw refuse("This organization is out of storage for a file this size. Archive or delete files in the app, then try again.");
  }

  const uploadId = randomUUID();
  const { rowId, version, files } = await db.transaction(async (tx) => {
    const placeholder: UploadedCut = { id: cutId, title: d.title, seconds: 0, mode: "music", stage: "cut_review", preview: "", kind };
    await tx
      .insert(reelCuts)
      .values({ workspaceId: access.workspaceId, brandId: access.brandId, job, cutId, cut: placeholder, status: "pending", uploadedBy: access.userId })
      .onConflictDoNothing({ target: [reelCuts.brandId, reelCuts.job, reelCuts.cutId] });
    const [row] = await tx
      .select()
      .from(reelCuts)
      .where(and(eq(reelCuts.brandId, access.brandId), eq(reelCuts.workspaceId, access.workspaceId), eq(reelCuts.job, job), eq(reelCuts.cutId, cutId)))
      .for("update");
    if (!row) throw refuse("That cut could not be reserved. Try again.");
    await refuseWhileScheduled(tx, row);
    refuseWrongKind(row, d.slideSizes.length);
    const next = row.version + 1;
    const keyOf = (file: string) => buildReelSlideKey({ workspaceId: access.workspaceId, rowId: row.id, version: next, uploadId, file });
    const slides = d.slideSizes.map((sizeBytes, i) => ({ file: slideFile(i), key: keyOf(slideFile(i)), sizeBytes }));
    const pending: PendingUpload = {
      key: slides[0].key,
      version: next,
      sizeBytes: total,
      startedAt: new Date().toISOString(),
      startedBy: access.userId,
      title: d.title,
      seconds: 0,
      mode: "music",
      caption: d.caption,
      coverAt: null,
      music: null,
      kind,
      slides,
      thumbKey: keyOf(THUMB_FILE),
      ...(d.hookOptions.length ? { hookOptions: d.hookOptions } : {}),
      ...(slideText ? { slideText } : {}),
      ...(d.shape ? { postShape: d.shape } : {}),
      ...(d.focus?.some(Boolean) ? { slideFocus: d.focus } : {}),
    };
    // A row with nothing finished yet is only a placeholder: it takes this upload's kind and title.
    await tx
      .update(reelCuts)
      .set({ pending, ...(row.version === 0 ? { cut: placeholder } : {}), updatedAt: row.updatedAt })
      .where(eq(reelCuts.id, row.id));
    return { rowId: row.id, version: next, files: [...slides.map((s) => ({ file: s.file, key: s.key })), { file: THUMB_FILE, key: pending.thumbKey! }] };
  });

  const links = await withStorage(() => Promise.all(files.map(async (f) => ({ file: f.file, uploadUrl: await presignPut(f.key, UPLOAD_LINK_SECONDS) }))));
  return {
    cutRef: rowId,
    version,
    kind,
    files: links.map((l) => ({ ...l, uploadHeaders: { "Content-Type": PICTURE_CONTENT_TYPE } })),
    prepare: prepareCommands(d.slideSizes.length, POST_SHAPES[d.shape ?? "portrait"]),
    upload: links.map((l) => uploadLine(l.file, l.uploadUrl)),
    expiresAt: new Date(Date.now() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
  };
}

const REDO = "Run the prepare commands again on the original pictures (they remove all metadata), upload the new files, then call finish_carousel_upload again.";

interface Checked {
  file: string;
  key: string;
  size: number;
  width: number;
  height: number;
}

/**
 * The post's frame for these slides, or the sentence that refuses one. With no `shape` asked for and every slide the same
 * size inside Instagram's range (an older editor that crops), that size is the shape, as it always was. Otherwise the
 * shape asked for (portrait by default), and every slide must cover it with no side over 4096.
 */
export function postFrameFor(slides: ReadonlyArray<{ file: string; width: number; height: number }>, shape: PostShape | undefined): { frame: PictureSize } | { error: string } {
  const legacy = !shape && slides.every((s) => ratioInRange(s) && s.width === slides[0].width && s.height === slides[0].height);
  if (legacy) return { frame: frameBox(slides[0]) };
  const name = shape ?? "portrait";
  if (name === "story" && slides.length !== 1) return { error: STORY_ONE_PICTURE };
  const frame = POST_SHAPES[name];
  for (const s of slides) {
    if (!coversFrame(s, frame)) {
      return {
        error: `${s.file} is ${s.width} by ${s.height}, which does not fit the ${name} post (${frame.width} by ${frame.height}). Each picture must be at least ${frame.width} wide and at least ${frame.height} tall, with no side over ${PICTURE_MAX_SIDE}.`,
      };
    }
  }
  return { frame: { width: frame.width, height: frame.height } };
}

/** Everything about the uploaded files that can be checked without writing: the files arrived whole, are real JPEGs with no metadata, and fit the post. */
async function checkFiles(pending: PendingUpload, deps: PictureDeps): Promise<{ slides: Checked[]; thumb: Checked; frame: PictureSize }> {
  const declared = pending.slides ?? [];
  const entries = [...declared.map((s) => ({ ...s, declaredSize: s.sizeBytes as number | null })), { file: THUMB_FILE, key: pending.thumbKey ?? "", sizeBytes: 0, declaredSize: null }];
  const heads: Array<{ file: string; key: string; size: number }> = [];
  for (const e of entries) {
    const head = await withStorage(() => headObject(e.key));
    if (!head) throw refuse(`${e.file} has not arrived yet. Run its upload line again, then call finish_carousel_upload.`);
    if (e.declaredSize !== null && head.size !== e.declaredSize) {
      throw refuse(`${e.file} that arrived is ${head.size} bytes but slide_sizes said ${e.declaredSize}. Upload the file you measured, or start again with start_carousel_upload.`);
    }
    if (e.declaredSize === null && (head.size < THUMB_BOUNDS.min || head.size > THUMB_BOUNDS.max)) {
      throw refuse(`${e.file} is ${head.size} bytes, which is outside the expected size (256 bytes to 2 MB). Run its prepare command again, upload it, then call finish_carousel_upload again.`);
    }
    heads.push({ file: e.file, key: e.key, size: head.size });
  }

  const out: Checked[] = [];
  for (const h of heads) {
    const bytes = await withStorage(() => deps.readHead(h.key, Math.min(h.size, JPEG_SCAN_BYTES)));
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw refuse(`${h.file} is not a JPEG. ${REDO}`);
    const found = jpegMetadataMarkers(bytes);
    if (found.length) throw refuse(`${h.file} carries embedded metadata (${found.join(", ")}). ${REDO}`);
    const size = jpegSize(bytes);
    const isThumb = h.file === THUMB_FILE;
    if (!size && !isThumb) throw refuse(`The size of ${h.file} could not be read. ${REDO}`);
    out.push({ ...h, width: size?.width ?? 0, height: size?.height ?? 0 });
  }
  const slides = out.slice(0, -1);
  const framed = postFrameFor(slides, pending.postShape);
  if ("error" in framed) throw refuse(`${framed.error} ${REDO}`);
  return { slides, thumb: out[out.length - 1], frame: framed.frame };
}

/** Each slide's first frame from its point to keep in view (zoom 1; only a picture with room to move keeps one). */
function firstFrames(slides: SlideFile[], frame: PictureSize, focus: PendingUpload["slideFocus"]): UploadedCut["slideFrame"] | null {
  const out: NonNullable<UploadedCut["slideFrame"]> = {};
  slides.forEach((s, i) => {
    const p = focus?.[i];
    const f = p ? parseSlideFrame({ zoom: 1, x: p.x, y: p.y }, s, frame) : null;
    if (f) out[s.file] = f;
  });
  return Object.keys(out).length ? out : null;
}

/**
 * Confirms every file arrived whole and clean and puts this version in review, replacing the one before. Calling it
 * again after it worked returns the same answer without changing anything. `focus` (one point or null per slide)
 * replaces the one sent at start.
 */
export async function finishPictureUpload(access: BrandAccess, cutRef: string, deps: PictureDeps = realDeps, opts: { focus?: z.input<typeof focusSchema> } = {}): Promise<PictureUploadFinished> {
  const focusIn = opts.focus === undefined ? undefined : focusSchema.safeParse(opts.focus);
  if (focusIn && !focusIn.success) throw refuse(focusIn.error.issues[0]?.message ?? "focus is not valid.");
  const scope = and(eq(reelCuts.id, cutRef.toLowerCase()), eq(reelCuts.brandId, access.brandId), eq(reelCuts.workspaceId, access.workspaceId));
  const [row] = await db.select().from(reelCuts).where(scope).limit(1);
  if (!row) throw notFound();
  const answer = (r: Pick<ReelCutRow, "id" | "version" | "cut">): PictureUploadFinished => ({
    cutRef: r.id,
    version: r.version,
    kind: r.cut.kind as PictureKind,
    slideCount: r.cut.slides?.length ?? 0,
    reviewUrl: reviewUrl(),
  });
  const pending = row.pending;
  if (!pending) {
    if (row.status === "ready" && isPictureKind(row.cut.kind)) return answer(row);
    throw refuse("That upload cannot be finished. Start a new one with start_carousel_upload.");
  }
  if (!pending.kind || !pending.slides?.length || !pending.thumbKey) throw refuse("That upload is a video. Finish it with finish_cut_upload.");
  if (Date.now() - Date.parse(pending.startedAt) > FINISH_WITHIN_MS) throw refuse("That upload was started more than a day ago. Start a new one with start_carousel_upload.");

  const checked = await checkFiles(pending, deps);
  const focus = focusIn?.data ?? pending.slideFocus;
  if (focus && focus.length > checked.slides.length) throw refuse(`focus has ${focus.length} points but the upload has ${checked.slides.length} pictures. Send one point (or null) per slide, in order.`);

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(scope).for("update");
    if (!locked) throw notFound();
    // Finished meanwhile by a call racing this one: same answer.
    if (!locked.pending && locked.status === "ready" && isPictureKind(locked.cut.kind)) return answer(locked);
    if (locked.pending?.key !== pending.key) throw refuse("A newer upload of this cut was started meanwhile. Finish that one with finish_carousel_upload once its files are uploaded.");
    await refuseWhileScheduled(tx, locked);
    refuseWrongKind(locked, pending.slides!.length);

    const version = pending.version;
    const stem = `${locked.cutId}-v${version}`;
    const files = [...checked.slides, checked.thumb];
    const media = await tx
      .insert(mediaObjects)
      .values(
        files.map((f) => ({
          workspaceId: locked.workspaceId,
          brandId: locked.brandId,
          kind: "preview" as const,
          r2Key: f.key,
          filename: `${stem}-${f.file}`,
          contentType: PICTURE_CONTENT_TYPE,
          sizeBytes: f.size,
          status: "ready" as const,
          uploadedBy: pending.startedBy,
        })),
      )
      .returning({ id: mediaObjects.id });
    const slides: SlideFile[] = checked.slides.map((s, i) => ({ file: s.file, key: s.key, sizeBytes: s.size, mediaId: media[i].id, width: s.width, height: s.height }));
    const thumb = { key: checked.thumb.key, mediaId: media[media.length - 1].id };

    const old = locked.cut;
    const now = new Date();
    const history: CutVersion[] = [...locked.history];
    if (locked.version > 0 && old.preview) {
      history.push({
        version: locked.version,
        key: old.preview,
        mediaId: old.mediaId ?? null,
        replacedAt: now.toISOString(),
        ...(isPictureKind(old.kind) ? { slides: old.slides, thumb: old.thumb } : {}),
      });
    }
    const hookOptions = pending.hookOptions;
    // The text sent with this upload replaces the earlier version's (none sent: no text).
    const slideText = pending.slideText && Object.keys(pending.slideText).length ? pending.slideText : null;
    const slideFrame = firstFrames(slides, checked.frame, focus);
    // A fresh start in review: no note, trim, approval or schedule carries over. The caption the reviewer already edited stays unless the upload brings a new one.
    const cut: UploadedCut = {
      id: locked.cutId,
      kind: pending.kind,
      title: pending.title,
      seconds: 0,
      mode: "music",
      stage: "cut_review",
      preview: slides[0].key,
      final: slides[0].key,
      hook: "",
      hookBurned: "",
      ...(hookOptions?.length ? { hookOptions } : {}),
      caption: pending.caption.trim() || old.caption || "",
      coverAt: 0,
      mediaId: slides[0].mediaId ?? undefined,
      slides,
      thumb,
      ...(slideText ? { slideText } : {}),
      postFrame: checked.frame,
      ...(slideFrame ? { slideFrame } : {}),
      updatedAt: now.toISOString(),
    };
    await tx.update(reelCuts).set({ cut, version, status: "ready", pending: null, history, uploadedBy: pending.startedBy, updatedAt: now }).where(eq(reelCuts.id, locked.id));
    return { cutRef: locked.id, version, kind: pending.kind!, slideCount: slides.length, reviewUrl: reviewUrl() };
  });
}
