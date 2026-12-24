import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UploadOptions } from "@/lib/media/upload-client";

const uploadClip = vi.fn<(o: UploadOptions) => Promise<string>>();
const abortClip = vi.fn(async (..._args: unknown[]) => undefined);
const readPhoto = vi.fn();
const putPicture = vi.fn(async (..._args: unknown[]) => true);

vi.mock("@/lib/media/upload-client", () => ({ uploadClip: (o: UploadOptions) => uploadClip(o), abortClip: (...a: unknown[]) => abortClip(...a) }));
vi.mock("../browser-media", () => ({ readPhoto: (...a: unknown[]) => readPhoto(...a), putPicture: (...a: unknown[]) => putPicture(...a) }));

import { uploadLibraryImage } from "../upload-image";

const file = new File(["picture"], "cover.jpg", { type: "image/jpeg" });
let completeBody: Record<string, unknown> | undefined;

/** Plays uploadClip's steps: start, side uploads, complete. */
async function happy(o: UploadOptions): Promise<string> {
  o.onStarted?.("media-1");
  o.onStartResponse?.({ pictures: { thumbUrl: "https://t", sheetUrl: "https://s" } });
  await o.beforeComplete?.();
  completeBody = o.completeBody?.();
  o.onComplete?.({ asset: { id: "asset-1" } });
  return "media-1";
}

beforeEach(() => {
  vi.clearAllMocks();
  completeBody = undefined;
});

describe("uploadLibraryImage", () => {
  it("files the picture in the brand's library with its pictures and resolves to the asset id", async () => {
    uploadClip.mockImplementation(happy);
    readPhoto.mockResolvedValue({ width: 1080, height: 1920, thumb: new Blob(), view: new Blob() });
    await expect(uploadLibraryImage("brand-1", file)).resolves.toBe("asset-1");
    expect(uploadClip.mock.calls[0][0]).toMatchObject({ base: "/api/assets/uploads", startBody: { brandId: "brand-1" }, resume: null });
    expect(putPicture.mock.calls.map((c) => c[0])).toEqual(["https://t", "https://s"]);
    expect(completeBody).toMatchObject({ width: 1080, height: 1920, md5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(abortClip).not.toHaveBeenCalled();
  });

  it("leaves the pictures to the server when the browser cannot read the file", async () => {
    uploadClip.mockImplementation(happy);
    readPhoto.mockResolvedValue(null);
    await expect(uploadLibraryImage("brand-1", file)).resolves.toBe("asset-1");
    expect(putPicture).not.toHaveBeenCalled();
    expect(completeBody?.width).toBeUndefined();
  });

  it("cancels the upload and passes the server's sentence on when it fails", async () => {
    readPhoto.mockResolvedValue(null);
    uploadClip.mockImplementation(async (o) => {
      o.onStarted?.("media-1");
      throw new Error("That file did not arrive complete.");
    });
    await expect(uploadLibraryImage("brand-1", file)).rejects.toThrow("That file did not arrive complete.");
    expect(abortClip).toHaveBeenCalledWith("library-brand-1", "media-1", "/api/assets/uploads");
  });
});
