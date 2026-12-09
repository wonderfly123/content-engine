"use client";

import { useQuery } from "@tanstack/react-query";
import { EVENT_TYPE_LABEL, RIGHTS_LABEL } from "@/app/(brand)/assets/filters";

/** An event as GET /api/assets/events returns it. Every fact but the name can be null. */
export interface AssetEvent {
  id: string;
  name: string;
  eventDate: string | null;
  month: string | null;
  client: string | null;
  eventType: string | null;
  usageRights: string | null;
  notes: string | null;
  /** Instagram usernames, no "@", the client's first. */
  instagramHandles: string[];
  assetCount: number;
}

export const EVENT_TYPE_OPTIONS = Object.entries(EVENT_TYPE_LABEL);
/** Rights a person can choose (the facet's "Not set" is the empty choice). */
export const RIGHTS_OPTIONS = Object.entries(RIGHTS_LABEL).filter(([v]) => v !== "unset");

export function useAssetEvents(brandId: string | undefined) {
  return useQuery({
    queryKey: ["assets", "events", brandId],
    enabled: Boolean(brandId),
    staleTime: 15_000,
    queryFn: async (): Promise<AssetEvent[]> => {
      const res = await fetch(`/api/assets/events?brandId=${brandId}`);
      if (!res.ok) throw new Error("Could not load events.");
      const body = (await res.json()) as { events?: AssetEvent[] };
      return (body.events ?? []).map((e) => ({ ...e, instagramHandles: e.instagramHandles ?? [], assetCount: e.assetCount ?? 0 }));
    },
  });
}

/** The handles as the field shows them: "@a, @b". */
export const handlesText = (handles: readonly string[] | undefined): string => (handles ?? []).map((h) => `@${h}`).join(", ");

export type EventPatch = Partial<Record<"name" | "eventDate" | "month" | "client" | "eventType" | "usageRights" | "notes", string | null>>;

/** What changed between the event and the form (blank means cleared). Pure, so it is tested. */
export function eventChanges(event: AssetEvent, form: Record<keyof EventPatch, string>): EventPatch {
  const out: EventPatch = {};
  const keys = Object.keys(form) as Array<keyof EventPatch>;
  for (const k of keys) {
    const now = form[k].trim();
    const before = (event[k] ?? "") as string;
    if (now !== before) out[k] = k === "name" ? now : now === "" ? null : now;
  }
  return out;
}
