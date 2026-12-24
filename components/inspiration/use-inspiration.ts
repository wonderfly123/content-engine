"use client";

import { useQuery } from "@tanstack/react-query";
import type { InspirationList } from "@/lib/inspiration/types";

export const inspirationKey = (brandId: string) => ["inspiration", brandId] as const;

export function useInspiration(brandId: string) {
  return useQuery({
    queryKey: inspirationKey(brandId),
    staleTime: 15_000,
    queryFn: async (): Promise<InspirationList> => {
      const res = await fetch(`/api/inspiration?brandId=${brandId}`);
      if (!res.ok) throw new Error("Could not load inspiration.");
      return (await res.json()) as InspirationList;
    },
  });
}

/** Makes a call and throws the server's message (or the fallback) when it fails. */
async function call(url: string, fallback: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  if (!res.ok) throw new Error(body?.message ?? fallback);
  return body;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const addCreator = (brandId: string, handle: string) => call("/api/inspiration", "Could not add the creator.", json("POST", { brandId, handle }));
export const approveCreator = (id: string) => call(`/api/inspiration/${id}`, "Could not approve the creator.", json("PATCH", { status: "approved" }));
export const removeCreator = (id: string) => call(`/api/inspiration/${id}`, "Could not remove the creator.", { method: "DELETE" });
export const refreshCreator = (id: string) => call(`/api/inspiration/${id}/refresh`, "Could not refresh the creator.", { method: "POST" }) as Promise<{ account: { lastError: string | null }; reels: number }>;

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const short = (n: number) => compact.format(n);
