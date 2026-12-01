import { describe, expect, it } from "vitest";
import { parseArgs } from "../args";

const ok = (argv: string[]) => {
  const r = parseArgs(argv);
  if (!r.ok) throw new Error(r.error);
  return r.args;
};

describe("parseArgs", () => {
  it("is a dry run unless --execute is given", () => {
    const a = ok(["--dir", "/data", "--brand", "windansea-coconuts", "--only-prefix", "2026-"]);
    expect(a).toMatchObject({ dir: "/data", brand: "windansea-coconuts", onlyPrefix: "2026-", execute: false, limit: 0, maxCostUsd: 15, concurrency: 3, retagFailed: false });
    expect(ok(["--dir", "/d", "--brand", "b", "--execute", "--limit=5", "--max-cost", "2.5", "--concurrency", "6"])).toMatchObject({ execute: true, limit: 5, maxCostUsd: 2.5, concurrency: 6 });
  });

  it("requires a folder and a brand", () => {
    expect(parseArgs(["--brand", "b"])).toMatchObject({ ok: false });
    expect(parseArgs(["--dir", "/d"])).toMatchObject({ ok: false });
  });

  it("refuses unknown options, missing values and bad numbers", () => {
    expect(parseArgs(["--dir", "/d", "--brand", "b", "--force"])).toMatchObject({ ok: false });
    expect(parseArgs(["--dir", "--brand", "b"])).toMatchObject({ ok: false });
    expect(parseArgs(["--dir", "/d", "--brand", "b", "--concurrency", "50"])).toMatchObject({ ok: false });
    expect(parseArgs(["--dir", "/d", "--brand", "b", "--max-cost", "-1"])).toMatchObject({ ok: false });
    expect(parseArgs(["--dir", "/d", "--brand", "b", "--limit", "2.5"])).toMatchObject({ ok: false });
  });

  it("takes --include-deleted, and --list-deleted with only a brand", () => {
    expect(ok(["--dir", "/d", "--brand", "b"])).toMatchObject({ includeDeleted: false, listDeleted: false });
    expect(ok(["--dir", "/d", "--brand", "b", "--include-deleted"])).toMatchObject({ includeDeleted: true });
    expect(ok(["--brand", "b", "--list-deleted"])).toMatchObject({ listDeleted: true, dir: "" });
    expect(parseArgs(["--list-deleted"])).toMatchObject({ ok: false });
  });
});
