import type { ConnectionStatus } from "@/lib/connections/check";

export type BrandSocialState = "connected" | "needs_reconnecting" | "none";

/** One brand's social state: nothing connected, all fine, or at least one account that needs reconnecting. */
export function brandSocialState(rows: ConnectionStatus[]): BrandSocialState {
  if (rows.length === 0) return "none";
  return rows.some((c) => c.status !== "connected" || c.lastCheckError) ? "needs_reconnecting" : "connected";
}

export interface OrganizationBrand {
  id: string;
  name: string;
  connections: ConnectionStatus[];
  state: BrandSocialState;
  chatsEnabled: boolean;
}

/** The brands of each organization (by organization id) with their connections, from the Support connections data. */
export function groupBrandsByOrganization(
  brands: Array<{ id: string; name: string; workspaceId: string; chatsEnabled: boolean }>,
  connections: ConnectionStatus[],
): Map<string, OrganizationBrand[]> {
  const out = new Map<string, OrganizationBrand[]>();
  for (const b of brands) {
    const rows = connections.filter((c) => c.brandId === b.id);
    const list = out.get(b.workspaceId) ?? [];
    list.push({ id: b.id, name: b.name, connections: rows, state: brandSocialState(rows), chatsEnabled: b.chatsEnabled });
    out.set(b.workspaceId, list);
  }
  return out;
}
