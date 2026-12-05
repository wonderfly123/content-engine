import type { SupportWorkspace } from "@/app/api/support/workspaces/route";

export type OrganizationPatch = { id: string; status: "active" | "disabled" } | { id: string; storageLimitGb: number | null };

/** Reads (no patch) or changes (patch) the organizations through /api/support/workspaces; both answer the whole list. */
export async function requestOrganizations(patch?: OrganizationPatch): Promise<SupportWorkspace[]> {
  const res = await fetch(
    "/api/support/workspaces",
    patch ? { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) } : { cache: "no-store" },
  );
  const json = (await res.json().catch(() => ({}))) as { workspaces?: SupportWorkspace[]; error?: string };
  if (!res.ok || !json.workspaces) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.workspaces;
}

export const gb = (bytes: number): string => (bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1);
