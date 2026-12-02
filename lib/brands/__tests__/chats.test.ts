import { describe, expect, it } from "vitest";
import { chatsEnabled } from "../chats";

describe("chatsEnabled", () => {
  it("is on when the setting is missing", () => {
    expect(chatsEnabled({})).toBe(true);
    expect(chatsEnabled(null)).toBe(true);
    expect(chatsEnabled(undefined)).toBe(true);
    expect(chatsEnabled({ rawClipRetention: "7d" } as never)).toBe(true);
  });

  it("is on when set on, and off only when set to false", () => {
    expect(chatsEnabled({ chatsEnabled: true })).toBe(true);
    expect(chatsEnabled({ chatsEnabled: false })).toBe(false);
  });

  it("treats a stray value as on, never as off", () => {
    expect(chatsEnabled({ chatsEnabled: "false" })).toBe(true);
    expect(chatsEnabled({ chatsEnabled: 0 })).toBe(true);
    expect(chatsEnabled({ chatsEnabled: null })).toBe(true);
  });
});
