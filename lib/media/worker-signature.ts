/**
 * The optimizer worker (workers/optimize, on Modal) calls back without a session. It proves itself
 * by signing the raw request body: X-Nekter-Signature = hex HMAC-SHA256(body, MODAL_OPTIMIZE_SECRET).
 * `withWorkerSignature` refuses with 403, before any database work, unless that signature matches
 * (and refuses everything while MODAL_OPTIMIZE_SECRET is not set).
 *
 * The frames callback also takes the Cloudflare frames service (workers/frames), which signs with its own secret,
 * CF_FRAMES_SECRET: that route passes `framesCallbackSecrets`, and a body signed with either secret is accepted.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const SIGNATURE_HEADER = "x-nekter-signature";
/** Callbacks are small JSON documents; anything bigger is not one. */
const MAX_BODY_CHARS = 16 * 1024;

export const optimizeSecret = (env: Record<string, string | undefined> = process.env): string | null => env.MODAL_OPTIMIZE_SECRET?.trim() || null;

/** The secrets a frames callback may be signed with: Modal's and the Cloudflare frames service's, whichever are set. */
export const framesCallbackSecrets = (env: Record<string, string | undefined> = process.env): string[] =>
  [optimizeSecret(env), env.CF_FRAMES_SECRET?.trim() || null].filter((s): s is string => !!s);

export const signWorkerBody = (secret: string, rawBody: string): string => createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

export function isValidWorkerSignature(secret: string, rawBody: string, signature: string | null): boolean {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature.trim())) return false;
  const expected = Buffer.from(signWorkerBody(secret, rawBody), "hex");
  const given = Buffer.from(signature.trim().toLowerCase(), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type WorkerHandler = (req: NextRequest, body: unknown) => Promise<Response>;

export function withWorkerSignature(handler: WorkerHandler, secrets: () => string[] = () => [optimizeSecret()].filter((s): s is string => !!s)): (req: NextRequest) => Promise<Response> {
  return async (req: NextRequest) => {
    const keys = secrets();
    if (keys.length === 0) return new Response("Optimizing is not switched on.", { status: 403 });
    let raw: string;
    try {
      raw = await req.text();
    } catch {
      return new Response("Invalid request.", { status: 403 });
    }
    const signature = req.headers.get(SIGNATURE_HEADER);
    if (raw.length > MAX_BODY_CHARS || !keys.some((secret) => isValidWorkerSignature(secret, raw, signature))) {
      return new Response("Invalid signature.", { status: 403 });
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }
    return handler(req, body);
  };
}
