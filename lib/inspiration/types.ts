/** What GET /api/inspiration sends. Safe to import in the browser. */
import type { InspirationStatus } from "@/lib/db/schema-inspiration";

export type { InspirationStatus };

export interface InspirationAccountView {
  id: string;
  handle: string;
  status: InspirationStatus;
  displayName: string | null;
  pictureUrl: string | null;
  followers: number | null;
  lastError: string | null;
  lastScrapedAt: string | null;
  suggestedBy: string | null;
}

export interface InspirationReelView {
  id: string;
  accountId: string;
  handle: string;
  followers: number | null;
  permalink: string | null;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  viewCount: number | null;
  likeCount: number | null;
  commentsCount: number | null;
  postedAt: string | null;
}

export interface InspirationList {
  accounts: InspirationAccountView[];
  reels: InspirationReelView[];
}
