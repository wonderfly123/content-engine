/** A brand with replies on, its comments, and a stand-in for Instagram and Claude, for the worker and route tests. */
import { vi } from "vitest";
import type { TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";
import type { StoredCommentReplySettings } from "../types";

export const NOW = new Date("2026-12-26T12:00:00Z");
export const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

export interface BrandOptions {
  settings?: StoredCommentReplySettings;
  status?: "active" | "draft" | "archived";
  scopes?: string[];
  key?: boolean;
  connected?: boolean;
}

export async function makeBrand(db: TestDb, slug: string, options: BrandOptions = {}) {
  const [ws] = await db.insert(schema.workspaces).values({ name: slug }).returning();
  if (options.key !== false) await db.insert(schema.workspaceCredentials).values({ workspaceId: ws!.id, provider: "anthropic", secret: "test-key" });
  const commentReplies: StoredCommentReplySettings = { enabled: true, mode: "review", guidance: "", enabledAt: ago(120).toISOString(), ...options.settings };
  const [brand] = await db
    .insert(schema.brands)
    .values({ workspaceId: ws!.id, name: slug, slug, status: options.status ?? "active", settingsJson: { textColor: "white", commentReplies } })
    .returning();
  if (options.connected !== false) {
    await db.insert(schema.channelConnections).values({
      brandId: brand!.id,
      channel: "instagram",
      externalAccountId: "178",
      accessToken: "test-token",
      metaJson: { igBusinessId: "178", accountName: "@alpha", scopes: options.scopes ?? ["instagram_manage_comments"] },
    });
  }
  return { id: brand!.id, workspaceId: ws!.id };
}

export async function addComment(db: TestDb, brandId: string, commentId: string, over: Partial<typeof schema.instagramCommentEvents.$inferInsert> = {}) {
  await db
    .insert(schema.instagramCommentEvents)
    .values({ brandId, igAccountId: "178", commentId, mediaId: "p1", fromId: "900", fromUsername: "sam", text: "love this", fromUs: false, receivedAt: ago(30), ...over });
}

export interface FakeInstagram {
  /** Comment ids that no longer exist. */
  gone: Set<string>;
  /** Replies under a comment, by comment id. */
  threads: Map<string, Array<{ id: string; username: string; text: string; from?: { id: string } }>>;
  /** Every reply posted. */
  posted: Array<{ commentId: string; message: string }>;
  /** When set, posting answers with this Graph error. */
  sendError: { status: number; error: { code: number; message: string } } | null;
  fetch: ReturnType<typeof vi.fn>;
}

export function fakeInstagram(): FakeInstagram {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const state: FakeInstagram = { gone: new Set(), threads: new Map(), posted: [], sendError: null, fetch: vi.fn() };
  state.fetch.mockImplementation(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const [, , first, second] = url.pathname.split("/");
    if (init?.method === "POST" && second === "replies") {
      if (state.sendError) return json({ error: state.sendError.error }, state.sendError.status);
      state.posted.push({ commentId: first!, message: (init.body as URLSearchParams).get("message")! });
      return json({ id: `reply-${state.posted.length}` });
    }
    if (url.searchParams.get("fields")!.startsWith("caption")) return json({ caption: "Mango blend", username: "alpha" });
    if (state.gone.has(first!)) return json({ error: { code: 100, type: "OAuthException", message: "Object does not exist" } }, 400);
    return json({ id: first, username: "sam", from: { id: "900" }, text: "love this (edited)", replies: { data: state.threads.get(first!) ?? [] } });
  });
  vi.stubGlobal("fetch", state.fetch);
  return state;
}

export const answer = (action: "reply" | "skip" | "hold", reply = "", reason = "because") => ({
  text: JSON.stringify({ action, reply, reason }),
  inputTokens: 120,
  outputTokens: 30,
});
