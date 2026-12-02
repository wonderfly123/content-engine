import { describe, expect, it, vi } from "vitest";
import { parseEventFacts, tagEventFacts } from "../event-facts";

describe("parseEventFacts", () => {
  it("reads a client and a type from the vocabulary", () => {
    expect(parseEventFacts({ client: "Sun Bum", event_type: "brand_activation" })).toEqual({ client: "Sun Bum", eventType: "brand_activation" });
    expect(parseEventFacts({ client: "  Tarte  Cosmetics ", event_type: "corporate" })).toEqual({ client: "Tarte Cosmetics", eventType: "corporate" });
  });

  it("turns 'no client' in any spelling into null, e.g. a wedding", () => {
    for (const c of [null, "", "null", "None", "N/A", "unknown"]) expect(parseEventFacts({ client: c, event_type: "wedding" })).toEqual({ client: null, eventType: "wedding" });
  });

  it("drops a type outside the vocabulary but keeps the client", () => {
    expect(parseEventFacts({ client: "Acme", event_type: "gala" })).toEqual({ client: "Acme", eventType: null });
  });

  it("is null for anything that is not a record", () => {
    for (const bad of [null, "x", 5, [], {}]) expect(parseEventFacts(bad)).toBeNull();
  });
});

describe("tagEventFacts", () => {
  const answer = (input: unknown, usage = { input_tokens: 400, output_tokens: 30 }) => new Response(JSON.stringify({ usage, content: [{ type: "tool_use", name: "record_event", input }] }), { status: 200 });
  const noSleep = async () => undefined;

  it("sends only the event name (and brand) to Haiku through a forced tool and reports the cost", async () => {
    const fetchImpl = vi.fn(async () => answer({ client: "Sun Bum", event_type: "brand_activation" }));
    const out = await tagEventFacts("sk-test", "Sun Bum x Aloha", "Windandsea Coconuts", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toMatchObject({ ok: true, facts: { client: "Sun Bum", eventType: "brand_activation" }, usage: { inputTokens: 400, outputTokens: 30 } });
    if (out.ok) expect(out.usage.costUsd).toBeCloseTo((400 * 1 + 30 * 5) / 1e6, 8);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: "claude-haiku-4-5-20251001", tool_choice: { type: "tool", name: "record_event" } });
    expect(body.messages[0].content).toContain("Sun Bum x Aloha");
    expect(body.tools[0].input_schema.properties.event_type.enum).toContain("wedding");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-test");
  });

  it("retries a busy API, and gives up on a refusal or a malformed answer without throwing", async () => {
    const busy = vi.fn().mockResolvedValueOnce(new Response("", { status: 529 })).mockResolvedValueOnce(answer({ client: null, event_type: "wedding" }));
    expect(await tagEventFacts("k", "Catalina Wedding", null, { fetchImpl: busy as unknown as typeof fetch, sleep: noSleep })).toMatchObject({ ok: true, facts: { client: null, eventType: "wedding" } });
    expect(busy).toHaveBeenCalledTimes(2);
    const refused = vi.fn(async () => new Response("", { status: 400 }));
    expect(await tagEventFacts("k", "X", null, { fetchImpl: refused as unknown as typeof fetch, sleep: noSleep })).toMatchObject({ ok: false, error: "Claude answered HTTP 400." });
    expect(refused).toHaveBeenCalledTimes(1);
    const bad = vi.fn(async () => answer("nonsense"));
    expect(await tagEventFacts("k", "X", null, { fetchImpl: bad as unknown as typeof fetch })).toMatchObject({ ok: false });
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await tagEventFacts("k", "X", null, { fetchImpl: down as unknown as typeof fetch, sleep: noSleep })).toMatchObject({ ok: false, error: "Event facts failed (TypeError)." });
    expect(down).toHaveBeenCalledTimes(3);
  });
});
