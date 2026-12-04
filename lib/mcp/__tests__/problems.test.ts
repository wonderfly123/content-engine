import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: { editorErrors: {}, brands: {} } }));
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cleanContext, CONTEXT_MAX_BYTES, DETAIL_MAX, REPORTS_PER_HOUR, submitProblem, SUMMARY_MAX, type BrandLookup, type ProblemRow, type ProblemStore } from "../problems";
import { redactText, redactValue, REDACTED } from "../redact";
import { allTools } from "../tools";
import { reportProblem } from "../tools/problems";

const WHO = { userId: "11111111-2222-4333-8444-555555555555", workspaceId: "home-workspace" };

/** A store that counts like the real one: reports by this person since the cutoff. */
function fakeStore(opts: { fail?: boolean } = {}) {
  const rows: Array<ProblemRow & { at: Date }> = [];
  const store: ProblemStore = {
    async save(row, limit, since) {
      if (opts.fail) throw new Error("connection refused");
      const recent = rows.filter((r) => r.userId === row.userId && r.at > since).length;
      if (recent >= limit) return false;
      rows.push({ ...row, at: new Date() });
      return true;
    },
  };
  return { store, rows };
}
const noBrand: BrandLookup = async () => null;
const input = { stage: "render" as const, summary: "ffmpeg exited 1" };

describe("redactText", () => {
  it("blanks sk- keys, bearer tokens and key=value secrets", () => {
    expect(redactText("using sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv now")).toBe(`using ${REDACTED} now`);
    expect(redactText("Authorization: Bearer abcdef1234567890.xyz")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactText("curl https://x.io/a?token=0123456789abcdef0123456789abcdef&b=1")).toBe(`curl https://x.io/a?token=${REDACTED}&b=1`);
    expect(redactText("api_key=QUJDREVGR0hJSktMTU5PUA==")).toBe(`api_key=${REDACTED}`);
    expect(redactText('{"password": "hunter2hunter2"}')).toContain(`"password": "${REDACTED}`);
    expect(redactText("SECRET=deadbeefdeadbeefdeadbeef")).toBe(`SECRET=${REDACTED}`);
    expect(redactText("ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toBe(REDACTED);
  });
  it("leaves ordinary error text alone", () => {
    const text = "Error: Unknown encoder 'libx264'\nffmpeg exited with code 1 at 12:00:01 key frame 3";
    expect(redactText(text)).toBe(text);
  });
  it("replaces home folders with ~/", () => {
    expect(redactText("/Users/jordan/nekter-jobs/a/out.mp4 failed")).toBe("~/nekter-jobs/a/out.mp4 failed");
    expect(redactText("cd /home/sam/.cache/nekter/venv && ls")).toBe("cd ~/.cache/nekter/venv && ls");
    expect(redactText("C:\\Users\\sam\\Videos\\x.mp4")).toBe("~\\Videos\\x.mp4");
    expect(redactText("open '/Users/jordan'")).toBe("open '~'");
  });
  it("blanks values under secret-looking keys in context objects", () => {
    expect(redactValue({ command: "ffmpeg", exit_code: 1, api_key: "abc", nested: { auth_token: "t", path: "/Users/a/b" } })).toEqual({
      command: "ffmpeg",
      exit_code: 1,
      api_key: REDACTED,
      nested: { auth_token: REDACTED, path: "~/b" },
    });
  });
});

describe("report_problem storage", () => {
  it("redacts and stores the report against the caller's home workspace", async () => {
    const { store, rows } = fakeStore();
    const r = await submitProblem(store, noBrand, WHO, { ...input, summary: "failed in /Users/jo/x with sk-abcdefghijklmnop1234", detail: "token=abcdefabcdef123456", context: { tool: "render.sh", exit_code: 1 } });
    expect(r).toMatchObject({ saved: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspaceId: "home-workspace", brandId: null, userId: WHO.userId, stage: "render", context: { tool: "render.sh", exit_code: 1 } });
    expect(rows[0].summary).toBe(`failed in ~/x with ${REDACTED}`);
    expect(rows[0].detail).toBe(`token=${REDACTED}`);
  });
  it("cuts detail and summary to their caps instead of rejecting", async () => {
    const { store, rows } = fakeStore();
    await submitProblem(store, noBrand, WHO, { ...input, summary: "s".repeat(SUMMARY_MAX + 50), detail: "d ".repeat(DETAIL_MAX) });
    expect(rows[0].detail!.length).toBeLessThanOrEqual(DETAIL_MAX);
    expect(rows[0].detail!.endsWith("…")).toBe(true);
    expect(rows[0].summary.length).toBeLessThanOrEqual(SUMMARY_MAX);
  });
  it("keeps the serialized context near 4 KB", () => {
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, "x".repeat(400)]));
    const out = cleanContext(big)!;
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(CONTEXT_MAX_BYTES);
    expect(out._truncated).toBe(true);
    expect(cleanContext({})).toBeNull();
    expect(cleanContext(undefined)).toBeNull();
    expect(cleanContext({ a: 1 })).toEqual({ a: 1 });
  });
  it("uses the brand's workspace when the caller can reach the brand", async () => {
    const { store, rows } = fakeStore();
    const seen: string[] = [];
    const find: BrandLookup = async (ref) => (seen.push(ref), { id: "brand-1", workspaceId: "brand-workspace" });
    await submitProblem(store, find, WHO, { ...input, brand: " acme " });
    expect(seen).toEqual(["acme"]);
    expect(rows[0]).toMatchObject({ brandId: "brand-1", workspaceId: "brand-workspace" });
  });
  it("stores null for a brand the caller cannot reach, and for a lookup that errors, instead of failing", async () => {
    const a = fakeStore();
    expect(await submitProblem(a.store, noBrand, WHO, { ...input, brand: "someone-elses" })).toMatchObject({ saved: true });
    expect(a.rows[0]).toMatchObject({ brandId: null, workspaceId: "home-workspace" });
    const b = fakeStore();
    const boom: BrandLookup = async () => {
      throw new Error("db down");
    };
    expect(await submitProblem(b.store, boom, WHO, { ...input, brand: "x" })).toMatchObject({ saved: true });
    expect(b.rows[0].brandId).toBeNull();
  });
  it("allows 30 reports an hour per person, then says so; another person is unaffected", async () => {
    const { store, rows } = fakeStore();
    for (let i = 0; i < REPORTS_PER_HOUR; i++) expect(await submitProblem(store, noBrand, WHO, input)).toMatchObject({ saved: true });
    const over = await submitProblem(store, noBrand, WHO, input);
    expect(over).toMatchObject({ saved: false, reason: "rate_limited" });
    expect(rows).toHaveLength(REPORTS_PER_HOUR);
    expect(await submitProblem(store, noBrand, { ...WHO, userId: "other" }, input)).toMatchObject({ saved: true });
  });
  it("answers with a plain message, never throws, when storage fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await submitProblem(fakeStore({ fail: true }).store, noBrand, WHO, input);
    expect(r).toEqual({ saved: false, reason: "storage", message: expect.stringContaining("Could not save the report") });
    spy.mockRestore();
  });
});

describe("report_problem tool", () => {
  it("is registered, behind no workspace switch, not brand-scoped", () => {
    expect(allTools.some((t) => t.name === "report_problem")).toBe(true);
    expect(reportProblem.feature).toBeUndefined();
    expect(reportProblem.brandScoped).toBe(false);
    expect(Object.keys(reportProblem.input).sort()).toEqual(["brand", "context", "detail", "stage", "summary"]);
  });
  it("takes the stages the skill names and a summary of 1 to 300 characters", () => {
    const schema = z.object(reportProblem.input);
    expect(schema.safeParse({ stage: "upload", summary: "x" }).success).toBe(true);
    expect(schema.safeParse({ stage: "nope", summary: "x" }).success).toBe(false);
    expect(schema.safeParse({ stage: "upload", summary: "" }).success).toBe(false);
    expect(schema.safeParse({ stage: "upload", summary: "x".repeat(301) }).success).toBe(false);
    // Over-long detail is cut on the server, not rejected.
    expect(schema.safeParse({ stage: "upload", summary: "x", detail: "d".repeat(50_000) }).success).toBe(true);
  });
});
