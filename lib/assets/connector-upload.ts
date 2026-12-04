/**
 * Putting a raw clip or photo into a brand's Assets library from Claude Code (the connector's start_asset_upload,
 * get_asset_upload_links and finish_asset_upload). Everything that matters is the website upload's own code
 * (lib/assets/library-upload.ts): the same signed upload token, the same size and type rules, storage allowance,
 * multipart parts straight to R2, the same filing, and the same tagging afterwards (a video without a browser-made sheet
 * goes through the frames decision, which on the live site is the Cloudflare frames container).
 *
 * What differs is the person at the other end: Claude runs the shell lines this returns, one curl PUT per part, and
 * keeps no ETags (finish reads the parts back from R2). The MD5 is required, so the library's "already here" and
 * "deleted before, do not bring back" memory is asked first, as the website asks before it uploads.
 */
import { NextRequest } from "next/server";
import { getAssetRow } from "@/lib/assets/list";
import { checkHashes } from "@/lib/assets/content-hash";
import { normaliseMd5 } from "@/lib/assets/md5";
import { completeLibraryUpload, libraryPartUrls, readUploadToken, startLibraryUpload, taggingState, type BrandAccessLike } from "@/lib/assets/library-upload";
import { appUrl } from "@/lib/conversations/texting";
import { assetKindValues } from "@/lib/db/enums";
import { MAX_PART_URLS_PER_CALL, planParts } from "@/lib/media/rules";
import { buildLibraryKey } from "@/lib/storage/keys";
import { listUploadedParts, StorageRequestError } from "@/lib/storage/r2";

/** Part links handed out per call (each is a long presigned URL; more than this is a wall of text for the model). */
export const LINKS_PER_CALL = Math.min(25, MAX_PART_URLS_PER_CALL);

export interface ConnectorStartInput {
  filename: string;
  sizeBytes: number;
  /** MD5 of the whole file, 32 hex characters. */
  md5: string;
  kind?: (typeof assetKindValues)[number];
  eventName?: string;
  /** Only used to write the shell lines; the server never reads it. */
  localPath?: string;
  /** Upload even though the library has a file with the same contents. */
  allowDuplicate?: boolean;
  /** Upload even though a file with these contents was deleted from the library before (it is then off that list). */
  bringBack?: boolean;
}

/** One shell line per part. */
export interface PartLine {
  part: number;
  command: string;
}

/** A path for a POSIX shell, single-quoted. */
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The shell line that PUTs one part: the whole file when it is one part, else that part's bytes cut out with dd (parts
 * are `partSize` apart, so `skip` counts whole parts). curl -f makes a refused PUT fail visibly.
 */
export function partCommand(path: string, url: string, part: number, partSize: number, partCount: number): string {
  const file = shellQuote(path);
  if (partCount === 1) return `curl -sS -f -X PUT --upload-file ${file} ${shellQuote(url)}`;
  return `dd if=${file} bs=${partSize} skip=${part - 1} count=1 2>/dev/null | curl -sS -f -X PUT -H 'Content-Type:' --data-binary @- ${shellQuote(url)}`;
}

/** A request the website's handlers can read, as if it came to their route on this app. */
function asRequest(path: string, body: unknown): NextRequest {
  return new NextRequest(`${appUrl()}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function read(res: Response): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

const refusal = (r: { body: Record<string, unknown> }, fallback: string) => ({ error: String(r.body.message ?? r.body.error ?? fallback) });

/** Links for parts `from` .. `from + LINKS_PER_CALL - 1` of an open upload, as shell lines. */
export async function connectorPartLines(ref: string, from: number, access: BrandAccessLike, localPath = "<path>"): Promise<{ lines: PartLine[]; partCount: number; nextPart: number | null } | { error: string }> {
  const t = readUploadToken(ref);
  if (!t || t.b !== access.brandId || t.w !== access.workspaceId) return { error: "This upload is not open any more. Start it again with start_asset_upload." };
  const { partSize, partCount } = planParts(t.s);
  if (!Number.isInteger(from) || from < 1 || from > partCount) return { error: `This file has parts 1 to ${partCount}.` };
  const numbers = Array.from({ length: Math.min(LINKS_PER_CALL, partCount - from + 1) }, (_, i) => from + i);
  const r = await read(await libraryPartUrls(asRequest(`/api/assets/uploads/${ref}/parts`, { partNumbers: numbers }), ref, access));
  if (!r.ok) return refusal(r, "The part links could not be made.");
  const urls = (r.body.urls as Array<{ partNumber: number; url: string }>) ?? [];
  const last = numbers[numbers.length - 1];
  return { lines: urls.map((u) => ({ part: u.partNumber, command: partCommand(localPath, u.url, u.partNumber, partSize, partCount) })), partCount, nextPart: last < partCount ? last + 1 : null };
}

export type ConnectorStartAnswer =
  | { status: "already_in_library"; asset: { id: string; title: string } }
  | { status: "deleted_before" }
  | { status: "open"; uploadRef: string; partSize: number; partCount: number; lines: PartLine[]; nextPart: number | null }
  | { error: string };

/** Checks the fingerprint, then opens the upload exactly as the website does and returns the first part lines. */
export async function startConnectorUpload(input: ConnectorStartInput, access: BrandAccessLike): Promise<ConnectorStartAnswer> {
  const md5 = normaliseMd5(input.md5);
  if (!md5) return { error: "md5 must be the file's MD5, 32 hex characters (md5 -q <file> on a Mac, md5sum <file> on Linux)." };
  const hint = await checkHashes(access.brandId, [md5]);
  const dup = hint.found[0];
  if (dup && !input.allowDuplicate) return { status: "already_in_library", asset: { id: dup.assetId, title: dup.title } };
  if (hint.deleted.length > 0 && !input.bringBack) return { status: "deleted_before" };

  const body = { brandId: access.brandId, filename: input.filename, size: input.sizeBytes, md5, ...(input.kind ? { kind: input.kind } : {}), ...(input.eventName ? { eventName: input.eventName } : {}) };
  const r = await read(await startLibraryUpload(body, access));
  if (!r.ok) return refusal(r, "The upload could not be opened.");
  const uploadRef = String(r.body.mediaId);
  const lines = await connectorPartLines(uploadRef, 1, access, input.localPath || "<path>");
  if ("error" in lines) return lines;
  return { status: "open", uploadRef, partSize: Number(r.body.partSize), partCount: lines.partCount, lines: lines.lines, nextPart: lines.nextPart };
}

export type ConnectorFinishAnswer =
  | { asset: { id: string; kind: string; label: string; tagging: ReturnType<typeof taggingState> } }
  | { error: string; missingParts?: number[] };

/** Reads back the parts that arrived, completes the upload with the website's own code, and files the asset. Safe to call again. */
export async function finishConnectorUpload(ref: string, access: BrandAccessLike): Promise<ConnectorFinishAnswer> {
  const t = readUploadToken(ref);
  if (!t || t.b !== access.brandId || t.w !== access.workspaceId) return { error: "This upload is not open any more. Start it again with start_asset_upload." };
  const filed = await getAssetRow(t.a, t.b);
  if (filed) return { asset: { id: filed.id, kind: filed.kind, label: filed.label, tagging: taggingState(filed.describeStatus) } };

  const { partCount } = planParts(t.s);
  let parts;
  try {
    parts = await listUploadedParts(buildLibraryKey({ workspaceId: t.w, assetId: t.a, filename: t.f }), t.u);
  } catch (err) {
    if (err instanceof StorageRequestError && err.status === 404) return { error: "This upload is not open any more. Start it again with start_asset_upload." };
    throw err;
  }
  const have = new Set(parts.map((p) => p.partNumber));
  const missing = Array.from({ length: partCount }, (_, i) => i + 1).filter((n) => !have.has(n));
  if (missing.length > 0) return { error: `${missing.length} of ${partCount} parts have not arrived. Run their lines again (get_asset_upload_links gives fresh ones), then finish again.`, missingParts: missing.slice(0, 50) };

  const r = await read(await completeLibraryUpload(asRequest(`/api/assets/uploads/${ref}/complete`, { parts: parts.slice(0, partCount), md5: t.m }), ref, access));
  if (!r.ok) return refusal(r, "The upload could not be finished.");
  const a = r.body.asset as { id: string; kind: string; label: string };
  return { asset: { id: a.id, kind: a.kind, label: a.label, tagging: taggingState(String(r.body.tagging ?? "")) } };
}
