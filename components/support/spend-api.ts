import type { SpendView } from "@/app/api/support/spend/route";

export const usd = (n: number): string => `$${n.toFixed(2)}`;

export async function loadSpend(month: string): Promise<SpendView> {
  const res = await fetch(`/api/support/spend?month=${encodeURIComponent(month)}`, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as Partial<SpendView> & { error?: string };
  if (!res.ok || !json.organizations) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as SpendView;
}

export async function saveServiceAmount(input: { month: string; service: string; amountUsd: number; note: string | null }): Promise<SpendView> {
  const res = await fetch("/api/support/spend", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const json = (await res.json().catch(() => ({}))) as Partial<SpendView> & { error?: string };
  if (!res.ok || !json.organizations) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as SpendView;
}

/** This month as "YYYY-MM" in UTC, the picker's default. */
export const thisMonth = (): string => new Date().toISOString().slice(0, 7);
