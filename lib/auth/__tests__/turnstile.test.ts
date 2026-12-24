import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyTurnstile } from "../turnstile";

vi.mock("server-only", () => ({}));

const siteverify = vi.fn<typeof fetch>();
const good = { success: true, action: "request_access", hostname: "app.example.test" };
const reply = (body: unknown, status = 200) => siteverify.mockResolvedValue(Response.json(body, { status }));
const check = (token: string | undefined = "token") => verifyTurnstile({ token, ip: "203.0.113.7", action: "request_access" });

beforeEach(() => {
  vi.stubEnv("TURNSTILE_SECRET", "test-secret");
  vi.stubEnv("TURNSTILE_HOSTNAMES", "other.example.test, app.example.test");
  vi.stubGlobal("fetch", siteverify);
  siteverify.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("verifyTurnstile", () => {
  it("passes when Turnstile is not configured", async () => {
    vi.stubEnv("TURNSTILE_SECRET", "");
    expect(await check("")).toBe(true);
    expect(siteverify).not.toHaveBeenCalled();
  });
  it("passes a good token and sends the secret, token and address", async () => {
    reply(good);
    expect(await check()).toBe(true);
    const [url, init] = siteverify.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init?.method).toBe("POST");
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({ secret: "test-secret", response: "token", remoteip: "203.0.113.7" });
  });
  it("refuses a missing or over-long token without asking", async () => {
    reply(good);
    expect(await verifyTurnstile({ token: undefined, ip: undefined, action: "request_access" })).toBe(false);
    expect(await check("")).toBe(false);
    expect(await check("x".repeat(2049))).toBe(false);
    expect(siteverify).not.toHaveBeenCalled();
  });
  it("refuses when no hostname is listed", async () => {
    reply(good);
    vi.stubEnv("TURNSTILE_HOSTNAMES", " , ");
    expect(await check()).toBe(false);
    expect(siteverify).not.toHaveBeenCalled();
  });
  it("refuses on a network error or a reply that is not JSON", async () => {
    siteverify.mockRejectedValueOnce(new Error("down"));
    expect(await check()).toBe(false);
    siteverify.mockResolvedValueOnce(new Response("<html>"));
    expect(await check()).toBe(false);
  });
  it.each([
    ["a non-2xx reply", good, 500],
    ["success false", { ...good, success: false }, 200],
    ["another action", { ...good, action: "signup" }, 200],
    ["another hostname", { ...good, hostname: "evil.example.test" }, 200],
  ])("refuses %s", async (_name, body, status) => {
    reply(body, status);
    expect(await check()).toBe(false);
  });
});
