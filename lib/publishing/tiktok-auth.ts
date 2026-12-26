/**
 * TikTok Login Kit for the web: exchanging, refreshing and revoking tokens, and reading a brand's connection with a
 * token that is still good.
 *
 * Docs: developers.tiktok.com/docs/en/oauth-get-a-user-access-token, oauth-refresh-a-user-access-token,
 * oauth-revoke-a-user-access-token. TikTok's pages disagree on lifetimes (2 or 24 hours for the access token, 180 or
 * 365 days for the refresh token), so only the `expires_in` values it returns are used. Every refresh replaces the
 * refresh token and kills the old one, so a refresh holds a lock on the connection's row.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { TIKTOK_API, type FetchLike } from "./tiktok-api";
import { PublisherError, type ChannelConnection } from "./types";

const { channelConnections } = schema;
const TIMEOUT_MS = 15_000;
/** Refresh a token this close to its end before using it. */
const USE_MARGIN_MS = 10 * 60_000;

export interface TikTokApp {
  clientKey: string;
  clientSecret: string;
}

/** The TikTok app's credentials, or null while they are not set: everything TikTok then stays switched off. */
export function tiktokApp(): TikTokApp | null {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  return clientKey && clientSecret ? { clientKey, clientSecret } : null;
}
/** A URL prefix verified for the TikTok app: TikTok pulls the videos under it. "" (the default) uploads every video. */
export const tiktokVerifiedPrefix = (): string => process.env.TIKTOK_VERIFIED_URL_PREFIX?.trim() ?? "";
export const tiktokEnabled = (): boolean => tiktokApp() !== null;

export interface TikTokTokens {
  openId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  refreshExpiresAt: Date | null;
  scopes: string[];
}

export class TikTokOAuthError extends Error {
  constructor(
    public readonly code: string,
    description: string,
  ) {
    super(`TikTok sign-in: ${code}${description ? ` (${description})` : ""}`);
    this.name = "TikTokOAuthError";
  }
}

async function form(http: FetchLike, path: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await http(`${TIKTOK_API}${path}`, { method: "POST", body: new URLSearchParams(body), cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.error) throw new TikTokOAuthError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : "");
  return json;
}

async function tokens(http: FetchLike, body: Record<string, string>): Promise<TikTokTokens> {
  const j = await form(http, "/oauth/token/", body);
  const { access_token, refresh_token, open_id, expires_in, refresh_expires_in, scope } = j;
  if (typeof access_token !== "string" || typeof refresh_token !== "string" || typeof open_id !== "string" || typeof expires_in !== "number") {
    throw new TikTokOAuthError("incomplete_response", "no usable token");
  }
  return {
    openId: open_id,
    accessToken: access_token,
    refreshToken: refresh_token,
    expiresAt: new Date(Date.now() + expires_in * 1000),
    refreshExpiresAt: typeof refresh_expires_in === "number" ? new Date(Date.now() + refresh_expires_in * 1000) : null,
    scopes: typeof scope === "string" ? scope.split(",").map((s) => s.trim()).filter(Boolean) : [],
  };
}

const appFields = (app: TikTokApp) => ({ client_key: app.clientKey, client_secret: app.clientSecret });

export const exchangeTikTokCode = (app: TikTokApp, code: string, redirectUri: string, http: FetchLike = fetch): Promise<TikTokTokens> =>
  tokens(http, { ...appFields(app), code, grant_type: "authorization_code", redirect_uri: redirectUri });

export const refreshTikTokTokens = (app: TikTokApp, refreshToken: string, http: FetchLike = fetch): Promise<TikTokTokens> =>
  tokens(http, { ...appFields(app), grant_type: "refresh_token", refresh_token: refreshToken });

export async function revokeTikTokToken(app: TikTokApp, accessToken: string, http: FetchLike = fetch): Promise<void> {
  await form(http, "/oauth/revoke/", { ...appFields(app), token: accessToken });
}

type Row = typeof channelConnections.$inferSelect;

const toConnection = (row: Row): ChannelConnection => ({
  id: row.id,
  brand_id: row.brandId,
  channel: row.channel,
  external_account_id: row.externalAccountId ?? "",
  access_token: row.accessToken,
  refresh_token: row.refreshToken,
  token_expires_at: row.tokenExpiresAt ? row.tokenExpiresAt.toISOString() : null,
  status: row.status,
  meta_json: row.metaJson,
});

export interface FreshOptions {
  /** Refresh when the token ends within this long. */
  withinMs?: number;
  /** Refresh although the token looks good: TikTok just refused it. */
  force?: boolean;
  http?: FetchLike;
}

/**
 * The brand's TikTok connection, its token refreshed when it is about to end; null when there is none. A refresh TikTok
 * refuses for good marks the connection `expired` and returns it that way. A refresh that failed for another reason
 * leaves it as it is: the current token is used while it lasts, otherwise this throws.
 */
export async function freshTikTokConnection(brandId: string, { withinMs = USE_MARGIN_MS, force = false, http = fetch }: FreshOptions = {}): Promise<ChannelConnection | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(channelConnections).where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "tiktok"))).for("update");
    if (!row) return null;
    const left = (row.tokenExpiresAt?.getTime() ?? 0) - Date.now();
    if (row.status !== "connected" || (!force && left > withinMs)) return toConnection(row);
    const save = async (patch: Partial<typeof channelConnections.$inferInsert>) => {
      const [saved] = await tx.update(channelConnections).set(patch).where(eq(channelConnections.id, row.id)).returning();
      return toConnection(saved);
    };
    const app = tiktokApp();
    if (!app) throw new PublisherError("TikTok is not set up: TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not set.", "missing_config");
    if (!row.refreshToken) return save({ status: "expired" });
    try {
      const t = await refreshTikTokTokens(app, row.refreshToken, http);
      return await save({
        accessToken: t.accessToken,
        refreshToken: t.refreshToken,
        tokenExpiresAt: t.expiresAt,
        metaJson: { ...row.metaJson, ...(t.scopes.length ? { scopes: t.scopes } : {}), refreshExpiresAt: t.refreshExpiresAt?.toISOString() ?? null, lastCheckError: null },
      });
    } catch (err) {
      if (err instanceof TikTokOAuthError && err.code === "invalid_grant") return save({ status: "expired", metaJson: { ...row.metaJson, lastCheckError: err.message } });
      if (left > 0 && !force) return toConnection(row);
      throw new PublisherError(`The TikTok connection could not be renewed: ${(err as Error).message}`, "api_error", err);
    }
  });
}
