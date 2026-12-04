import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "11111111-1111-4111-8111-111111111111";
const ID = "33333333-3333-4333-8333-333333333333";
let assetRow: Record<string, unknown>;

vi.mock("@/lib/db", () => ({ db: { select: () => ({ from: () => ({ innerJoin: () => ({ where: async () => [] }), where: async () => [{ count: 0 }] }) }) } }));
vi.mock("@/lib/db/schema", () => ({ assets: {}, draftAssets: {}, drafts: {} }));
vi.mock("drizzle-orm", () => ({ and: () => ({}), eq: () => ({}), sql: Object.assign(() => ({}), { raw: () => ({}) }) }));
vi.mock("@/lib/assets/list", () => ({ getAssetRow: async () => assetRow }));
vi.mock("@/lib/assets/events", () => ({ assignAssetEvent: vi.fn(), updateEvent: vi.fn() }));
vi.mock("@/lib/assets/people", () => ({ peopleOfAsset: async () => [] }));
vi.mock("@/lib/assets/viewable", () => ({ viewable: <T,>(r: T) => r }));
vi.mock("@/lib/storage/r2", () => ({ presignGet: (key: string) => `https://signed.test/${key}` }));
vi.mock("@/lib/auth/workspace", () => ({
  guard: <A extends unknown[]>(h: (...a: A) => unknown) => h,
  requireOwned: async () => ({ brandId: "b", workspaceId: WS }),
}));

const { GET } = await import("../route");
const get = async () => (await (await GET({} as never, { params: Promise.resolve({ id: ID }) })).json()) as { asset: Record<string, unknown> };

beforeEach(() => {
  assetRow = { id: ID, kind: "image", label: "IMG_1", mimeType: "image/heic", sourcePath: "IMG_1.HEIC", storageUrl: "r2://ws/x/IMG_1.HEIC", thumbnailUrl: "https://t/thumb.jpg", tags: [] };
});

describe("GET /api/assets/[id] previewUrl", () => {
  it("is the signed tagging picture for a HEIC original", async () => {
    expect((await get()).asset.previewUrl).toBe(`https://signed.test/ws/${WS}/frames/${ID}-sheet.jpg`);
  });
  it("is null when the original displays in a browser", async () => {
    assetRow = { ...assetRow, mimeType: "image/jpeg", sourcePath: "a.jpg", storageUrl: "r2://ws/x/a.jpg" };
    expect((await get()).asset.previewUrl).toBeNull();
  });
});
