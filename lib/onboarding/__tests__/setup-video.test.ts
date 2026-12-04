import { describe, expect, it } from "vitest";
import { setupVideo } from "../setup-video";

describe("setupVideo", () => {
  it("returns null for empty or invalid", () => {
    expect(setupVideo()).toBeNull();
    expect(setupVideo("")).toBeNull();
    expect(setupVideo("   ")).toBeNull();
    expect(setupVideo("not a url")).toBeNull();
  });
  it("rejects http", () => {
    expect(setupVideo("http://example.com/a.mp4")).toBeNull();
  });
  it("treats mp4, mov and webm as files", () => {
    expect(setupVideo("https://cdn.example.com/how-to.mp4")).toEqual({ kind: "file", src: "https://cdn.example.com/how-to.mp4" });
    expect(setupVideo("https://cdn.example.com/a.webm?x=1")?.kind).toBe("file");
    expect(setupVideo("https://cdn.example.com/a.MOV")?.kind).toBe("file");
  });
  it("converts youtube watch links", () => {
    expect(setupVideo("https://www.youtube.com/watch?v=abc123")).toEqual({ kind: "embed", src: "https://www.youtube.com/embed/abc123" });
  });
  it("converts youtu.be links", () => {
    expect(setupVideo("https://youtu.be/abc123?t=4")).toEqual({ kind: "embed", src: "https://www.youtube.com/embed/abc123" });
  });
  it("converts loom share links", () => {
    expect(setupVideo("https://www.loom.com/share/deadbeef")).toEqual({ kind: "embed", src: "https://www.loom.com/embed/deadbeef" });
  });
  it("embeds other https urls as is", () => {
    expect(setupVideo("https://player.example.com/v/1")).toEqual({ kind: "embed", src: "https://player.example.com/v/1" });
  });
});
