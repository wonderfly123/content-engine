import type { SupportUser } from "@/app/api/support/users/route";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";
import type { Flag } from "@/lib/auth/access";
import type { Placement } from "@/lib/auth/approve";

/** The one query key for the people list, so the tab's count and the page share a single fetch. */
export const PEOPLE_KEY = ["support-users"] as const;
export const WORKSPACES_KEY = ["support-workspaces-people"] as const;

export type ApproveChoice = { role: "user" | "support"; placement: Placement };

async function read<T>(res: Response, field: string): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
  if (!res.ok || json[field] === undefined) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json[field] as T;
}

export async function fetchPeople(): Promise<SupportUser[]> {
  return read<SupportUser[]>(await fetch("/api/support/users", { cache: "no-store" }), "users");
}

export async function patchPeople(body: { id: string; action: "disable" | "make_support" | "make_user" | "delete" } | { id: string; action: "set_flags"; flags: Flag[] } | ({ id: string; action: "approve" } & ApproveChoice)): Promise<SupportUser[]> {
  const res = await fetch("/api/support/users", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return read<SupportUser[]>(res, "users");
}

export async function fetchWorkspaces(): Promise<{ workspaces: SupportWorkspace[]; homeWorkspaceId: string | null }> {
  const res = await fetch("/api/support/workspaces", { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { workspaces?: SupportWorkspace[]; homeWorkspaceId?: string | null; error?: string };
  if (!res.ok || !json.workspaces) throw new Error(json.error ?? `HTTP ${res.status}`);
  return { workspaces: json.workspaces, homeWorkspaceId: json.homeWorkspaceId ?? null };
}
