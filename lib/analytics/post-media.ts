/**
 * The picture that stands for a post. Reels scheduled through the cloud path keep a video with no
 * thumbnail as their primary asset, so a video link must never be handed to an <img>.
 * Pure and client-safe: the route passes in how r2:// links are resolved.
 */
export interface MediaAsset {
  kind: string;
  storageUrl: string;
  thumbnailUrl: string | null;
}

export interface PostAsset extends MediaAsset {
  role: string;
}

const STILL_KINDS = new Set(["image", "graphic", "logo"]);

/** The asset's own picture: its thumbnail, else the file itself when that is a picture. */
export function stillOf(asset: MediaAsset | null | undefined): string | null {
  if (!asset) return null;
  return asset.thumbnailUrl ?? (STILL_KINDS.has(asset.kind) ? asset.storageUrl : null);
}

/**
 * A draft's cover wins, then the primary asset's picture. videoUrl is set only when there is no
 * picture and the primary is a video, so the client can show a frame of it. Rows are in slot order.
 */
export function postMedia(
  rows: readonly PostAsset[],
  resolve: (url: string) => string,
): { thumbnailUrl: string | null; videoUrl: string | null } {
  const primary = rows.find((r) => r.role === "primary");
  const still = stillOf(rows.find((r) => r.role === "cover")) ?? stillOf(primary);
  if (still) return { thumbnailUrl: resolve(still), videoUrl: null };
  return { thumbnailUrl: null, videoUrl: primary?.kind === "video" ? resolve(primary.storageUrl) : null };
}
