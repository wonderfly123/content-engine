/** --frames=cloud: the arguments it needs, the check before a real run, the file cap, and the report and retry lines. */
import { describe, expect, it } from "vitest";
import { parseArgs } from "../args";
import { CloudCap, cloudFramesProblem } from "../cloud-frames";
import { formatRetag, formatRun, type RetagReport, type RunReport } from "../report";
import { retryCommand } from "../summary-email";

const base = ["--dir", "/d", "--brand", "b"];

describe("--frames and --max-files", () => {
  it("local by default, no cap", () => {
    const r = parseArgs(base);
    expect(r).toMatchObject({ ok: true, args: { frames: "local", maxFiles: 0 } });
  });
  it("cloud needs an explicit --max-files: the run's ceiling there is a file count", () => {
    expect(parseArgs([...base, "--frames=cloud"])).toMatchObject({ ok: false, error: expect.stringContaining("--max-files") });
    expect(parseArgs([...base, "--frames", "cloud", "--max-files", "25"])).toMatchObject({ ok: true, args: { frames: "cloud", maxFiles: 25 } });
    expect(parseArgs(["--retag", "--brand", "b", "--frames=cloud", "--max-files=10"])).toMatchObject({ ok: true, args: { retag: true, frames: "cloud", maxFiles: 10 } });
  });
  it("refuses an unknown mode, a bad count, and a cap without cloud", () => {
    expect(parseArgs([...base, "--frames=modal"])).toMatchObject({ ok: false });
    expect(parseArgs([...base, "--frames=cloud", "--max-files", "0"])).toMatchObject({ ok: false });
    expect(parseArgs([...base, "--frames=cloud", "--max-files", "2.5"])).toMatchObject({ ok: false });
    expect(parseArgs([...base, "--max-files", "5"])).toMatchObject({ ok: false, error: expect.stringContaining("only with --frames=cloud") });
  });
});

describe("cloudFramesProblem", () => {
  const ready = { CF_FRAMES_URL: "https://nekter-frames.example.workers.dev", CF_FRAMES_SECRET: "s", APP_URL: "https://app.nekter.io" };
  it("is fine with the container set up and an https app to call back", () => {
    expect(cloudFramesProblem(ready)).toBeNull();
  });
  it("names what is missing", () => {
    expect(cloudFramesProblem({ ...ready, CF_FRAMES_SECRET: "" })).toContain("CF_FRAMES_SECRET");
    expect(cloudFramesProblem({ ...ready, APP_URL: "http://localhost:3000" })).toContain("APP_URL");
    expect(cloudFramesProblem({ ...ready, APP_URL: undefined })).toContain("APP_URL");
  });
});

describe("CloudCap", () => {
  it("lets through at most the cap, counts the rest, and takes back an unused slot", () => {
    const cap = new CloudCap(2);
    expect([cap.take(), cap.take(), cap.take()]).toEqual([true, true, false]);
    expect([cap.queued, cap.capped]).toEqual([2, 1]);
    cap.giveBack();
    expect(cap.take()).toBe(true);
    expect([cap.queued, cap.capped]).toEqual([2, 1]);
  });
});

describe("report and retry lines", () => {
  const run: RunReport = { attempted: 3, imported: 3, tagged: 1, tagFailed: 0, uploadedBytes: 0, skippedExisting: 0, failed: [], stoppedByCost: false, notReached: 0, eventsCreated: 0, eventFactsFilled: 0, duplicatesSkipped: 0, deletedSkipped: 0, inLibrarySkipped: 0, spentUsd: 0.01, seconds: 3 };
  it("says how many videos went to the container and how many wait for the next run", () => {
    expect(formatRun(run)).not.toContain("sent for frames");
    const text = formatRun({ ...run, framesQueued: 2, framesCapped: 4 });
    expect(text).toContain("sent for frames: 2 videos");
    expect(text).toContain("4 videos left for the next run");
    const retag: RetagReport = { selected: 2, retagged: 0, failed: 0, skippedCurrent: 0, skippedOther: 0, stoppedByCost: false, notReached: 0, spentUsd: 0, estimatedUsd: 0, seconds: 1, framesQueued: 2, framesCapped: 0 };
    expect(formatRetag(retag, true)).toContain("sent for frames: 2 videos");
  });
  it("the retry command keeps cloud mode and its cap", () => {
    const parsed = parseArgs([...base, "--frames=cloud", "--max-files", "30", "--execute"]);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(retryCommand(parsed.args)).toContain("--frames cloud --max-files 30");
  });
});
