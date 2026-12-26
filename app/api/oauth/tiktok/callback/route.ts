/**
 * TikTok sign-in return. Checks the person, the brand and the one-time value before anything is exchanged or written,
 * trades the code for tokens (encrypted in `channel_connections`, never sent to the browser), and goes back to
 * Settings with a reason when it did not work.
 */
import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { movesWaitingPosts, saveTikTokConnection } from "@/lib/connections/tiktok-account";
import { parseTikTokState, TIKTOK_COOKIE_PATH, TIKTOK_NONCE_COOKIE, TIKTOK_POST_SCOPE, tiktokRedirectUri, tiktokSettingsPath, type TikTokConnectError } from "@/lib/connections/tiktok-connect";
import { db } from "@/lib/db";
import { events } from "@/lib/db/schema";
import { fetchCreatorInfo, fetchDisplayName } from "@/lib/publishing/tiktok-api";
import { exchangeTikTokCode, tiktokApp } from "@/lib/publishing/tiktok-auth";

export const runtime = "nodejs";

export const GET = guard(async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const code = sp.get("code");
  const state = parseTikTokState(sp.get("state"));
  const back = (error?: TikTokConnectError, brandId: string | undefined = state?.brandId) => {
    const res = NextResponse.redirect(new URL(tiktokSettingsPath(brandId, error), req.nextUrl.origin), 303);
    // The value is good for one return only.
    res.cookies.delete({ name: TIKTOK_NONCE_COOKIE, path: TIKTOK_COOKIE_PATH });
    return res;
  };

  if (sp.get("error")) return back("denied");
  if (!code || !state) return back("invalid");
  const { brandId } = await requireBrandAdmin(state.brandId);

  // Without this, a link built by someone else could attach their TikTok account to this brand.
  const started = req.cookies.get(TIKTOK_NONCE_COOKIE)?.value;
  if (!started || !state.nonce || started !== state.nonce) return back("expired", brandId);
  const app = tiktokApp();
  if (!app) return back("not_configured", brandId);

  const record = (actor: "user" | "system", note: string) => db.insert(events).values({ entityType: "brand", entityId: brandId, brandId, actor, note });
  try {
    const tokens = await exchangeTikTokCode(app, code, tiktokRedirectUri(req.nextUrl.origin));
    // A person can switch single permissions off on TikTok's page.
    if (!tokens.scopes.includes(TIKTOK_POST_SCOPE)) return back("no_posting", brandId);
    // The token is left alone: another brand may have that account connected.
    if (await movesWaitingPosts(brandId, tokens.openId)) return back("other_account", brandId);
    // The names are only for show: the connection is good without them.
    const [creator, displayName] = await Promise.all([
      fetchCreatorInfo(fetch, tokens.accessToken).catch(() => null),
      fetchDisplayName(fetch, tokens.accessToken).catch(() => null),
    ]);
    await saveTikTokConnection(brandId, tokens, { username: creator?.username || null, displayName });
    await record("user", `Connected TikTok (open_id=${tokens.openId})`);
    return back(undefined, brandId);
  } catch (err) {
    await record("system", `TikTok OAuth failed: ${(err as Error).message}`);
    return back("failed", brandId);
  }
});
