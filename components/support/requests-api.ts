import type { SupportAccessRequest } from "@/app/api/support/access-requests/route";
import type { RequestDecision } from "@/lib/auth/access-requests";

export const REQUESTS_KEY = ["support-access-requests"] as const;

async function read(res: Response): Promise<SupportAccessRequest[]> {
  const json = (await res.json().catch(() => ({}))) as { requests?: SupportAccessRequest[]; error?: string };
  if (!res.ok || !json.requests) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.requests;
}

export async function fetchRequests(): Promise<SupportAccessRequest[]> {
  return read(await fetch("/api/support/access-requests", { cache: "no-store" }));
}

export async function patchRequest(body: { id: string; action: RequestDecision }): Promise<SupportAccessRequest[]> {
  return read(await fetch("/api/support/access-requests", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}
