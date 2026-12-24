/**
 * A brand's inspiration accounts. Every function takes the brand the caller was checked against and only reads or
 * writes that brand's rows.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { inspirationAccounts, inspirationReels } from "@/lib/db/schema";
import type { FetchLike } from "@/lib/publishing/business-discovery";
import type { FetchFailure } from "./discovery";
import { fetchForBrand, indexInspirationAccount, storeCreatorMedia, type InspirationAccountRow } from "./index-account";
import type { InspirationAccountView, InspirationList, InspirationStatus } from "./types";

export function viewAccount(r: InspirationAccountRow): InspirationAccountView {
  return {
    id: r.id,
    handle: r.handle,
    status: r.status,
    displayName: r.displayName,
    pictureUrl: r.pictureUrl,
    followers: r.followers,
    lastError: r.lastError,
    lastScrapedAt: r.lastScrapedAt?.toISOString() ?? null,
    suggestedBy: r.suggestedBy,
  };
}

/** Every account of the brand (A to Z) and the reels of the approved ones (newest first). */
export async function listInspiration(brandId: string): Promise<InspirationList> {
  const accounts = await db.select().from(inspirationAccounts).where(and(eq(inspirationAccounts.brandId, brandId), eq(inspirationAccounts.platform, "ig"))).orderBy(asc(inspirationAccounts.handle));
  const rows = await db
    .select({ reel: inspirationReels, handle: inspirationAccounts.handle, followers: inspirationAccounts.followers })
    .from(inspirationReels)
    .innerJoin(inspirationAccounts, eq(inspirationAccounts.id, inspirationReels.accountId))
    .where(and(eq(inspirationReels.brandId, brandId), eq(inspirationAccounts.brandId, brandId), eq(inspirationAccounts.status, "approved")))
    .orderBy(desc(inspirationReels.postedAt));
  return {
    accounts: accounts.map(viewAccount),
    reels: rows.map(({ reel, handle, followers }) => ({
      id: reel.id,
      accountId: reel.accountId,
      handle,
      followers,
      permalink: reel.permalink,
      caption: reel.caption,
      thumbnailUrl: reel.thumbnailUrl,
      mediaUrl: reel.mediaUrl,
      viewCount: reel.viewCount,
      likeCount: reel.likeCount,
      commentsCount: reel.commentsCount,
      postedAt: reel.postedAt?.toISOString() ?? null,
    })),
  };
}

export async function findByHandle(brandId: string, handle: string): Promise<InspirationAccountRow | null> {
  const [row] = await db
    .select()
    .from(inspirationAccounts)
    .where(and(eq(inspirationAccounts.brandId, brandId), eq(inspirationAccounts.platform, "ig"), sql`lower(${inspirationAccounts.handle}) = ${handle}`))
    .limit(1);
  return row ?? null;
}

async function getById(brandId: string, id: string): Promise<InspirationAccountRow | null> {
  const [row] = await db.select().from(inspirationAccounts).where(and(eq(inspirationAccounts.id, id), eq(inspirationAccounts.brandId, brandId))).limit(1);
  return row ?? null;
}

export interface AddInput {
  brandId: string;
  /** A clean username (parseHandleInput). */
  handle: string;
  status: InspirationStatus;
  suggestedBy?: string | null;
  /** False keeps only the profile; reels are read when the suggestion is approved. */
  storeReels: boolean;
}

export type AddResult =
  | { outcome: "added" | "exists"; account: InspirationAccountView; reels: number }
  | { outcome: "failed"; reason: FetchFailure; message: string };

/**
 * Looks the username up and, only if Instagram has it, saves it. Adding (as approved) one that is waiting as a
 * suggestion approves it; any other repeat is "exists" and changes nothing.
 */
export async function addInspirationAccount(input: AddInput, fetchImpl?: FetchLike): Promise<AddResult> {
  const { brandId, handle, status } = input;
  const existing = await findByHandle(brandId, handle);
  if (existing) {
    if (status === "approved" && existing.status === "suggested") {
      const approved = await approveInspirationAccount(brandId, existing.id, fetchImpl);
      if (approved) return { outcome: "added", ...approved };
    }
    return { outcome: "exists", account: viewAccount(existing), reels: 0 };
  }
  const found = await fetchForBrand(brandId, handle, fetchImpl);
  if (!found.ok) return { outcome: "failed", reason: found.reason, message: found.message };
  const [row] = await db
    .insert(inspirationAccounts)
    .values({
      brandId,
      handle,
      platform: "ig",
      url: `https://www.instagram.com/${handle}/`,
      status,
      suggestedBy: input.suggestedBy ?? null,
      pullWindowDays: 90,
      displayName: found.account.displayName,
      pictureUrl: found.account.pictureUrl,
      followers: found.account.followers,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const raced = await findByHandle(brandId, handle);
    if (!raced) throw new Error("Could not save the inspiration account.");
    return { outcome: "exists", account: viewAccount(raced), reels: 0 };
  }
  const reels = input.storeReels ? await storeCreatorMedia(row, found) : 0;
  return { outcome: "added", account: viewAccount((await getById(brandId, row.id)) ?? row), reels };
}

/** Marks a suggestion approved and reads its reels. Null when the brand has no such account. */
export async function approveInspirationAccount(brandId: string, id: string, fetchImpl?: FetchLike): Promise<{ account: InspirationAccountView; reels: number } | null> {
  const [row] = await db.update(inspirationAccounts).set({ status: "approved" }).where(and(eq(inspirationAccounts.id, id), eq(inspirationAccounts.brandId, brandId))).returning();
  if (!row) return null;
  return refreshInspirationAccount(brandId, id, fetchImpl);
}

/** Reads the account's reels again. Null when the brand has no such account. */
export async function refreshInspirationAccount(brandId: string, id: string, fetchImpl?: FetchLike): Promise<{ account: InspirationAccountView; reels: number } | null> {
  if (!(await getById(brandId, id))) return null;
  const outcome = await indexInspirationAccount(id, fetchImpl);
  const row = await getById(brandId, id);
  return row ? { account: viewAccount(row), reels: outcome.reels } : null;
}

/** Removes the account; its reels go with it. */
export async function removeInspirationAccount(brandId: string, id: string): Promise<boolean> {
  const rows = await db.delete(inspirationAccounts).where(and(eq(inspirationAccounts.id, id), eq(inspirationAccounts.brandId, brandId))).returning({ id: inspirationAccounts.id });
  return rows.length > 0;
}
