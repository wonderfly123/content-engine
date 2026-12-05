/**
 * Manual uploads into the Assets library, straight to the private R2 bucket (the same place the bulk importer
 * puts files), in the chat clip uploader's multipart steps:
 *
 *   start    { brandId, filename, size, contentType?, kind?, eventName?, md5? } -> { mediaId, partSize, partCount, pictures?, inLibrary?, deletedBefore? }
 *   parts    { partNumbers }                                  -> presigned part URLs
 *   complete { parts, width?, height?, durationSec?, md5? }    -> the asset row, tagging started in the background
 *   abort                                                    -> cancels
 *
 * No table keeps the upload's state: `mediaId` is a signed token (HMAC, 48 hours) carrying the asset id, brand,
 * workspace, upload id, key facts and chosen event. Every call still proves the caller can reach the brand, so
 * brand separation is the same as the neighbouring asset routes.
 *
 * Tagging never blocks the upload: it runs after the answer is sent, and a failure is recorded on the row.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { tagEventFacts } from "@/lib/assets/event-facts";
import { ensureEvent, setEventFactsByPerson } from "@/lib/assets/events";
import { getAssetRow } from "@/lib/assets/list";
import { HEIC_TOO_LARGE, isHeicFile } from "@/lib/assets/heic";
import { makeStillPictures, maxPictureBytes, readOriginal, writePicture } from "@/lib/assets/pictures";
import { makeFromPhotoUrl, makeFromVideo } from "@/lib/assets/camera-make";
import { sourceForMake } from "@/lib/assets/capture-source";
import { sendTaggingDigest } from "@/lib/assets/tagging-alerts";
import { viewable } from "@/lib/assets/viewable";
import { browserMakesVideoSheet, cloudflareFramesTarget, decideVideoFrames, modalFramesTarget, NO_FRAMES, useModalForTagging } from "@/lib/assets/frames-plan";
import { appUrl } from "@/lib/conversations/texting";
import { ffmpegAvailable } from "@/lib/assets/local-media";
import { cleanFacts, hasStillPictures, makesBrowserPictures, isTaggedKind, labelFromFilename, maxBytesFor, resolveKind, UNREADABLE_PICTURE } from "@/lib/assets/upload-rules";
import { orientationOf } from "@/lib/assets/vocab";
import { checkHashes } from "@/lib/assets/content-hash";
import { forgetDeletedImportHashes } from "@/lib/assets/import-skip";
import { MD5_PATTERN, normaliseMd5 } from "@/lib/assets/md5";
import { anthropicKeyFor, recordIfPlatform } from "@/lib/credentials/platform";
import { fillEventFacts } from "@/lib/assets/events";
import { vocabularyFor } from "@/lib/assets/tag-vocabulary";
import { normaliseTag, TAG_MODEL } from "@/lib/assets/tagging";
import { eventTypeValues } from "@/lib/assets/vocab";
import { assetKindValues } from "@/lib/db/enums";
import { db, schema } from "@/lib/db";
import { storageFullBody, storageRoom } from "@/lib/limits/storage";
import { fail, jsonBody, withStorage } from "@/lib/media/http";
import { frameKey, requestDescribe } from "@/lib/media/describe";
import { formatBytes, MAX_PART_URLS_PER_CALL, MAX_PARTS, planParts } from "@/lib/media/rules";
import { buildLibraryKey, InvalidMediaKeyError } from "@/lib/storage/keys";
import { abortMultipartUpload, completeMultipartUpload, createMultipartUpload, deleteObject, headObject, presignGet, presignPut, presignUploadPart, R2_URI_PREFIX } from "@/lib/storage/r2";

const { assets } = schema;
const MAX_INT = 2_147_483_647;
const TOKEN_HOURS = 48;

// ---- the signed token ------------------------------------------------------------------------------------

export interface UploadToken {
  /** The asset id (also the key's id). */
  a: string;
  /** Brand id. */
  b: string;
  /** Workspace id. */
  w: string;
  /** R2 multipart upload id. */
  u: string;
  /** Kind chosen or inferred. */
  k: (typeof assetKindValues)[number];
  /** File name as the person had it. */
  f: string;
  /** Content type stored. */
  c: string;
  /** Declared size in bytes. */
  s: number;
  /** Event name chosen for the batch, or null. */
  e: string | null;
  /** Expiry, ms since epoch. */
  x: number;
  /** Facts the person set for a NEW event (client, type, date). */
  ef?: { client?: string | null; eventType?: string | null; eventDate?: string | null };
  /** Capture source the person chose for every file of the batch. */
  cs?: "iphone" | "pro_camera";
  /** Batch tags (from the brand's list): the person's own tags on every file. */
  bt?: string[];
  /** The person said these are finished videos: filed as section finished_edits, and tagged like any other video (told it is an edit of several shots). */
  fin?: true;
  /** MD5 of the file as the browser reported it at start (hash-first files); `complete` may send it instead. A hint only. */
  m?: string;
}

function secret(): Buffer {
  const key = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!key) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  return createHash("sha256").update(`library-upload:${key}`).digest();
}
const mac = (body: string): string => createHmac("sha256", secret()).update(body).digest("base64url");

export function signUploadToken(payload: UploadToken): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(body)}`;
}

/** The token's payload, or null when it is not ours, is forged, is malformed or has expired. */
export function readUploadToken(token: unknown, now = Date.now()): UploadToken | null {
  if (typeof token !== "string" || token.length > 4000) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const expected = Buffer.from(mac(body));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UploadToken;
    if (typeof p?.a !== "string" || typeof p.b !== "string" || typeof p.w !== "string" || typeof p.u !== "string" || typeof p.f !== "string" || !(p.s > 0) || !(p.x > now)) return null;
    return p;
  } catch {
    return null;
  }
}

// ---- start ----------------------------------------------------------------------------------------------

const startSchema = z.object({
  brandId: z.string().uuid(),
  filename: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
  contentType: z.string().max(200).optional(),
  kind: z.enum(assetKindValues).optional(),
  eventName: z.string().trim().min(1).max(160).nullable().optional(),
  /** Set once for the batch; applied (and marked as the person's) when the event is created. */
  eventFacts: z
    .object({
      client: z.string().trim().min(1).max(160).nullable().optional(),
      eventType: z.enum(eventTypeValues).nullable().optional(),
      eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    })
    .optional(),
  /** What the person says the camera was: applies to every file and always wins over EXIF or the AI. */
  source: z.enum(["iphone", "pro_camera"]).optional(),
  /** Tags from the brand's fixed list that apply to every file. */
  tags: z.array(z.string().max(64)).max(20).optional(),
  /** true = these are finished videos (the upload type "Finished video"). */
  finished: z.boolean().optional(),
  /** The browser's MD5 of the file (32 hex chars), sent when it was cheap to know before uploading. Not trusted: see lib/assets/md5.ts. */
  md5: z.string().regex(MD5_PATTERN).optional(),
});

/** Checks the file, brand access and storage room, opens the multipart upload. Answers { mediaId, partSize, partCount, pictures? }. */
export async function startLibraryUpload(body: unknown, access: BrandAccessLike): Promise<Response> {
  const parsed = startSchema.safeParse(body);
  if (!parsed.success) return fail(400, "invalid", "Send the brand, and the file's name and size.");
  const { filename, size } = parsed.data;
  const { brandId, workspaceId } = access;
  if (parsed.data.brandId !== brandId) return fail(404, "not_found", "Not found.");

  const resolved = resolveKind(filename, parsed.data.kind);
  if ("error" in resolved) return fail(415, "unsupported_type", resolved.error);
  const { kind, mime } = resolved;
  if (size > maxBytesFor(kind)) return fail(413, "file_too_large", `${filename} is ${formatBytes(size)}. A ${kind} can be up to ${formatBytes(maxBytesFor(kind))}.`);
  const room = await storageRoom(workspaceId);
  if (room.usedBytes + size > room.limitBytes) {
    const left = Math.max(0, room.limitBytes - room.usedBytes);
    return NextResponse.json({ ...storageFullBody(room), message: `${filename} is ${formatBytes(size)}, and this organization has ${formatBytes(left)} of storage left.` }, { status: 413 });
  }

  const assetId = randomUUID();
  let key: string;
  try {
    key = buildLibraryKey({ workspaceId, assetId, filename });
  } catch (err) {
    if (err instanceof InvalidMediaKeyError) return fail(400, "invalid_filename", err.message);
    throw err;
  }
  const { partSize, partCount } = planParts(size);
  const md5 = normaliseMd5(parsed.data.md5);

  return withStorage(async () => {
    const uploadId = await createMultipartUpload(key, mime);
    const vocab = vocabularyFor(access.slug);
    const batchTags = [...new Set((parsed.data.tags ?? []).map((x) => normaliseTag(x)).filter((x) => x && vocab.has(x)))];
    const mediaId = signUploadToken({ ...(parsed.data.eventFacts ? { ef: parsed.data.eventFacts } : {}), ...(parsed.data.source ? { cs: parsed.data.source } : {}), ...(batchTags.length ? { bt: batchTags } : {}), ...(parsed.data.finished ? { fin: true as const } : {}), ...(md5 ? { m: md5 } : {}), a: assetId, b: brandId, w: workspaceId, u: uploadId, k: kind, f: filename, c: mime, s: size, e: parsed.data.eventName ?? null, x: Date.now() + TOKEN_HOURS * 3_600_000 });
    // Photos get their thumbnail and tagging picture made in the browser (it can read what the server cannot, e.g. HEIC in Safari) and put here.
    // A video's sheet is left to the frames container when TAGGING_BROWSER_SHEET=0 (lib/assets/frames-plan.ts); its thumbnail is still the browser's.
    const browserSheet = isTaggedKind(kind) && (kind !== "video" || browserMakesVideoSheet());
    const pictures = makesBrowserPictures(kind) ? { thumbUrl: presignPut(frameKey(workspaceId, assetId, "thumb"), 3600), ...(browserSheet ? { sheetUrl: presignPut(frameKey(workspaceId, assetId, "sheet"), 3600) } : {}) } : undefined;
    // Told only as a hint (the page asked first, through /api/assets/uploads/check); nothing is refused because of it.
    const hint = md5 ? await checkHashes(brandId, [md5]).catch(() => null) : null;
    const dup = hint?.found[0];
    return NextResponse.json({ mediaId, partSize, partCount, ...(pictures ? { pictures } : {}), ...(dup ? { inLibrary: { assetId: dup.assetId, title: dup.title } } : {}), ...(hint?.deleted.length ? { deletedBefore: true } : {}) });
  });
}

// ---- parts / complete / abort ---------------------------------------------------------------------------

/** The brand access the routes proved (requireBrand, called in each route file). */
export interface BrandAccessLike {
  brandId: string;
  workspaceId: string;
  slug?: string;
}

/** The token's brand id, for the route to prove the caller reaches it before anything else happens. */
export const brandOfToken = (token: string): string | undefined => readUploadToken(token)?.b;

/** The token's upload, given the proved access: it must be this very brand and workspace, else 404. */
function authorise(token: string, access: BrandAccessLike): UploadToken | Response {
  const t = readUploadToken(token);
  if (!t || t.b !== access.brandId || t.w !== access.workspaceId) return fail(404, "not_found", "This upload is not open any more.");
  return t;
}

const partsSchema = z.object({ partNumbers: z.array(z.number().int().min(1).max(MAX_PARTS)).min(1).max(MAX_PART_URLS_PER_CALL) });

export async function libraryPartUrls(req: NextRequest, token: string, access: BrandAccessLike): Promise<Response> {
  const t = authorise(token, access);
  if (t instanceof Response) return t;
  const parsed = partsSchema.safeParse(await jsonBody(req));
  if (!parsed.success) return fail(400, "invalid", `Ask for 1 to ${MAX_PART_URLS_PER_CALL} part numbers.`);
  const { partCount } = planParts(t.s);
  const numbers = [...new Set(parsed.data.partNumbers)];
  if (numbers.some((n) => n > partCount)) return fail(400, "invalid", `This file has ${partCount} parts.`);
  const key = buildLibraryKey({ workspaceId: t.w, assetId: t.a, filename: t.f });
  return withStorage(async () => NextResponse.json({ urls: numbers.map((partNumber) => ({ partNumber, url: presignUploadPart(key, t.u, partNumber) })) }));
}

const completeSchema = z.object({
  parts: z.array(z.object({ partNumber: z.number().int().min(1).max(MAX_PARTS), etag: z.string().trim().min(1).max(200) })).min(1).max(MAX_PARTS),
  width: z.number().optional(),
  height: z.number().optional(),
  durationSec: z.number().optional(),
  /** MD5 of the whole file, for files too big to hash before uploading (hashed while the parts went up). A hint only. */
  md5: z.string().regex(MD5_PATTERN).optional(),
});

export async function completeLibraryUpload(req: NextRequest, token: string, access: BrandAccessLike): Promise<Response> {
  const t = authorise(token, access);
  if (t instanceof Response) return t;
  const parsed = completeSchema.safeParse(await jsonBody(req));
  if (!parsed.success) return fail(400, "invalid", "Send every part's number and ETag.");
  const md5 = normaliseMd5(parsed.data.md5) ?? t.m ?? null;

  // A retried call: the asset is already filed.
  const existing = await getAssetRow(t.a, t.b);
  if (existing) return NextResponse.json({ asset: viewable(existing), tagging: taggingState(existing.describeStatus) });

  const { partCount } = planParts(t.s);
  const parts = [...parsed.data.parts].sort((a, b) => a.partNumber - b.partNumber);
  if (parts.length !== partCount || parts.some((p, i) => p.partNumber !== i + 1)) return fail(400, "missing_parts", `Expected parts 1 to ${partCount}, each once.`);
  const key = buildLibraryKey({ workspaceId: t.w, assetId: t.a, filename: t.f });
  const thumbKey = frameKey(t.w, t.a, "thumb");
  const sheetKey = frameKey(t.w, t.a, "sheet");
  const origin = req.nextUrl.origin;

  return withStorage(async () => {
    await completeMultipartUpload(key, t.u, parts);
    const head = await headObject(key);
    if (!head || head.size !== t.s) {
      if (head) await deleteObject(key).catch(() => undefined);
      return fail(422, "size_mismatch", `${t.f} did not arrive complete. Please add it again.`);
    }

    // Thumbnail and tagging picture: the browser put them; the server makes what is missing, for originals it can handle.
    let facts = cleanFacts(parsed.data);
    let haveThumb = false;
    let haveSheet = false;
    let pictureError: string | null = null;
    if (makesBrowserPictures(t.k)) {
      haveThumb = Boolean(await headObject(thumbKey));
      haveSheet = !isTaggedKind(t.k) || Boolean(await headObject(sheetKey));
      // The browser makes the pictures; for what it could not decode (a HEIC in Chromium) the server converts and makes them.
      const file = { name: t.f, mime: t.c };
      if (hasStillPictures(t.k) && (!haveThumb || !haveSheet || !facts.width)) {
        if (t.s > maxPictureBytes(file)) pictureError = isHeicFile(file) ? HEIC_TOO_LARGE : null;
        else {
          const made = await makeStillPictures(await readOriginal(key), file).catch((err: Error) => {
            pictureError = isHeicFile(file) ? err.message : null;
            return null;
          });
          if (made) {
            if (!haveThumb) haveThumb = await writePicture(thumbKey, made.thumb);
            if (!haveSheet) haveSheet = await writePicture(sheetKey, made.view);
            if (!facts.width) facts = { ...facts, width: made.width, height: made.height };
          }
        }
      }
    }

    const { event, created } = t.e ? await ensureEvent(t.b, { name: t.e, month: t.ef?.eventDate?.slice(0, 7), eventDate: t.ef?.eventDate }) : { event: null, created: false };
    // What the person typed for a new event is theirs: marked as edited, so the AI's guess only fills what was left blank.
    if (event && created && t.ef) await setEventFactsByPerson(event.id, t.ef);
    const lead = event ? [event.name, ...(event.month ? [event.month] : [])] : [];
    const tagged = isTaggedKind(t.k);
    // A photo with no tagging picture cannot be tagged. A video without its sheet can still be tagged when the frames
    // container is set up, or ffmpeg is here to build one (or Modal is switched on); otherwise there are no frames.
    const videoRoute = t.k === "video" ? decideVideoFrames({ haveSheet, onVercel: Boolean(process.env.VERCEL), ffmpeg: await ffmpegAvailable(), cloudflareConfigured: cloudflareFramesTarget() !== null, callbackReachable: appUrl(origin).startsWith("https://"), useModal: useModalForTagging(), modalConfigured: modalFramesTarget() !== null }) : null;
    const pictureMissing = tagged && (t.k === "video" ? videoRoute === "none" : !haveSheet);
    const [row] = await db
      .insert(assets)
      .values({
        id: t.a,
        brandId: t.b,
        kind: t.k,
        label: event && tagged ? event.name : labelFromFilename(t.f),
        tags: [...lead, ...(t.bt ?? []).filter((x) => !lead.includes(x))],
        storageUrl: `${R2_URI_PREFIX}${key}`,
        thumbnailUrl: haveThumb ? `${R2_URI_PREFIX}${thumbKey}` : null,
        durationSec: facts.durationSec,
        width: facts.width,
        height: facts.height,
        orientation: orientationOf(facts.width, facts.height),
        mimeType: t.c,
        sizeBytes: t.s <= MAX_INT ? t.s : null,
        // The browser's own fingerprint of the bytes (the complete call's wins: it covers the whole file). Not verified: a duplicate hint only.
        contentMd5: md5,
        source: "uploaded",
        // Marks the tagging picture as stored (lib/media/describe.ts reads photos from it) and lets --retag find the asset.
        sourcePath: `app-upload/${t.a}/${t.f}`,
        eventId: event?.id ?? null,
        captureSource: t.cs ?? null,
        section: t.fin ? "finished_edits" : t.k === "logo" ? "brand_kit" : "events",
        describeStatus: tagged ? (pictureMissing ? "failed" : "pending") : null,
        describeError: pictureMissing ? (t.k === "video" ? NO_FRAMES : (pictureError ?? UNREADABLE_PICTURE)) : null,
      })
      .onConflictDoNothing()
      .returning({ id: assets.id });

    // The file is in the library now, so it is no longer "deleted, do not bring back" (the person chose Upload anyway).
    if (row && md5) runAfter(() => forgetDeletedImportHashes(t.b, [md5]));
    // "Shot on" left as Not set: the file's own camera maker says it (after the answer; never blocks the upload).
    if (row && !t.cs && (t.k === "image" || t.k === "video")) runAfter(() => detectSourceInBackground(t, key));
    if (row && tagged && !pictureMissing) runAfter(() => tagInBackground(t, origin, created && event ? { id: event.id, name: event.name } : null));
    else if (row && pictureMissing) runAfter(() => sendTaggingDigest(t.b).then(() => undefined));
    else if (row && created && event) runAfter(() => eventFactsInBackground(t.w, { id: event.id, name: event.name }));
    const filed = await getAssetRow(t.a, t.b);
    if (!filed) return fail(409, "not_filed", `${t.f} could not be filed. Please add it again.`);
    return NextResponse.json({ asset: viewable(filed), tagging: taggingState(filed.describeStatus) }, { status: 201 });
  });
}

export async function abortLibraryUpload(token: string, access: BrandAccessLike): Promise<Response> {
  const t = authorise(token, access);
  if (t instanceof Response) return t;
  const key = buildLibraryKey({ workspaceId: t.w, assetId: t.a, filename: t.f });
  return withStorage(async () => {
    if (!(await getAssetRow(t.a, t.b))) {
      await abortMultipartUpload(key, t.u).catch(() => undefined);
      for (const k of [frameKey(t.w, t.a, "thumb"), frameKey(t.w, t.a, "sheet")]) await deleteObject(k).catch(() => undefined);
    }
    return NextResponse.json({ ok: true });
  });
}

// ---- after the answer -----------------------------------------------------------------------------------

/** "pending" while the AI works, "failed" when it could not, "none" for files that are not tagged. */
export const taggingState = (status: string | null): "pending" | "done" | "failed" | "none" => (status === "pending" || status === "done" || status === "failed" ? status : "none");

/** Runs work after the response is sent (Next's after()); outside a request, it just runs without blocking. Never throws. */
export function runAfter(work: () => Promise<void>): void {
  const safe = () => work().catch((err) => console.warn(`[library-upload] background work failed: ${(err as Error).name}`));
  void import("next/server")
    .then(({ after }) => {
      try {
        after(safe);
      } catch {
        void safe();
      }
    })
    .catch(() => void safe());
}

/** Sets the capture source from the stored file's camera maker (a photo's first megabyte, or a video through ffprobe where it runs), only while the person has set none. Never throws. */
export async function detectSourceInBackground(t: Pick<UploadToken, "a" | "k">, key: string): Promise<void> {
  const url = presignGet(key, 300);
  const make = t.k === "video" ? ((await ffmpegAvailable()) ? await makeFromVideo(url) : null) : await makeFromPhotoUrl(url);
  const source = sourceForMake(make);
  if (!source) return;
  await db.update(assets).set({ captureSource: source }).where(and(eq(assets.id, t.a), isNull(assets.captureSource)));
}

async function eventFactsInBackground(workspaceId: string, event: { id: string; name: string }): Promise<void> {
  const resolved = await anthropicKeyFor(workspaceId, "asset_tagging").catch(() => null);
  const key = resolved?.key;
  if (!key) return;
  const [brand] = await db.select({ name: schema.brands.name }).from(schema.brands).innerJoin(schema.assetEvents, eq(schema.assetEvents.brandId, schema.brands.id)).where(eq(schema.assetEvents.id, event.id)).limit(1);
  const out = await tagEventFacts(key, event.name, brand?.name ?? null);
  await recordIfPlatform(resolved, { workspaceId, purpose: "asset_tagging", model: TAG_MODEL, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens });
  if (out.ok) await fillEventFacts(event.id, { client: out.facts.client, eventType: out.facts.eventType });
}

async function tagInBackground(t: UploadToken, origin: string, newEvent: { id: string; name: string } | null): Promise<void> {
  if (newEvent) await eventFactsInBackground(t.w, newEvent).catch(() => undefined);
  await requestDescribe(t.a, origin);
  // After retries and fallbacks it still failed: tell the owner (one digest per brand, throttled).
  await sendTaggingDigest(t.b);
}
