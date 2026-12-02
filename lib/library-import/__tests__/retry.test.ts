import { describe, expect, it, vi } from "vitest";
import { StepError, isTransient, withRetry } from "../retry";

const noSleep = async () => undefined;

describe("withRetry", () => {
  it("retries a transient failure and then succeeds", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new StepError("upload", 503)).mockRejectedValueOnce(new StepError("upload", null)).mockResolvedValueOnce("ok");
    expect(await withRetry(fn, { sleep: noSleep })).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("gives up after three attempts", async () => {
    const fn = vi.fn().mockRejectedValue(new StepError("upload", 500));
    await expect(withRetry(fn, { sleep: noSleep })).rejects.toThrow("HTTP 500");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry an answer that will not change (403, 404)", async () => {
    const fn = vi.fn().mockRejectedValue(new StepError("upload", 403));
    await expect(withRetry(fn, { sleep: noSleep })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("knows which failures are transient", () => {
    expect(isTransient(new StepError("x", 429))).toBe(true);
    expect(isTransient(new StepError("x", 408))).toBe(true);
    expect(isTransient(new StepError("x", 400))).toBe(false);
    expect(isTransient(Object.assign(new Error("Storage head failed (502)"), { status: 502 }))).toBe(true);
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    expect(isTransient(new Error("disk full"))).toBe(false);
  });

  it("never puts a URL in its message", () => {
    expect(new StepError("upload", 500).message).not.toMatch(/https?:/);
  });
});
