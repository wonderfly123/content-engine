import { describe, expect, it } from "vitest";
import { buildMediaKey, buildOptimizedKey, buildReelSlideKey, buildReelVoiceKey, buildWebCopyKey, InvalidMediaKeyError, isIncomingKey, isWebCopyKey, isWorkspaceKey, sanitiseFilename } from "../keys";

const WS = "00000000-0000-4000-8000-0000000000aa";
const OTHER_WS = "00000000-0000-4000-8000-0000000000bb";
const CONV = "00000000-0000-4000-8000-0000000000cc";
const ID = "00000000-0000-4000-8000-0000000000dd";

describe("media keys", () => {
  it("always start with the workspace", () => {
    const key = buildMediaKey({ workspaceId: WS, conversationId: CONV, filename: "IMG_0001.MOV", id: ID });
    expect(key).toBe(`ws/${WS}/conv/${CONV}/raw/${ID}-IMG_0001.MOV`);
    expect(isWorkspaceKey(key, WS)).toBe(true);
    expect(isWorkspaceKey(key, OTHER_WS)).toBe(false);
  });

  it("use a fresh id when none is given, and other kinds when asked", () => {
    const a = buildMediaKey({ workspaceId: WS, conversationId: CONV, filename: "a.mp4" });
    const b = buildMediaKey({ workspaceId: WS, conversationId: CONV, filename: "a.mp4", kind: "preview" });
    expect(a).not.toBe(b.replace("/preview/", "/raw/"));
    expect(b).toMatch(new RegExp(`^ws/${WS}/conv/${CONV}/preview/`));
  });

  it("refuse bad ids", () => {
    expect(() => buildMediaKey({ workspaceId: "../x", conversationId: CONV, filename: "a.mp4" })).toThrow(InvalidMediaKeyError);
    expect(() => buildMediaKey({ workspaceId: WS, conversationId: "nope", filename: "a.mp4" })).toThrow(InvalidMediaKeyError);
    expect(() => buildMediaKey({ workspaceId: WS, conversationId: CONV, filename: "a.mp4", id: "x/y" })).toThrow(InvalidMediaKeyError);
  });

  it("only accept well-formed keys of the workspace", () => {
    expect(isWorkspaceKey(`ws/${WS}/conv/${CONV}/raw/${ID}-a.mp4`, WS)).toBe(true);
    expect(isWorkspaceKey(`ws/${WS}/conv/${CONV}/raw/${ID}-../../ws/${OTHER_WS}/a.mp4`, WS)).toBe(false);
    expect(isWorkspaceKey(`ws/${WS}/../${OTHER_WS}/conv/${CONV}/raw/${ID}-a.mp4`, WS)).toBe(false);
    expect(isWorkspaceKey(`x/ws/${WS}/conv/${CONV}/raw/${ID}-a.mp4`, WS)).toBe(false);
    expect(isWorkspaceKey(null, WS)).toBe(false);
  });
});

describe("filename sanitising", () => {
  it("keeps ordinary names readable", () => {
    expect(sanitiseFilename("IMG_0001.MOV")).toBe("IMG_0001.MOV");
    expect(sanitiseFilename("Beach day (1).mp4")).toBe("Beach-day-1.mp4");
    expect(sanitiseFilename("café ☕ clip.m4v")).toBe("caf-clip.m4v");
    expect(sanitiseFilename(".hidden.mov")).toBe("hidden.mov");
    expect(sanitiseFilename("☕.mov")).toBe("clip.mov");
    expect(sanitiseFilename(`${"a".repeat(200)}.mp4`)).toBe(`${"a".repeat(100)}.mp4`);
  });

  it("rejects path tricks", () => {
    for (const bad of ["../secret.mp4", "..\\secret.mp4", "a/b.mp4", "/etc/passwd", "..", ".", "clip\u0000.mp4", "clip\n.mp4", "", "   "]) {
      expect(() => sanitiseFilename(bad), bad).toThrow(InvalidMediaKeyError);
    }
    expect(() => sanitiseFilename(42)).toThrow(InvalidMediaKeyError);
  });

  it("never lets dots through as a path segment", () => {
    expect(sanitiseFilename("....mp4")).toBe("clip.mp4");
    expect(sanitiseFilename("a..b.mp4")).toBe("a.b.mp4");
  });

  it("has a holding area for uploads and a fixed name for the optimizer's output", () => {
    const incoming = buildMediaKey({ workspaceId: WS, conversationId: CONV, filename: "IMG_0001.MOV", id: ID, kind: "incoming" });
    expect(incoming).toBe(`ws/${WS}/conv/${CONV}/incoming/${ID}-IMG_0001.MOV`);
    expect(isWorkspaceKey(incoming, WS) && isIncomingKey(incoming)).toBe(true);
    const out = buildOptimizedKey({ workspaceId: WS, conversationId: CONV, id: ID });
    expect(out).toBe(`ws/${WS}/conv/${CONV}/raw/${ID}.mp4`);
    expect(isWorkspaceKey(out, WS)).toBe(true);
    expect(isWorkspaceKey(out, OTHER_WS) || isIncomingKey(out)).toBe(false);
    expect(isWorkspaceKey(`ws/${WS}/conv/${CONV}/raw/${ID}.mov`, WS)).toBe(false);
    expect(() => buildOptimizedKey({ workspaceId: WS, conversationId: "../x", id: ID })).toThrow(InvalidMediaKeyError);
  });
});

describe("picture piece keys", () => {
  const base = { workspaceId: WS, rowId: CONV, version: 2, uploadId: ID };

  it("sit under the row's folder with the upload id in the version folder", () => {
    expect(buildReelSlideKey({ ...base, file: "slide-01.jpg" })).toBe(`ws/${WS}/reels/${CONV}/v2-${ID}/slide-01.jpg`);
    expect(buildReelSlideKey({ ...base, file: "slide-10.jpg" })).toBe(`ws/${WS}/reels/${CONV}/v2-${ID}/slide-10.jpg`);
    expect(buildReelSlideKey({ ...base, file: "thumb.jpg" })).toBe(`ws/${WS}/reels/${CONV}/v2-${ID}/thumb.jpg`);
  });

  it("refuse bad ids, versions and file names", () => {
    expect(() => buildReelSlideKey({ ...base, workspaceId: "../x", file: "thumb.jpg" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelSlideKey({ ...base, rowId: "nope", file: "thumb.jpg" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelSlideKey({ ...base, uploadId: "x/y", file: "thumb.jpg" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelSlideKey({ ...base, version: 0, file: "thumb.jpg" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelSlideKey({ ...base, version: 1.5, file: "thumb.jpg" })).toThrow(InvalidMediaKeyError);
    for (const file of ["slide-00.jpg", "slide-11.jpg", "../thumb.jpg", "slide-01.png", "thumb.jpg/x", "evil.jpg", ""]) {
      expect(() => buildReelSlideKey({ ...base, file })).toThrow(InvalidMediaKeyError);
    }
  });
});

describe("buildWebCopyKey", () => {
  const ws = "00000000-0000-4000-8000-00000000000a";
  const asset = "11111111-1111-4111-8111-111111111111";
  it("derives one key per asset under the workspace, and refuses anything that is not an id", () => {
    expect(buildWebCopyKey({ workspaceId: ws.toUpperCase(), assetId: asset })).toBe(`ws/${ws}/webcopy/${asset}.mp4`);
    expect(() => buildWebCopyKey({ workspaceId: ws, assetId: "../x" })).toThrow(InvalidMediaKeyError);
    expect(isWebCopyKey(`ws/${ws}/webcopy/${asset}.mp4`, { workspaceId: ws, assetId: asset })).toBe(true);
    expect(isWebCopyKey(`ws/${ws}/webcopy/${asset}.mp4`, { workspaceId: "00000000-0000-4000-8000-00000000000b", assetId: asset })).toBe(false);
    expect(isWebCopyKey(`ws/${ws}/library/${asset}-a.mov`, { workspaceId: ws, assetId: asset })).toBe(false);
  });
});

describe("buildReelVoiceKey", () => {
  const ws = "00000000-0000-4000-8000-00000000000a";
  const row = "22222222-2222-4222-8222-222222222222";
  it("puts a voice-over next to the cut's videos, with the extension of its type", () => {
    const key = buildReelVoiceKey({ workspaceId: ws.toUpperCase(), rowId: row, version: 3, contentType: "audio/webm" });
    expect(key).toMatch(new RegExp(`^ws/${ws}/reels/${row}/v3-voice-[0-9a-f-]{36}\\.webm$`));
    expect(buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 1, contentType: "audio/mp4" })).toMatch(/\.m4a$/);
    expect(buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 1, contentType: "audio/ogg" })).toMatch(/\.ogg$/);
    expect(buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 1, contentType: "audio/wav" })).toMatch(/\.wav$/);
  });

  it("refuses anything that is not an id, a version or one of the four types", () => {
    expect(() => buildReelVoiceKey({ workspaceId: "../x", rowId: row, version: 1, contentType: "audio/webm" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelVoiceKey({ workspaceId: ws, rowId: "a/b", version: 1, contentType: "audio/webm" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 0, contentType: "audio/webm" })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 1, contentType: "text/html" as never })).toThrow(InvalidMediaKeyError);
    expect(() => buildReelVoiceKey({ workspaceId: ws, rowId: row, version: 1, contentType: "toString" as never })).toThrow(InvalidMediaKeyError);
  });
});
