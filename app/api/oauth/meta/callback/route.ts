/**
 * Meta OAuth callback. Used by onboarding and Settings > Social accounts.
 *
 * Flow:
 *   1. Exchange `code` for a short-lived user access token
 *   2. Exchange short→long-lived (60-day) user token
 *   3. Fetch user's FB Pages list (need at least one)
 *      - Several Pages and none named in `state`: redirect to the chooser
 *        (app/connect/meta/choose), which starts the sign-in again with the Page in `state`.
 *   4. Fetch the IG Business Account linked to the selected FB Page
 *   5. Upsert `channel_connections` rows for facebook + instagram
 *
 * `state` is `brandId|nonce` or `brandId|nonce|pageId` (lib/connections/meta-connect.ts). Tokens are
 * stored via the `encryptedText` column transformer and never leave the server. A failure sends the
 * person to Settings with a reason (lib/connections/meta-messages.ts). Success returns a brand still
 * in onboarding to step 6 and any other brand to Settings, going by the brand's status in the database.
 */

import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands, events } from "@/lib/db/schema";
import type { ConnectedAdAccount } from "@/lib/db/types";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { META_NONCE_COOKIE, parseMetaState } from "@/lib/connections/meta-connect";
import { socialAccountsPath, type MetaConnectError } from "@/lib/connections/meta-messages";
import { encodePageChoices, META_CHOICES_COOKIE, META_CHOOSER_PATH } from "@/lib/connections/meta-page-choices";
import { savedAdAccountId, upsertMetaConnection } from "@/lib/connections/meta-save";
import { META_ADS_SCOPE } from "@/lib/connections/meta-scopes";
import { metaScopesForWorkspace } from "@/lib/connections/meta-scopes-workspace";

export const runtime = "nodejs";

const META_API = "https://graph.facebook.com/v21.0";

interface MetaTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
}

interface MetaPage {
  id: string;
  name: string;
  access_token: string;
  instagram_business_account?: { id: string };
}

interface MetaAdAccount {
  id: string; // "act_…"
  account_id: string; // raw numeric
  name: string;
  currency?: string;
  account_status?: number;
  business?: { id: string; name?: string };
}

async function graphGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${META_API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), { method: "GET" });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Meta Graph ${path} ${res.status}: ${text.slice(0, 500)}`);
  }
  return (await res.json()) as T;
}

export const GET = guard(async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const code = sp.get("code");
  const state = parseMetaState(sp.get("state"));
  const backToSettings = (error: MetaConnectError, brandId: string | undefined = state?.brandId) =>
    NextResponse.redirect(new URL(socialAccountsPath(brandId, error), req.nextUrl.origin), 303);

  if (sp.get("error")) return backToSettings("denied");
  if (!code || !state) return backToSettings("invalid");

  // The brand named in `state` must be the signed-in caller's, before any token exchange or write.
  // Connecting a social account is a brand admin's (403 for editors).
  const { brandId, workspaceId } = await requireBrandAdmin(state.brandId);

  // The return must carry the one-time value this browser set when it started the sign-in
  // (lib/connections/meta-connect.ts). Without that, a link built by someone else could attach
  // their Meta account to this brand.
  const started = req.cookies.get(META_NONCE_COOKIE)?.value;
  if (!started || !state.nonce || started !== state.nonce) return backToSettings("expired", brandId);

  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  const redirectUri =
    process.env.META_OAUTH_REDIRECT_URI ??
    `${req.nextUrl.origin}/api/oauth/meta/callback`;

  if (!appId || !appSecret) return backToSettings("not_configured", brandId);

  // The same permissions the Connect button asked for: they depend on the brand's organization.
  const scopes = metaScopesForWorkspace(workspaceId);

  try {
    // 1) short-lived token
    const short = await graphGet<MetaTokenResponse>("/oauth/access_token", {
      client_id: appId,
      client_secret: appSecret,
      redirect_uri: redirectUri,
      code,
    });

    // 2) long-lived (60-day) token
    const long = await graphGet<MetaTokenResponse>("/oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: short.access_token,
    });
    const userToken = long.access_token;
    const expiresAt = long.expires_in
      ? new Date(Date.now() + long.expires_in * 1000)
      : null;

    // 3) list pages
    const pagesRes = await graphGet<{ data: MetaPage[] }>("/me/accounts", {
      access_token: userToken,
      fields: "id,name,access_token,instagram_business_account",
    });
    const pages = pagesRes.data ?? [];

    if (pages.length === 0) return backToSettings("no_pages", brandId);

    let page = pages[0];
    if (state.pageId) {
      const match = pages.find((p) => p.id === state.pageId);
      if (!match) return backToSettings("page_missing", brandId);
      page = match;
    } else if (pages.length > 1) {
      return toChooser(req, brandId, pages);
    }

    const fbPageId = page.id;
    const pageToken = page.access_token;

    // 4) IG business account linked to page (fetched explicitly in case the
    //    /me/accounts response didn't include it).
    let igBusinessId = page.instagram_business_account?.id;
    if (!igBusinessId) {
      try {
        const linked = await graphGet<{
          instagram_business_account?: { id: string };
        }>(`/${fbPageId}`, {
          fields: "instagram_business_account",
          access_token: pageToken,
        });
        igBusinessId = linked.instagram_business_account?.id;
      } catch {
        igBusinessId = undefined;
      }
    }

    // 4b) list ad accounts visible to the granting user (ads_read scope). Skipped when the
    //     ads permissions were not asked for; a refused or failed lookup also means none.
    //     If 0, the brand is organic-only — that's fine.
    //     If 1, auto-select.
    //     If >1, keep the one this brand already uses; otherwise leave ads unconnected.
    const noAdAccounts = { data: [] as MetaAdAccount[] };
    const adAccountsRes = scopes.includes(META_ADS_SCOPE)
      ? await graphGet<{ data: MetaAdAccount[] }>("/me/adaccounts", {
          access_token: userToken,
          fields: "id,account_id,name,currency,account_status,business",
          limit: "200",
        }).catch(() => noAdAccounts)
      : noAdAccounts;
    const adAccounts = adAccountsRes.data ?? [];
    const adAccountsForMeta: ConnectedAdAccount[] = adAccounts.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      accountStatus: a.account_status,
      businessId: a.business?.id,
      businessName: a.business?.name,
    }));

    let selectedAdAccount: MetaAdAccount | undefined;
    if (adAccounts.length === 1) {
      selectedAdAccount = adAccounts[0];
    } else if (adAccounts.length > 1) {
      const saved = await savedAdAccountId(brandId);
      selectedAdAccount = adAccounts.find((a) => a.id === saved);
    }

    // 5) upsert connections
    const baseMeta: Record<string, unknown> = {
      fbPageId,
      scopes,
      adAccounts: adAccountsForMeta,
    };
    if (selectedAdAccount) {
      baseMeta.adAccountId = selectedAdAccount.id;
      baseMeta.adAccountName = selectedAdAccount.name;
      baseMeta.adAccountCurrency = selectedAdAccount.currency;
      baseMeta.adAccountBusinessId = selectedAdAccount.business?.id;
    }

    await upsertMetaConnection(brandId, "facebook", {
      externalAccountId: fbPageId,
      token: pageToken,
      expiresAt,
      meta: baseMeta,
    });

    if (igBusinessId) {
      await upsertMetaConnection(brandId, "instagram", {
        externalAccountId: igBusinessId,
        token: pageToken, // IG Graph operates with the Page token
        expiresAt,
        meta: { ...baseMeta, igBusinessId },
      });
    }

    await db.insert(events).values({
      entityType: "brand",
      entityId: brandId,
      brandId,
      actor: "user",
      note:
        `Onboarding step 6: connected Meta ` +
        `(page=${fbPageId}, ig=${igBusinessId ?? "none"}, ` +
        `ads=${selectedAdAccount?.id ?? (adAccounts.length === 0 ? "none" : "unset")})`,
    });

    const done = igBusinessId
      ? NextResponse.redirect(new URL(await connectedPath(brandId), req.nextUrl.origin))
      : backToSettings("no_instagram", brandId);
    done.cookies.delete({ name: META_CHOICES_COOKIE, path: "/connect/meta" });
    return done;
  } catch (err) {
    const detail = (err as Error).message;
    await db.insert(events).values({
      entityType: "brand",
      entityId: brandId,
      brandId,
      actor: "system",
      note: `Meta OAuth failed: ${detail}`,
    });
    return backToSettings("failed", brandId);
  }
});

/** Where a successful connection returns to: onboarding for a draft brand, otherwise Settings. */
async function connectedPath(brandId: string): Promise<string> {
  const [brand] = await db.select({ status: brands.status }).from(brands).where(eq(brands.id, brandId));
  return brand?.status === "draft" ? `/onboarding/${brandId}?step=6&connected=1` : socialAccountsPath(brandId, "connected");
}

/** Several Pages: hand their names and ids (no tokens) to the chooser. */
function toChooser(req: NextRequest, brandId: string, pages: MetaPage[]): NextResponse {
  const url = new URL(META_CHOOSER_PATH, req.nextUrl.origin);
  url.searchParams.set("brandId", brandId);
  const res = NextResponse.redirect(url, 303);
  const choices = pages.map((p) => ({ id: p.id, name: p.name || `Page ${p.id}` }));
  res.cookies.set(META_CHOICES_COOKIE, encodePageChoices({ brandId, pages: choices }), {
    httpOnly: true,
    sameSite: "lax",
    secure: req.nextUrl.protocol === "https:",
    path: "/connect/meta",
    maxAge: 900,
  });
  return res;
}
