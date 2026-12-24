import type { QueryClient } from "@tanstack/react-query";
import type { AppColors } from "@/lib/brands/app-colors";

export interface AppColorsResponse {
  appColors: AppColors | null;
  hasWebsite: boolean;
  canEdit: boolean;
  /** Only after looking on the website: what was found there. */
  found?: string[];
}

export type AppColorsAction = { method: "PATCH"; body: { status: "kept"; accent: string } | { status: "off" } } | { method: "POST" };

export async function appColorsRequest(brandId: string, action?: AppColorsAction): Promise<AppColorsResponse> {
  const url = `/api/brands/${encodeURIComponent(brandId)}/app-colors`;
  const init: RequestInit = !action
    ? { cache: "no-store" }
    : action.method === "POST"
      ? { method: "POST" }
      : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action.body) };
  const res = await fetch(url, init);
  const json = (await res.json().catch(() => ({}))) as Partial<AppColorsResponse> & { error?: string };
  if (!res.ok || json.appColors === undefined) throw new Error(json.error ?? "Couldn't save the colors. Try again.");
  return json as AppColorsResponse;
}

/**
 * Puts the saved colours into the cached brand list, so the app recolours without a reload. Resolves once
 * the list has been read again: drop a preview after that, not before, or the old colour shows for a moment.
 */
export function applyToBrandList(qc: QueryClient, brandId: string, appColors: AppColors | null): Promise<void> {
  qc.setQueryData<{ brands: Array<{ id: string; appColors?: AppColors | null }> }>(["brands"], (list) =>
    list ? { ...list, brands: list.brands.map((b) => (b.id === brandId ? { ...b, appColors } : b)) } : list,
  );
  return qc.invalidateQueries({ queryKey: ["brands"] });
}
