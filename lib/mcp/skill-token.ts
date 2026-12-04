/**
 * The link that downloads the nekter-editor skill for a local Claude Code (GET /api/mcp/skill?token=...).
 * get_editor_setup hands it to a signed-in user; the download itself has no session, so the token is
 * the key: it names one user, works for SKILL_LINK_TTL_MS, and opens nothing but the skill archive.
 *
 * Token: base64url(user id (16 bytes) | expiry, unix seconds (4 bytes) | HMAC-SHA256 of the first 20
 * bytes, truncated to 12 bytes) — 43 characters, built the same way as the upload links in
 * lib/conversations/upload-link.ts. The HMAC key is derived from TOKEN_ENCRYPTION_KEY (the same
 * secret those links use) with a label of its own, so a skill token is never valid as an upload or
 * watch link and no new environment variable is needed.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export const SKILL_LINK_TTL_MS = 15 * 60 * 1000;
/**
 * The link the Settings page puts in the setup message lasts a day, because a person may copy the message one
 * day and set up the next. get_editor_setup keeps the 15-minute default.
 */
export const SKILL_PAGE_LINK_TTL_MS = 24 * 60 * 60 * 1000;
const SIG_BYTES = 12;
const TOKEN_BYTES = 16 + 4 + SIG_BYTES;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = Record<string, string | undefined>;

function key(env: Env = process.env): Buffer {
  const secret = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not set: skill links are off.");
  return createHmac("sha256", secret).update("nekter-skill-download-v1").digest();
}

const sign = (payload: Buffer, env?: Env) => createHmac("sha256", key(env)).update(payload).digest().subarray(0, SIG_BYTES);

/** A download token for `userId`, valid for `ttlMs` (15 minutes by default) from `now`. */
export function createSkillToken(
  userId: string,
  now: number = Date.now(),
  env?: Env,
  ttlMs: number = SKILL_LINK_TTL_MS,
): { token: string; expiresAt: Date } {
  if (!UUID.test(userId)) throw new Error("A skill link needs the user's id.");
  const payload = Buffer.alloc(20);
  Buffer.from(userId.replace(/-/g, ""), "hex").copy(payload, 0);
  const expires = Math.floor((now + ttlMs) / 1000);
  payload.writeUInt32BE(expires, 16);
  return { token: Buffer.concat([payload, sign(payload, env)]).toString("base64url"), expiresAt: new Date(expires * 1000) };
}

export type SkillTokenCheck = { ok: true; userId: string; expiresAt: Date } | { ok: false; reason: "invalid" | "expired" };

/** Checks a token's shape, signature (constant time) and expiry. */
export function verifySkillToken(token: unknown, now: number = Date.now(), env?: Env): SkillTokenCheck {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, reason: "invalid" };
  const raw = Buffer.from(token, "base64url");
  if (raw.length !== TOKEN_BYTES) return { ok: false, reason: "invalid" };
  const payload = raw.subarray(0, 20);
  let expected: Buffer;
  try {
    expected = sign(payload, env);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!timingSafeEqual(expected, raw.subarray(20))) return { ok: false, reason: "invalid" };
  const expiresAt = new Date(payload.readUInt32BE(16) * 1000);
  if (expiresAt.getTime() <= now) return { ok: false, reason: "expired" };
  const h = payload.subarray(0, 16).toString("hex");
  return { ok: true, userId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`, expiresAt };
}

/**
 * The skill route's gate, used instead of `guard` (the download has no session). Refuses with 403,
 * before any other work, unless `?token=` verifies (verifySkillToken).
 */
export function withSkillToken(handler: (req: Request, userId: string) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const check = verifySkillToken(new URL(req.url).searchParams.get("token"));
    if (!check.ok) return NextResponse.json({ error: "This link is invalid or has expired. Ask Claude to run get_editor_setup again." }, { status: 403 });
    return handler(req, check.userId);
  };
}
