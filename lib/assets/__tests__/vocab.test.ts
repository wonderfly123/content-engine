import { describe, expect, it } from "vitest";
import { assetKindValues } from "@/lib/db/enums";
import { validateAsset } from "../validate";
import { orientationOf } from "../vocab";

describe("orientationOf", () => {
  it("is vertical, horizontal or square from the displayed size", () => {
    expect(orientationOf(1080, 1920)).toBe("vertical");
    expect(orientationOf(3840, 2160)).toBe("horizontal");
    expect(orientationOf(1000, 1000)).toBe("square");
    expect(orientationOf(1000, 1025)).toBe("square"); // within 3%
    expect(orientationOf(1000, 1100)).toBe("vertical");
  });
  it("is null when the size is unknown", () => {
    for (const [w, h] of [[null, 100], [100, undefined], [0, 100], [100, 0]] as const) expect(orientationOf(w, h)).toBeNull();
  });
});

describe("the logo kind", () => {
  it("is an asset kind next to the others", () => {
    expect(assetKindValues).toEqual(["video", "image", "audio", "graphic", "logo"]);
  });
  it("is validated loosely, like a graphic", () => {
    const probed = { sizeBytes: 1000, hasAudio: false };
    expect(validateAsset({ kind: "logo", mimeType: "image/svg+xml", probed })).toMatchObject({ ok: true });
    expect(validateAsset({ kind: "logo", mimeType: "image/png", probed: { sizeBytes: 60 * 1024 * 1024, hasAudio: false } })).toMatchObject({ ok: false, error: { code: "size_exceeded" } });
  });
});
