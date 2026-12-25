import { describe, expect, it } from "vitest";
import { chatsEnabled } from "../chats";

describe("chatsEnabled", () => {
  it("is off when the setting is missing", () => {
    expect(chatsEnabled({})).toBe(false);
    expect(chatsEnabled(null)).toBe(false);
    expect(chatsEnabled(undefined)).toBe(false);
    expect(chatsEnabled({ rawClipRetention: "7d" } as never)).toBe(false);
  });

  it("is on only when set to true", () => {
    expect(chatsEnabled({ chatsEnabled: true })).toBe(true);
    expect(chatsEnabled({ chatsEnabled: false })).toBe(false);
  });

  it("treats a stray value as off", () => {
    expect(chatsEnabled({ chatsEnabled: "true" })).toBe(false);
    expect(chatsEnabled({ chatsEnabled: 1 })).toBe(false);
    expect(chatsEnabled({ chatsEnabled: null })).toBe(false);
  });
});
