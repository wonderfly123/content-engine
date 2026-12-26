import { describe, expect, it } from "vitest";
import { resolveSettingsTab, showsAnotherBrand } from "../tabs";

const full = { hasBrand: true, brandAdmin: true, organizationAdmin: true };

describe("resolveSettingsTab", () => {
  it("opens a requested tab that exists", () => {
    expect(resolveSettingsTab("icps", full)).toBe("icps");
    expect(resolveSettingsTab("ai-keys", full)).toBe("ai-keys");
    expect(resolveSettingsTab("social-accounts", full)).toBe("social-accounts");
    expect(resolveSettingsTab("team", full)).toBe("team");
  });

  it("opens Comment replies for every member of a brand", () => {
    expect(resolveSettingsTab("comment-replies", full)).toBe("comment-replies");
    expect(resolveSettingsTab("comment-replies", { ...full, brandAdmin: false, organizationAdmin: false })).toBe("comment-replies");
    expect(resolveSettingsTab("comment-replies", { hasBrand: false, brandAdmin: false, organizationAdmin: true })).toBe("ai-keys");
  });

  it("opens Chats only while it has something to show", () => {
    expect(resolveSettingsTab("chats", { ...full, chats: true })).toBe("chats");
    expect(resolveSettingsTab("chats", full)).toBe("persona");
  });

  it("sends the old Integrations links to Social accounts when a brand is active", () => {
    for (const old of ["integrations", "app", "connections", "channels"]) {
      expect(resolveSettingsTab(old, full)).toBe("social-accounts");
    }
  });

  it("sends the old Integrations links to AI keys when no brand is active", () => {
    const noBrand = { hasBrand: false, brandAdmin: false, organizationAdmin: true };
    for (const old of ["integrations", "app", "connections", "channels"]) {
      expect(resolveSettingsTab(old, noBrand)).toBe("ai-keys");
    }
  });

  it("keeps the old people link working", () => {
    expect(resolveSettingsTab("people", full)).toBe("team");
  });

  it("falls back to Persona & Voice with a brand and to AI keys without one", () => {
    expect(resolveSettingsTab(undefined, full)).toBe("persona");
    expect(resolveSettingsTab("nonsense", full)).toBe("persona");
    expect(resolveSettingsTab(undefined, { hasBrand: false, brandAdmin: false, organizationAdmin: true })).toBe("ai-keys");
    // Nothing is visible without a brand to someone who is not an organization admin.
    expect(resolveSettingsTab(undefined, { hasBrand: false, brandAdmin: false, organizationAdmin: false })).toBe("persona");
  });

  it("does not open a tab the caller cannot see", () => {
    const editor = { hasBrand: true, brandAdmin: false, organizationAdmin: false };
    expect(resolveSettingsTab("music", editor)).toBe("persona");
    expect(resolveSettingsTab("storage", editor)).toBe("persona");
    expect(resolveSettingsTab("team", editor)).toBe("persona");
    // The Organization group is an organization admin's: AI keys included.
    expect(resolveSettingsTab("ai-keys", editor)).toBe("persona");
    expect(resolveSettingsTab("integrations", { hasBrand: false, brandAdmin: false, organizationAdmin: false })).toBe("persona");
    const noBrand = { hasBrand: false, brandAdmin: false, organizationAdmin: true };
    expect(resolveSettingsTab("persona", noBrand)).toBe("ai-keys");
    expect(resolveSettingsTab("social-accounts", noBrand)).toBe("ai-keys");
  });
});

describe("showsAnotherBrand", () => {
  it("is true when the page was rendered for a brand other than the switcher's", () => {
    expect(showsAnotherBrand("b", "a")).toBe(true);
    expect(showsAnotherBrand("b", null)).toBe(true);
  });

  it("is false for the same brand, or while the switcher's brand is not known", () => {
    expect(showsAnotherBrand("a", "a")).toBe(false);
    expect(showsAnotherBrand(null, "a")).toBe(false);
    expect(showsAnotherBrand(undefined, null)).toBe(false);
  });
});
