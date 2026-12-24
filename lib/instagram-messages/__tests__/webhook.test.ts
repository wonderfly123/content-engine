import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isValidMetaSignature, META_SIGNATURE_HEADER, signMetaBody, withMetaSignature } from "../webhook";

const URL_BASE = "http://localhost/api/webhooks/instagram";
const body = JSON.stringify({ object: "instagram", entry: [] });
afterEach(() => vi.unstubAllEnvs());

describe("Meta signature", () => {
  it("accepts only the raw body signed with our secret", () => {
    const signed = signMetaBody("secret", body);
    expect(isValidMetaSignature("secret", body, signed)).toBe(true);
    expect(isValidMetaSignature("secret", body, signMetaBody("other", body))).toBe(false);
    expect(isValidMetaSignature("secret", body, null)).toBe(false);
    expect(isValidMetaSignature("secret", body, "sha256=abc")).toBe(false);
    expect(isValidMetaSignature("secret", `${body} `, signed)).toBe(false);
    expect(isValidMetaSignature("", body, signMetaBody("", body))).toBe(false);
  });

  it("runs the handler for a signed delivery only", async () => {
    vi.stubEnv("META_APP_SECRET", "secret");
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const post = (signature?: string) =>
      withMetaSignature(handler)(new NextRequest(URL_BASE, { method: "POST", body, headers: signature ? { [META_SIGNATURE_HEADER]: signature } : {} }));
    expect((await post()).status).toBe(403);
    expect((await post(signMetaBody("other", body))).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect((await post(signMetaBody("secret", body))).status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("Meta handshake", () => {
  const get = (token: string) => withMetaSignature()(new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=4217`));

  it("echoes the challenge for the right token", async () => {
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "verify-me");
    const res = await get("verify-me");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("4217");
  });
  it("refuses a wrong token, and everything while ours is not set", async () => {
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "verify-me");
    expect((await get("nope")).status).toBe(403);
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "");
    expect((await get("")).status).toBe(403);
  });
});
