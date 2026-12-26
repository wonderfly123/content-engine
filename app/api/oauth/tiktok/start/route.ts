/** Starts the TikTok sign-in for a brand (Settings > Social accounts): sets the one-time value, then goes to TikTok. */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { TIKTOK_COOKIE_PATH, TIKTOK_NONCE_COOKIE, tiktokAuthUrl, tiktokRedirectUri, tiktokSettingsPath } from "@/lib/connections/tiktok-connect";
import { tiktokApp } from "@/lib/publishing/tiktok-auth";

export const runtime = "nodejs";

export const GET = guard(async (req: NextRequest) => {
  const { brandId } = await requireBrandAdmin(req.nextUrl.searchParams.get("brandId"));
  const app = tiktokApp();
  if (!app) return NextResponse.redirect(new URL(tiktokSettingsPath(brandId, "not_configured"), req.nextUrl.origin), 303);
  const nonce = randomUUID();
  const res = NextResponse.redirect(tiktokAuthUrl({ clientKey: app.clientKey, redirectUri: tiktokRedirectUri(req.nextUrl.origin), brandId, nonce }), 303);
  res.cookies.set(TIKTOK_NONCE_COOKIE, nonce, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: TIKTOK_COOKIE_PATH, maxAge: 900 });
  return res;
});
