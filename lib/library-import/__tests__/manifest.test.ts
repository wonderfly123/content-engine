import { describe, expect, it } from "vitest";
import { deriveEventDates, parseCaptured } from "../dates";
import { manifestPath, parseCsv, parseManifest } from "../manifest";

describe("parseCsv", () => {
  it("reads quoted fields with commas, doubled quotes, CRLF and a BOM", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\nlast,')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["last", ""]]);
  });
});

describe("parseManifest", () => {
  it("reads file and captured, the zip column being free text", () => {
    const text = 'file,original_in_zip,captured\nphotos/2025-02-04_iphone_001.jpg,"runpod ai (aionthelot)/event photos/LOT_000_40.jpg",2025-02-04 14:48:55\nvideos/a.mov,"UTC Tarte Event/Photo Feb 28 2026, 9 52 01 AM.mov",\n,,2025-01-01 00:00:00\nphotos/bad.jpg,x,not a date\n';
    expect(parseManifest(text)).toEqual([
      { file: "photos/2025-02-04_iphone_001.jpg", capturedAt: "2025-02-04T14:48:55.000Z" },
      { file: "videos/a.mov", capturedAt: null },
      { file: "photos/bad.jpg", capturedAt: null },
    ]);
  });

  it("is empty without a file column", () => {
    expect(parseManifest("name,captured\na,2025-01-01 00:00:00")).toEqual([]);
    expect(parseManifest("")).toEqual([]);
  });

  it("joins the manifest's folder and refuses to climb out of it", () => {
    expect(manifestPath("2026-02 iPhone Camera Roll/2026-02 Walkabout", "photos/a.jpg")).toBe("2026-02 iPhone Camera Roll/2026-02 Walkabout/photos/a.jpg");
    expect(manifestPath("", "photos/a.jpg")).toBe("photos/a.jpg");
    expect(manifestPath("x", "../y/a.jpg")).toBeNull();
    expect(manifestPath("x", "")).toBeNull();
  });
});

describe("parseCaptured keeps the digits as given (no zone shift)", () => {
  it("handles the manifest and EXIF layouts", () => {
    expect(parseCaptured("2025-02-04 14:48:55")).toBe("2025-02-04T14:48:55.000Z");
    expect(parseCaptured("2025:02:04 14:48:55")).toBe("2025-02-04T14:48:55.000Z");
    expect(parseCaptured("2026-05-31T07:52:13.000Z")).toBe("2026-05-31T07:52:13.000Z");
  });
  it("refuses nonsense and impossible dates", () => {
    for (const bad of ["", "yesterday", "2025-02-31 10:00:00", "2025-13-01 10:00:00", "0000:00:00 00:00:00", null, 5]) expect(parseCaptured(bad)).toBeNull();
  });
});

describe("deriveEventDates", () => {
  it("takes the most common month and the earliest day when all is within a few days", () => {
    const d = deriveEventDates(["2026-02-28T09:52:01.000Z", "2026-02-28T10:00:00.000Z", "2026-03-01T01:00:00.000Z"], "2026-05");
    expect(d).toEqual({ month: "2026-02", eventDate: "2026-02-28", from: "captured" });
  });
  it("has no single date when the footage spans many days", () => {
    expect(deriveEventDates(["2026-02-01T10:00:00.000Z", "2026-02-20T10:00:00.000Z"], "2026-02")).toMatchObject({ month: "2026-02", eventDate: null });
  });
  it("ignores a sub-folder's wrong month prefix: capture dates win", () => {
    expect(deriveEventDates(["2025-02-04T14:48:55.000Z", "2025-02-04T14:49:04.000Z"], "2026-05")).toEqual({ month: "2025-02", eventDate: "2025-02-04", from: "captured" });
  });
  it("breaks a month tie toward the earlier one, and falls back to the folder without times", () => {
    expect(deriveEventDates(["2026-03-01T00:00:00.000Z", "2026-02-27T00:00:00.000Z"], "2026-09").month).toBe("2026-02");
    expect(deriveEventDates([], "2026-09")).toEqual({ month: "2026-09", eventDate: null, from: "folder" });
    expect(deriveEventDates(["junk"], "2026-09").from).toBe("folder");
  });
});
