import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ tryBrand: vi.fn(), listBrandIds: vi.fn(), rows: [] as unknown[][] }));

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/workspace", () => ({
  BRAND_ADMIN_ONLY: "",
  ORGANIZATION_ADMIN_ONLY: "",
  tryBrand: mocks.tryBrand,
  listBrandIds: mocks.listBrandIds,
  tryOrganizationAdmin: async () => null,
  tryWorkspace: async () => null,
}));
// Every query answers with the next prepared rows, however it is chained.
vi.mock("@/lib/db", () => {
  const query = (): unknown =>
    new Proxy({}, { get: (_, prop) => (prop === "then" ? (done: (rows: unknown) => void) => done(mocks.rows.shift() ?? []) : query) });
  return { db: { select: query } };
});
vi.mock("@/lib/credentials/view", () => ({ connectionsForCaller: async () => null }));
vi.mock("@/lib/conversations/phones", () => ({ phoneForCaller: async () => null }));
vi.mock("@/components/settings/connections-card", () => ({ ConnectionsCard: () => null }));
vi.mock("@/components/settings/phone-card", () => ({ PhoneCard: () => null }));
vi.mock("@/app/onboarding/[brandId]/steps/3-review-profile", () => ({ Step3ReviewProfile: () => null }));
vi.mock("@/app/onboarding/[brandId]/steps/4-icps", () => ({ Step4Icps: () => null }));
vi.mock("@/app/onboarding/[brandId]/steps/6-channels", () => ({ Step6Channels: () => null }));
vi.mock("../app-colors/app-colors-card", () => ({ AppColorsCard: () => null }));
vi.mock("../editor-style/editor-style", () => ({ EditorStyle: () => null }));
vi.mock("../music/music-library", () => ({ MusicLibrary: () => null }));
vi.mock("../chats/chats-settings", () => ({ ChatsSettings: () => null }));
vi.mock("../storage/storage-settings", () => ({ StorageSettings: () => null }));
vi.mock("../people/people-settings", () => ({ PeopleSettings: () => null }));

import { SettingsBrandContent } from "../brand-sync";
import SettingsPage from "../page";

type Element = ReactElement<{ children?: ReactNode; renderedBrandId?: string }>;

function find(node: ReactNode, type: unknown): Element | null {
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean) ?? null;
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const element = node as Element;
  return element.type === type ? element : find(element.props.children, type);
}

const brand = (id: string) => ({ id, name: id, workspaceId: "org", settingsJson: {} });

async function brandContent(brandId?: string) {
  return find(await SettingsPage({ searchParams: Promise.resolve({ brandId }) }), SettingsBrandContent);
}

beforeEach(() => {
  // The test build compiles JSX to React.createElement; the page relies on Next's automatic import.
  vi.stubGlobal("React", React);
  mocks.rows.length = 0;
  mocks.listBrandIds.mockResolvedValue(["recent"]);
  mocks.tryBrand.mockImplementation(async (id: string) => (id === "theirs" ? null : { brandId: id, role: "brand_admin" }));
});

describe("Settings page brand", () => {
  it("keys the brand tabs by the brand in the address, so another brand's form state is dropped", async () => {
    mocks.rows.push([brand("asked")]);
    const content = await brandContent("asked");
    expect(content?.key).toBe("asked");
    expect(content?.props.renderedBrandId).toBe("asked");
  });

  it("without a brand in the address, renders the caller's most recently updated one under its own key", async () => {
    mocks.rows.push([brand("recent")]);
    expect((await brandContent())?.key).toBe("recent");
  });

  it("never renders a brand the caller cannot reach", async () => {
    mocks.rows.push([brand("recent")]);
    expect((await brandContent("theirs"))?.key).toBe("recent");
  });
});
