/**
 * Naming a video thread from what the person said it's about: a short title ("Cider stand
 * opening") that every text about it starts with, and a one-line summary for the "Got your clips"
 * reply. Uses the workspace's own Anthropic key, or the platform key while it has none (lib/credentials/platform.ts);
 * without either (or if the call fails) the title comes
 * from the description's first words, so naming never blocks the edit.
 */
import { anthropicKeyFor, recordIfPlatform, type ResolvedKey } from "@/lib/credentials/platform";

export const NAMING_MODEL = "claude-opus-5-5";
const TIMEOUT_MS = 15_000;
const MAX_TOKENS = 200;

export interface ThreadName {
  title: string;
  summary: string;
}

/** Up to five words of the description, capitalised: the fallback title. */
export function fallbackTitle(description: string, kind: string | null): string {
  const words = description.replace(/[^\p{L}\p{N}'\s-]+/gu, " ").split(/\s+/).filter(Boolean).slice(0, 5);
  if (words.length === 0) return kind === "story" ? "New story" : "New reel";
  const t = words.join(" ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").replace(/^["'\[]+|["'\]]+$/g, "").trim().slice(0, max) : "");

export async function nameThread(
  input: { workspaceId: string; kind: string | null; brandName: string | null; description: string },
  deps: { fetchImpl?: typeof fetch; key?: string | null } = {},
): Promise<ThreadName> {
  const description = input.description.trim();
  const fallback = { title: fallbackTitle(description, input.kind), summary: description.slice(0, 160) };
  if (!description) return fallback;
  const resolved: ResolvedKey | null =
    deps.key !== undefined
      ? deps.key
        ? { key: deps.key, paidBy: "workspace" }
        : null
      : await anthropicKeyFor(input.workspaceId, "conversation_naming").catch(() => null);
  const key = resolved?.key;
  if (!key) return fallback;
  const prompt =
    `Name this short ${input.kind ?? "video"}${input.brandName ? ` for ${input.brandName}` : ""} so its maker recognises it in a text message.\n` +
    `What they said it's about: """${description.slice(0, 1500)}"""\n\n` +
    `Answer with JSON only: {"title": "2 to 5 words, Title Case, no quotes or emoji", "summary": "one plain sentence, under 120 characters, saying what the video shows"}`;
  try {
    const res = await (deps.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ model: NAMING_MODEL, max_tokens: MAX_TOKENS, messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) return fallback;
    const json = (await res.json()) as { content?: Array<{ type: string; text?: string }>; usage?: { input_tokens?: number; output_tokens?: number } };
    // On the platform key, record the call. When the reply carries no usage, a conservative estimate: a token per
    // three characters of prompt plus the full output allowance.
    await recordIfPlatform(resolved, {
      workspaceId: input.workspaceId,
      purpose: "conversation_naming",
      model: NAMING_MODEL,
      inputTokens: json.usage?.input_tokens ?? Math.ceil(prompt.length / 3) + 20,
      outputTokens: json.usage?.output_tokens ?? MAX_TOKENS,
    });
    const text = json.content?.find((c) => c.type === "text")?.text ?? "";
    const parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { title?: unknown; summary?: unknown };
    const title = clean(parsed.title, 60);
    const summary = clean(parsed.summary, 160);
    return { title: title || fallback.title, summary: summary || fallback.summary };
  } catch {
    return fallback;
  }
}
