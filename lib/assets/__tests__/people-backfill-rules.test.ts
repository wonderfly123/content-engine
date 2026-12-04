/** The backfill's pure rules: which assets have a file to read, and how a --refs folder maps to people. */
import { describe, expect, it } from "vitest";
import { classifySource, isDirectMediaUrl, NOT_A_FILE_REASON, planRefs, unknownRefsMessage } from "../people-backfill-rules";

const none = { storageUrl: null, thumbnailUrl: null, sheetStored: false };

describe("classifySource", () => {
  it("checks a post from its cover picture when that is a web link", () => {
    expect(classifySource({ storageUrl: "https://www.instagram.com/p/abc/", thumbnailUrl: "https://x.public.blob.vercel-storage.com/covers/abc", sheetStored: false })).toEqual({ use: "picture" });
  });
  it("reads r2 files and direct links to media files as files", () => {
    expect(classifySource({ ...none, storageUrl: "r2://ws/x/clip.mp4" })).toEqual({ use: "file" });
    expect(classifySource({ ...none, storageUrl: "https://cdn.example.com/a/clip.MP4?sig=1" })).toEqual({ use: "file" });
    expect(classifySource({ ...none, storageUrl: "https://cdn.example.com/a/photo.jpg" })).toEqual({ use: "file" });
  });

  it("skips an Instagram page link as not a file we hold", () => {
    for (const storageUrl of ["https://www.instagram.com/p/ABC123/", "https://www.instagram.com/reel/XYZ/?igsh=1", "https://example.com/watch"]) {
      expect(classifySource({ ...none, storageUrl })).toEqual({ use: "skip", reason: NOT_A_FILE_REASON });
    }
    expect(classifySource(none)).toEqual({ use: "skip", reason: "not a file we hold" });
  });

  it("checks the one stored picture instead of skipping when a thumbnail or tagging picture is held in R2", () => {
    const page = "https://www.instagram.com/p/ABC123/";
    expect(classifySource({ storageUrl: page, thumbnailUrl: "r2://ws/x/thumb.jpg", sheetStored: false })).toEqual({ use: "picture" });
    expect(classifySource({ storageUrl: page, thumbnailUrl: null, sheetStored: true })).toEqual({ use: "picture" });
    // No thumbnail and no tagging picture: nothing to read.
    expect(classifySource({ storageUrl: page, thumbnailUrl: null, sheetStored: false })).toEqual({ use: "skip", reason: NOT_A_FILE_REASON });
  });

  it("a file wins over a stored picture", () => {
    expect(classifySource({ storageUrl: "r2://ws/x/clip.mp4", thumbnailUrl: "r2://ws/x/t.jpg", sheetStored: true })).toEqual({ use: "file" });
  });

  it("tells a media link from a page", () => {
    expect(isDirectMediaUrl("http://cdn.example.com/a.mp4")).toBe(false);
    expect(isDirectMediaUrl("https://cdn.example.com/a.mp4")).toBe(true);
    expect(isDirectMediaUrl("not a url")).toBe(false);
    expect(isDirectMediaUrl(null)).toBe(false);
  });
});

describe("planRefs", () => {
  const people = [
    { id: "p1", name: "Jordan Millhausen" },
    { id: "p2", name: "Corey" },
  ];

  it("maps each subfolder to the person of that name and keeps only images", () => {
    const plan = planRefs(
      [
        { name: "Jordan Millhausen", files: ["/r/Jordan Millhausen/a.jpg", "/r/Jordan Millhausen/b.PNG", "/r/Jordan Millhausen/.DS_Store", "/r/Jordan Millhausen/notes.txt"] },
        { name: "Corey", files: ["/r/Corey/c.webp"] },
      ],
      people,
    );
    expect(plan.unknown).toEqual([]);
    expect(plan.byPerson.get("p1")).toEqual(["/r/Jordan Millhausen/a.jpg", "/r/Jordan Millhausen/b.PNG"]);
    expect(plan.byPerson.get("p2")).toEqual(["/r/Corey/c.webp"]);
  });

  it("matches the name in any case and spacing, and leaves out folders with no images", () => {
    const plan = planRefs([{ name: "jordan  millhausen", files: ["/r/j/a.jpeg"] }, { name: "Corey", files: ["/r/Corey/.DS_Store"] }], people);
    expect(plan.byPerson.get("p1")).toEqual(["/r/j/a.jpeg"]);
    expect(plan.byPerson.has("p2")).toBe(false);
  });

  it("lists folders that are not people, and the error names the brand's people", () => {
    const plan = planRefs([{ name: "Sam", files: ["/r/Sam/a.jpg"] }, { name: "Corey", files: ["/r/Corey/a.jpg"] }], people);
    expect(plan.unknown).toEqual(["Sam"]);
    expect(unknownRefsMessage(plan.unknown, people)).toBe('--refs has folders that are not people of this brand: "Sam". The brand\'s people: Jordan Millhausen, Corey.');
  });
});
