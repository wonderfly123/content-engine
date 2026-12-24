import type { SupportRequestsView } from "@/app/api/support/access-requests/route";
import type { RequestDecision, RequestStatus } from "@/lib/auth/access-requests";

export const REQUESTS_KEY = ["support-access-requests"] as const;
export const requestsKey = (status: RequestStatus, page: number) => [...REQUESTS_KEY, status, page] as const;

const URL_PATH = "/api/support/access-requests";

async function read<T>(res: Response, field: keyof T): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || !json[field]) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export async function fetchRequests(status: RequestStatus, page: number): Promise<SupportRequestsView> {
  return read<SupportRequestsView>(await fetch(`${URL_PATH}?status=${status}&page=${page}`, { cache: "no-store" }), "requests");
}

export async function fetchRequestEmails(status: RequestStatus): Promise<string[]> {
  const json = await read<{ emails: string[] }>(await fetch(`${URL_PATH}?status=${status}&emails=1`, { cache: "no-store" }), "emails");
  return json.emails;
}

export async function patchRequest(body: { id: string; action: RequestDecision; status: RequestStatus; page: number }): Promise<SupportRequestsView> {
  return read<SupportRequestsView>(await fetch(URL_PATH, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), "requests");
}
