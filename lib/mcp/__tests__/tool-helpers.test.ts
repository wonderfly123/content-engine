import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { describe, expect, it } from "vitest";
import { briefs } from "@/lib/db/schema";
import type { BrandAccess } from "@/lib/auth/workspace";
import { clip, clipFields, openableUrl, pageOf, requireBrandRecord, takePage, type OwnedCheck } from "../tools/helpers";

const brandA = { id: "brand-a", slug: "alpha", name: "Alpha", workspaceId: "w1", role: "organization_admin" as const };

/** What requireOwned answers for a record: access to the brand the record belongs to. */
const ownedBy = (brandId: string): OwnedCheck => async () => ({ brandId, workspaceId: "w1" }) as unknown as BrandAccess;

describe("requireBrandRecord", () => {
  it("accepts a record of the brand the call was checked for", async () => {
    const access = await requireBrandRecord({ brand: brandA }, briefs, "rec-1", ownedBy("brand-a"));
    expect(access.brandId).toBe("brand-a");
  });

  it("refuses a record of another brand the caller can reach, with the same 404 as a missing record", async () => {
    const err = await requireBrandRecord({ brand: brandA }, briefs, "rec-1", ownedBy("brand-b")).catch((e) => e);
    expect(err).toMatchObject({ name: "AccessError", status: 404, message: "Not found." });
  });

  it("passes on the record-level refusal (not theirs, or missing)", async () => {
    const refuse: OwnedCheck = async () => {
      throw Object.assign(new Error("Not found."), { name: "AccessError", status: 404 });
    };
    await expect(requireBrandRecord({ brand: brandA }, briefs, "rec-1", refuse)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses when the call has no brand", async () => {
    await expect(requireBrandRecord({}, briefs, "rec-1", ownedBy("brand-a"))).rejects.toMatchObject({ status: 404 });
  });

  it("does not even look the record up when there is no brand", async () => {
    let looked = false;
    await requireBrandRecord({}, briefs, "x", async () => {
      looked = true;
      return ownedBy("brand-a")(briefs, "x");
    }).catch(() => undefined);
    expect(looked).toBe(false);
  });
});

describe("output helpers", () => {
  it("cuts long text and says so", () => {
    expect(clip("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(clip("abc", 3)).toEqual({ text: "abc", truncated: false });
    expect(clip(null, 3)).toEqual({ text: "", truncated: false });
  });

  it("lists which fields were cut, and nothing when none were", () => {
    expect(clipFields({ a: "xxxx", b: "y" }, { a: 2, b: 5 })).toEqual({ a: "xx", b: "y", truncated: ["a"] });
    expect(clipFields({ a: "x" }, { a: 5 })).toEqual({ a: "x" });
  });

  it("caps pages at 50 and reports whether more exist", () => {
    expect(pageOf({})).toEqual({ limit: 20, offset: 0 });
    expect(pageOf({ limit: 500, offset: 3 })).toEqual({ limit: 50, offset: 3 });
    expect(takePage([1, 2, 3], 2, 0)).toEqual({ items: [1, 2], offset: 0, limit: 2, hasMore: true });
    expect(takePage([1, 2], 2, 0).hasMore).toBe(false);
  });

  it("only lets https links out (never a storage key or path)", () => {
    expect(openableUrl("https://x.test/a")).toBe("https://x.test/a");
    expect(openableUrl("r2://bucket/key")).toBeNull();
    expect(openableUrl("/Volumes/disk/clip.mov")).toBeNull();
    expect(openableUrl(null)).toBeNull();
  });
});
