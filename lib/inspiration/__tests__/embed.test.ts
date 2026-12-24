import { describe, expect, it } from "vitest";
import { embedUrl } from "../embed";

describe("embedUrl", () => {
  it("adds embed/ to a reel or post link, without its query or hash", () => {
    expect(embedUrl("https://www.instagram.com/reel/abc123/")).toBe("https://www.instagram.com/reel/abc123/embed/");
    expect(embedUrl("https://instagram.com/p/abc?igsh=x#y")).toBe("https://instagram.com/p/abc/embed/");
    expect(embedUrl("https://www.instagram.com/reels/abc")).toBe("https://www.instagram.com/reels/abc/embed/");
    expect(embedUrl("https://www.instagram.com/tv/abc/")).toBe("https://www.instagram.com/tv/abc/embed/");
  });
  it("refuses other hosts, other pages and odd text", () => {
    for (const raw of [
      null,
      "",
      "not a link",
      "javascript:alert(1)",
      "http://www.instagram.com/reel/abc/",
      "https://evil.com/reel/abc/",
      "https://instagram.com.evil.com/reel/abc/",
      "https://www.instagram.com:444/reel/abc/",
      "https://www.instagram.com/maker/",
      "https://www.instagram.com/reel/",
      "https://www.instagram.com/reel/../accounts/login/",
    ]) {
      expect(embedUrl(raw)).toBeNull();
    }
  });
});
