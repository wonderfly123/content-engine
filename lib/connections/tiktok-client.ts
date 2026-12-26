"use client";

/** Reading a brand's TikTok connection and posting limits in the browser. */
import { useQuery } from "@tanstack/react-query";
import type { TikTokCreator } from "@/lib/publishing/tiktok-options";
import type { TikTokAccountStatus } from "./tiktok-account";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

/** Whether TikTok is set up on this server and connected for the brand. `enabled` stays false until the server says so. */
export function useTikTokAccount(brandId: string | null | undefined): TikTokAccountStatus {
  const q = useQuery({
    queryKey: ["tiktok-account", brandId],
    queryFn: () => getJson<TikTokAccountStatus>(`/api/tiktok/account?${new URLSearchParams({ brandId: brandId! })}`),
    enabled: Boolean(brandId),
    staleTime: 60_000,
  });
  return q.data ?? { enabled: false, status: null, accountName: null };
}

/** What the account may post right now: read again each time the form opens, as TikTok requires. */
export function useTikTokCreator(brandId: string | null | undefined, on: boolean) {
  return useQuery({
    queryKey: ["tiktok-creator", brandId],
    queryFn: () => getJson<{ creator: TikTokCreator }>(`/api/tiktok/creator?${new URLSearchParams({ brandId: brandId! })}`).then((r) => r.creator),
    enabled: Boolean(brandId) && on,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
}
