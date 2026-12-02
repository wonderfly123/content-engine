import type { AdminUser } from "@/app/api/admin/users/route";
import type { AdminWorkspace } from "@/app/api/admin/workspaces/route";
import type { Placement } from "@/lib/auth/approve";

/** The one query key for the people list, so the tab's count and the page share a single fetch. */
export const PEOPLE_KEY = ["admin-users"] as const;
export const WORKSPACES_KEY = ["admin-workspaces-people"] as const;

export type ApproveChoice = { role: "user" | "admin"; placement: Placement };

async function read<T>(res: Response, field: string): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
  if (!res.ok || json[field] === undefined) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json[field] as T;
}

export async function fetchPeople(): Promise<AdminUser[]> {
  return read<AdminUser[]>(await fetch("/api/admin/users", { cache: "no-store" }), "users");
}

export async function patchPeople(body: { id: string; action: "disable" | "make_admin" | "make_user" | "delete" } | ({ id: string; action: "approve" } & ApproveChoice)): Promise<AdminUser[]> {
  const res = await fetch("/api/admin/users", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return read<AdminUser[]>(res, "users");
}

export async function fetchWorkspaces(): Promise<{ workspaces: AdminWorkspace[]; homeWorkspaceId: string | null }> {
  const res = await fetch("/api/admin/workspaces", { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { workspaces?: AdminWorkspace[]; homeWorkspaceId?: string | null; error?: string };
  if (!res.ok || !json.workspaces) throw new Error(json.error ?? `HTTP ${res.status}`);
  return { workspaces: json.workspaces, homeWorkspaceId: json.homeWorkspaceId ?? null };
}
