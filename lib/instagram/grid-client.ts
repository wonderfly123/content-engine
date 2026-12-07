/**
 * Browser fetchers and query keys for the Instagram profile grid, shared by the Scheduled page and the grid preview
 * in Final review so both read the same react-query cache.
 */
import type { LiveTile, ScheduledPost } from "@/lib/instagram/grid";
import type { ReelCutView } from "@/lib/reels/stores/types";

export interface GridData {
  username: string | null;
  live: LiveTile[];
  liveError: string | null;
  draftThumbs: Record<string, string>;
}

export const postsKey = (brandId: string | undefined) => ["ig-scheduled-posts", brandId] as const;
export const cutsKey = (slug: string | undefined) => ["reels", slug] as const;
export const gridKey = (brandId: string | undefined) => ["ig-grid", brandId] as const;

export async function fetchPosts(brandId: string): Promise<ScheduledPost[]> {
  const params = new URLSearchParams({ brandId, limit: "100", status: "queued,publishing,failed", channel: "instagram" });
  const res = await fetch(`/api/posts?${params.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: { posts: ScheduledPost[] } | null }).data?.posts ?? [];
}

export async function fetchCuts(slug: string): Promise<ReelCutView[]> {
  const res = await fetch(`/api/reels?brand=${encodeURIComponent(slug)}`, { cache: "no-store" });
  // Without the cuts the posts still show, with their draft's picture.
  if (!res.ok) return [];
  return ((await res.json()) as { cuts: ReelCutView[] }).cuts;
}

export async function fetchGrid(brandId: string): Promise<GridData | null> {
  const res = await fetch(`/api/instagram/grid?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
  if (!res.ok) return null;
  return ((await res.json()) as { data: GridData }).data;
}
