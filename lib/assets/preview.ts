/**
 * A picture a browser can show for an asset whose original it cannot (HEIC/HEIF outside Safari): the tagging picture
 * (JPEG, up to 1280px) the upload already made, with the thumbnail as the fallback. The original stays untouched.
 */
import { frameKey } from "@/lib/storage/keys";
import { isHeicFile } from "./heic";
import { presignGet } from "@/lib/storage/r2";

const PREVIEW_SECONDS = 6 * 60 * 60;

interface PreviewRow {
  kind: string;
  mimeType: string | null;
  sourcePath: string | null;
  label: string;
  storageUrl: string;
}

/** True when the original is an image a browser (other than Safari) cannot display. */
export const needsPreview = (row: Pick<PreviewRow, "kind" | "mimeType" | "sourcePath" | "label" | "storageUrl">): boolean =>
  row.kind === "image" && (isHeicFile({ name: row.sourcePath ?? row.storageUrl, mime: row.mimeType }) || isHeicFile({ name: row.label }));

/** A signed link to the tagging picture, or null when the original displays as is. `sign` is injectable for tests. */
export function previewUrlFor(row: PreviewRow, workspaceId: string, assetId: string, sign: (key: string, seconds: number) => string = presignGet): string | null {
  if (!needsPreview(row)) return null;
  return sign(frameKey(workspaceId, assetId, "sheet"), PREVIEW_SECONDS);
}
