import { describe, expect, it } from "vitest";
import type { ConnectionStatus } from "@/lib/connections/check";
import { brandSocialState, groupBrandsByOrganization } from "../brand-connections";

function conn(over: Partial<ConnectionStatus>): ConnectionStatus {
  return { id: "c", brandId: "b1", brandName: "B", brandSlug: "b", channel: "instagram", status: "connected", accountName: null, lastCheckedAt: null, lastCheckError: null, ...over };
}

describe("brandSocialState", () => {
  it("is none without connections", () => expect(brandSocialState([])).toBe("none"));
  it("is connected when every account is fine", () => expect(brandSocialState([conn({}), conn({ channel: "facebook" })])).toBe("connected"));
  it("needs reconnecting when an account expired, was revoked, errored or failed its check", () => {
    for (const status of ["expired", "revoked", "error"] as const) expect(brandSocialState([conn({}), conn({ status })])).toBe("needs_reconnecting");
    expect(brandSocialState([conn({ lastCheckError: "bad token" })])).toBe("needs_reconnecting");
  });
});

describe("groupBrandsByOrganization", () => {
  it("lists every brand under its organization, connected or not", () => {
    const grouped = groupBrandsByOrganization(
      [{ id: "b1", name: "One", workspaceId: "o1", chatsEnabled: true }, { id: "b2", name: "Two", workspaceId: "o1", chatsEnabled: false }, { id: "b3", name: "Three", workspaceId: "o2", chatsEnabled: false }],
      [conn({ brandId: "b1" }), conn({ id: "d", brandId: "b3", status: "expired" })],
    );
    expect(grouped.get("o1")?.map((b) => [b.name, b.state])).toEqual([["One", "connected"], ["Two", "none"]]);
    expect(grouped.get("o1")?.map((b) => b.chatsEnabled)).toEqual([true, false]);
    expect(grouped.get("o2")?.map((b) => [b.name, b.state])).toEqual([["Three", "needs_reconnecting"]]);
  });
});
