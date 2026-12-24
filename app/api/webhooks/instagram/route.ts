/**
 * GET and POST /api/webhooks/instagram — Meta's Instagram webhook (messages, comments, mentions, story insights).
 *
 * No session here: `withMetaSignature` (used instead of `guard`) checks the verify token on the handshake and Meta's
 * signature on every delivery, before anything touches the database. A signed delivery is answered 200, so Meta does
 * not keep resending it; only when something could not be saved is it answered 500, so Meta sends it again (what is
 * already saved is not stored twice). Only counts are logged, never a message, a name or an id.
 * Public in the middleware: see PUBLIC_PREFIXES in lib/auth/access.ts.
 */
import { parseInstagramPayload } from "@/lib/instagram-messages/parse";
import { storeInstagramMessages } from "@/lib/instagram-messages/store";
import { withMetaSignature } from "@/lib/instagram-messages/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withMetaSignature();

export const POST = withMetaSignature(async (_req, payload) => {
  const { events, ignored, ...changes } = parseInstagramPayload(payload);
  const counts = await storeInstagramMessages(events, changes);
  console.info("instagram webhook:", JSON.stringify({ ...counts, ignored }));
  if (counts.failed > 0) return Response.json({ ok: false }, { status: 500 });
  return Response.json({ ok: true });
});
