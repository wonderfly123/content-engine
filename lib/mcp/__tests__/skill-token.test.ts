import { vi } from "vitest";

// The tool files import the app's access code, which needs a session and a database; neither is used here.
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", () => ({ db: {}, schema: {} }));
import { describe, expect, it } from "vitest";
import { createUploadToken, verifyUploadToken } from "@/lib/conversations/upload-link";
import { createSkillToken, SKILL_LINK_TTL_MS, SKILL_PAGE_LINK_TTL_MS, verifySkillToken, withSkillToken } from "../skill-token";

const env = { TOKEN_ENCRYPTION_KEY: "k".repeat(64) };
const user = "11111111-2222-4333-8444-555555555555";
const now = 1_800_000_000_000;

describe("skill download token", () => {
  it("verifies for 15 minutes and names the user", () => {
    const { token, expiresAt } = createSkillToken(user, now, env);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime()).toBe(Math.floor((now + SKILL_LINK_TTL_MS) / 1000) * 1000);
    expect(SKILL_LINK_TTL_MS).toBe(15 * 60 * 1000);
    expect(verifySkillToken(token, now + 60_000, env)).toEqual({ ok: true, userId: user, expiresAt });
  });
  it("a page-TTL token verifies at 23 hours and is expired after 24", () => {
    const { token, expiresAt } = createSkillToken(user, now, env, SKILL_PAGE_LINK_TTL_MS);
    expect(SKILL_PAGE_LINK_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(expiresAt.getTime()).toBe(Math.floor((now + SKILL_PAGE_LINK_TTL_MS) / 1000) * 1000);
    expect(verifySkillToken(token, now + 23 * 3600_000, env)).toEqual({ ok: true, userId: user, expiresAt });
    expect(verifySkillToken(token, now + 24 * 3600_000 + 1000, env)).toEqual({ ok: false, reason: "expired" });
  });
  it("the default stays 15 minutes", () => {
    const { token } = createSkillToken(user, now, env);
    expect(verifySkillToken(token, now + 14 * 60_000, env).ok).toBe(true);
    expect(verifySkillToken(token, now + 16 * 60_000, env)).toEqual({ ok: false, reason: "expired" });
  });
  it("expires", () => {
    const { token } = createSkillToken(user, now, env);
    expect(verifySkillToken(token, now + SKILL_LINK_TTL_MS + 1000, env)).toEqual({ ok: false, reason: "expired" });
  });
  it("refuses a tampered token, another key and other shapes", () => {
    const { token } = createSkillToken(user, now, env);
    const raw = Buffer.from(token, "base64url");
    raw[3] ^= 1; // a different user id, same signature
    expect(verifySkillToken(raw.toString("base64url"), now, env)).toEqual({ ok: false, reason: "invalid" });
    const late = Buffer.from(token, "base64url");
    late[19] ^= 0xff; // a later expiry
    expect(verifySkillToken(late.toString("base64url"), now, env)).toEqual({ ok: false, reason: "invalid" });
    expect(verifySkillToken(token, now, { TOKEN_ENCRYPTION_KEY: "z".repeat(64) })).toEqual({ ok: false, reason: "invalid" });
    expect(verifySkillToken(token, now, {})).toEqual({ ok: false, reason: "invalid" });
    for (const bad of [undefined, null, 5, "", "abc", token + "A", token.slice(1), `${token.slice(0, 42)}!`, "a".repeat(43)]) {
      expect(verifySkillToken(bad, now, env).ok, String(bad)).toBe(false);
    }
  });
  it("is not interchangeable with upload or watch links", () => {
    const upload = createUploadToken(user, now, env);
    expect(verifySkillToken(upload, now, env).ok).toBe(false);
    const { token } = createSkillToken(user, now, env);
    expect(verifyUploadToken(token, now, env).ok).toBe(false);
    expect(verifyUploadToken(token, now, env, "watch").ok).toBe(false);
  });
  it("refuses to make a token for something that is not a user id", () => {
    expect(() => createSkillToken("not-a-uuid", now, env)).toThrow();
  });
  it("the route gate answers 403 without a valid token and never runs the handler", async () => {
    let ran = false;
    const gate = withSkillToken(async () => {
      ran = true;
      return new Response("ok");
    });
    for (const url of ["https://x.test/api/mcp/skill", "https://x.test/api/mcp/skill?token=nope"]) {
      expect((await gate(new Request(url))).status).toBe(403);
    }
    expect(ran).toBe(false);
  });
});
