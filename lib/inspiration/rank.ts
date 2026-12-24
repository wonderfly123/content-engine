/** How inspiration reels are ordered. Pure: used by the page and by the connector. */

export interface Rankable {
  viewCount: number | null;
  followers: number | null;
  postedAt: string | Date | null;
}

export type ReelSort = "top" | "newest";

/** Views divided by the creator's followers, or null when either is unknown. */
export function overperformance(reel: Pick<Rankable, "viewCount" | "followers">): number | null {
  return reel.viewCount !== null && reel.followers ? reel.viewCount / reel.followers : null;
}

const posted = (r: Rankable): number => (r.postedAt ? new Date(r.postedAt).getTime() : 0);

/**
 * "top": reels with a views-to-followers ratio first, highest first; the rest after them by views. (A ratio and a raw
 * view count are not comparable, so they are never mixed.) "newest": by post date.
 */
export function sortReels<T extends Rankable>(reels: readonly T[], sort: ReelSort): T[] {
  return [...reels].sort((a, b) => {
    if (sort === "newest") return posted(b) - posted(a);
    const x = overperformance(a);
    const y = overperformance(b);
    if (x !== null && y !== null) return y - x || posted(b) - posted(a);
    if (x !== null || y !== null) return x !== null ? -1 : 1;
    return (b.viewCount ?? -1) - (a.viewCount ?? -1) || posted(b) - posted(a);
  });
}
