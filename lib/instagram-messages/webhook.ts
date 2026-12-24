/**
 * The gate on Meta's Instagram webhook. Meta has no session: it proves itself with the verify token we chose (the GET
 * handshake) and by signing every POST, X-Hub-Signature-256 = "sha256=" + hex HMAC-SHA256(raw body, META_APP_SECRET).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const META_SIGNATURE_HEADER = "x-hub-signature-256";

export const signMetaBody = (secret: string, rawBody: string | Buffer): string => `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;

export function isValidMetaSignature(secret: string, rawBody: string | Buffer, header: string | null): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? "");
  if (!secret || !m) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(m[1]!, "hex"), expected);
}

/** Constant-time compare of the handshake's verify token; always false while ours is not set. */
export function isValidVerifyToken(expected: string | undefined, given: string | null): boolean {
  if (!expected || !given) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

export type MetaWebhookHandler = (req: NextRequest, payload: unknown) => Promise<Response>;

/**
 * Used instead of `guard`, on both methods. GET answers the handshake itself. POST runs the handler only for a body
 * with a valid signature; everything else is refused with 403 before anything is parsed or touches the database.
 */
export function withMetaSignature(handler?: MetaWebhookHandler): (req: NextRequest) => Promise<Response> {
  return async (req: NextRequest) => {
    const refused = new Response("Refused.", { status: 403 });
    if (req.method === "GET") {
      const query = req.nextUrl.searchParams;
      const ok = query.get("hub.mode") === "subscribe" && isValidVerifyToken(process.env.META_WEBHOOK_VERIFY_TOKEN?.trim(), query.get("hub.verify_token"));
      return ok ? new Response(query.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } }) : refused;
    }
    const secret = process.env.META_APP_SECRET?.trim();
    if (!secret || !handler) return refused;
    let raw: Buffer;
    try {
      raw = Buffer.from(await req.arrayBuffer());
    } catch {
      return refused;
    }
    if (!isValidMetaSignature(secret, raw, req.headers.get(META_SIGNATURE_HEADER))) return refused;
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      return Response.json({ ok: true, ignored: true });
    }
    return handler(req, payload);
  };
}
