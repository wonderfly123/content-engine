import { beforeEach, describe, expect, it, vi } from "vitest";

const BRAND_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "33333333-3333-4333-8333-333333333333";

let row: Record<string, unknown> | undefined;
let ownedFails = false;
let notConfigured = false;
let lastSign: { key: string; expiresIn: number; downloadAs?: string } | null = null;

class StorageNotConfiguredError extends Error {}

vi.mock("@/lib/db", () => ({ db: { select: () => ({ from: () => ({ where: async () => (row ? [row] : []) }) }) } }));
vi.mock("@/lib/db/schema", () => ({ assets: { id: "id", brandId: "brand_id", storageUrl: "s", label: "l", sourcePath: "p", mimeType: "m", kind: "k" } }));
vi.mock("drizzle-orm", () => ({ and: (...a: unknown[]) => ({ _and: a }), eq: (a: unknown, b: unknown) => ({ _eq: [a, b] }) }));
vi.mock("@/lib/storage/r2", () => ({
  R2_URI_PREFIX: "r2://",
  StorageNotConfiguredError,
  presignGet: (key: string, expiresIn: number, opts: { downloadAs?: string }) => {
    if (notConfigured) throw new StorageNotConfiguredError("no");
    lastSign = { key, expiresIn, downloadAs: opts.downloadAs };
    return `https://signed.test/${key}?name=${encodeURIComponent(opts.downloadAs ?? "")}`;
  },
}));
vi.mock("@/lib/auth/workspace", () => {
  class AccessError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    AccessError,
    // Like the real guard: an AccessError becomes its status. requireOwned also covers a Viewer (read access) and a non-uuid id.
    guard: <A extends unknown[]>(handler: (...args: A) => Promise<Response>) => async (...args: A) => {
      try {
        return await handler(...args);
      } catch (err) {
        if (err instanceof AccessError) return Response.json({ error: "not_found" }, { status: err.status });
        throw err;
      }
    },
    requireOwned: async (_t: unknown, id: string) => {
      if (ownedFails || !/^[0-9a-f-]{36}$/.test(id)) throw new AccessError(404, "Not found.");
      return { brandId: BRAND_ID };
    },
  };
});

const { GET } = await import("../download/route");
const get = (id = ASSET_ID) => GET(new Request(`http://localhost/api/assets/${id}/download`) as never, { params: Promise.resolve({ id }) });

beforeEach(() => {
  row = { storageUrl: "r2://ws/x/clip.mov", label: "Sunset toast", sourcePath: "Day 1/IMG_0001.MOV", mimeType: "video/quicktime", kind: "video" };
  ownedFails = false;
  notConfigured = false;
  lastSign = null;
});

describe("GET /api/assets/[id]/download", () => {
  it("redirects an r2 asset to a short signed link that saves under a readable name", async () => {
    const res = await get();
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("location")).toContain("https://signed.test/ws/x/clip.mov");
    expect(lastSign).toEqual({ key: "ws/x/clip.mov", expiresIn: 600, downloadAs: "IMG_0001.mov" });
  });

  it("answers 404 no_file for a posted asset or an outside link, and never redirects", async () => {
    for (const storageUrl of ["https://www.instagram.com/p/abc/", "http://example.com/a.mp4"]) {
      row = { ...row, storageUrl };
      const res = await get();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "no_file" });
    }
    expect(lastSign).toBeNull();
  });

  it("answers 404 for an asset of another brand (no row) and for a foreign or non-uuid id", async () => {
    row = undefined;
    const missing = await get();
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
    ownedFails = true;
    expect((await get()).status).toBe(404);
    ownedFails = false;
    expect((await get("not-a-uuid")).status).toBe(404);
  });

  it("answers 503 when storage is not set up", async () => {
    notConfigured = true;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "storage_not_configured" });
  });
});
