"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { cutsKey, fetchCuts } from "@/lib/instagram/grid-client";
import { cutsByPost } from "@/lib/calendar/post-view";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { plannedOnly } from "@/lib/calendar/plan-lists";
import { viewRange, type CalendarView } from "@/lib/calendar/views";
import type { CalendarPost, PlannedCut } from "./post-tile";

export const CALENDAR_POSTS = "calendar-posts";
export const CALENDAR_TOTAL = "calendar-total";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: T }).data;
}

/**
 * The Calendar's data: the posts in view, the cut behind each one (by post id), and the true number still to go out
 * with the last date (one small request: the latest queued post and the total).
 */
export function useCalendarData(brand: { id: string; slug: string } | null, view: CalendarView, date: Date) {
  const brandId = brand && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const range = useMemo(() => viewRange(view, date), [view, date]);
  const from = range.from.toISOString();
  const to = range.to.toISOString();

  const postsQ = useQuery({
    queryKey: [CALENDAR_POSTS, brandId, from, to],
    queryFn: () => getJson<{ posts: CalendarPost[] }>(`/api/posts?${new URLSearchParams({ brandId: brandId!, from, to, status: "queued,published,publishing,failed", limit: "500" })}`),
    enabled: Boolean(brandId),
    refetchInterval: 60_000,
  });
  const totalQ = useQuery({
    queryKey: [CALENDAR_TOTAL, brandId],
    queryFn: () => getJson<{ posts: CalendarPost[]; total: number }>(`/api/posts?${new URLSearchParams({ brandId: brandId!, from: new Date().toISOString(), status: "queued", limit: "1", order: "desc" })}`),
    enabled: Boolean(brandId),
    refetchInterval: 60_000,
  });
  const cutsQ = useQuery({ queryKey: cutsKey(brand?.slug), queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug), refetchInterval: 60_000 });

  const byPost = useMemo(() => cutsByPost<ReelCutView>(cutsQ.data ?? []), [cutsQ.data]);
  const planned = useMemo<PlannedCut[]>(() => plannedOnly(cutsQ.data ?? []), [cutsQ.data]);
  return {
    brandId,
    posts: postsQ.data?.posts ?? [],
    /** Cuts in Final review with a date, not on Instagram yet. */
    planned,
    loading: postsQ.isPending && Boolean(brandId),
    failed: postsQ.isError,
    total: totalQ.data?.total ?? null,
    last: totalQ.data?.posts[0]?.scheduledFor ?? null,
    cutOf: (postId: string): ReelCutView | null => byPost.get(postId) ?? null,
  };
}
