/**
 * Browser fetchers and query keys for the Instagram profile grid, shared by the Scheduled page and the grid preview
 * in Final review so both read the same react-query cache.
 */
import type { IgProfile, LiveTile, ScheduledPost } from "@/lib/instagram/grid";
import type { ReelCutView } from "@/lib/reels/stores/types";

export interface GridData {
  username: string | null;
  /** The profile header (picture, names, bio, counts); null when Instagram isn't connected or it couldn't be read. */
  profile?: IgProfile | null;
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

export async function fetchGrid(brandId: string): Promise<GridData> {
  const res = await fetch(`/api/instagram/grid?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: GridData }).data;
}

/** The grid query: retried twice, and polled every 30s only while the live posts are missing (liveError set). */
export const gridQueryOptions = (brandId: string | undefined) => ({
  queryKey: gridKey(brandId),
  queryFn: () => fetchGrid(brandId!),
  enabled: Boolean(brandId),
  staleTime: 60_000,
  retry: 2,
  refetchInterval: (q: { state: { data: GridData | undefined } }) => (q.state.data?.liveError ? 30_000 : (false as const)),
});

export const LIVE_RETRY_NOTE = "Live posts didn't load, retrying.";

/** The note under the grid: none while loading or when the live posts are there; the server's reason when Instagram
 *  isn't connected; otherwise (a failed call, which retries) the retry note. */
export function liveNoteOf(q: { isLoading: boolean; data?: GridData | null }): string | null {
  if (q.isLoading) return null;
  const err = q.data ? q.data.liveError : LIVE_RETRY_NOTE;
  if (!err) return null;
  return /connect/i.test(err) ? err : LIVE_RETRY_NOTE;
}
