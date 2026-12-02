import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBEDDING_DIMENSIONS, VoyageError, embedDocuments, embedQuery, voyageConfigured } from "../voyage";

const KEY = "pa-test-secret-key";
const vec = () => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => i / 1000);
const ok = (n: number) => new Response(JSON.stringify({ data: Array.from({ length: n }, () => ({ embedding: vec() })), usage: { total_tokens: n * 10 } }), { status: 200 });
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.VOYAGE_API_KEY = KEY;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  delete process.env.VOYAGE_API_KEY;
  vi.unstubAllGlobals();
});

const bodyOf = (call: number) => JSON.parse((fetchMock.mock.calls[call][1] as RequestInit).body as string);

describe("voyage", () => {
  it("stored text goes in as documents, in batches of 64, and the vectors come back in order", async () => {
    fetchMock.mockImplementation(async (_u: string, init: RequestInit) => ok(JSON.parse(init.body as string).input.length));
    const out = await embedDocuments(Array.from({ length: 130 }, (_, i) => `text ${i}`));
    expect(out).toHaveLength(130);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(0).input).toHaveLength(64);
    expect(bodyOf(2).input).toHaveLength(2);
    expect(bodyOf(0)).toMatchObject({ model: "voyage-3-lite", input_type: "document" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.voyageai.com/v1/embeddings");
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: `Bearer ${KEY}` });
  });

  it("a search goes in as a query", async () => {
    fetchMock.mockResolvedValue(ok(1));
    expect(await embedQuery("people toasting")).toHaveLength(512);
    expect(bodyOf(0)).toMatchObject({ input: ["people toasting"], input_type: "query" });
  });

  it("tries once more after a 429 or a 5xx, and then stops", async () => {
    fetchMock.mockResolvedValueOnce(new Response("slow down", { status: 429 })).mockResolvedValueOnce(ok(1));
    await expect(embedQuery("a")).resolves.toHaveLength(512);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset().mockResolvedValue(new Response("down", { status: 503 }));
    await expect(embedQuery("a")).rejects.toMatchObject({ name: "VoyageError", kind: "http", status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset().mockResolvedValue(new Response("slow", { status: 429 }));
    await expect(embedQuery("a")).rejects.toMatchObject({ kind: "rate_limited" });
  });

  it("does not retry a refusal such as a bad key", async () => {
    fetchMock.mockResolvedValue(new Response("bad key", { status: 401 }));
    await expect(embedQuery("a")).rejects.toMatchObject({ kind: "http", status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a timeout is a typed error after one retry", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
    await expect(embedQuery("a")).rejects.toMatchObject({ kind: "timeout" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an answer with the wrong number of vectors or the wrong length", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await expect(embedQuery("a")).rejects.toMatchObject({ kind: "bad_response" });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [1, 2, 3] }] }), { status: 200 }));
    await expect(embedQuery("a")).rejects.toBeInstanceOf(VoyageError);
  });

  it("without a key it throws not_configured and makes no request", async () => {
    delete process.env.VOYAGE_API_KEY;
    expect(voyageConfigured()).toBe(false);
    await expect(embedQuery("a")).rejects.toMatchObject({ kind: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never puts the key in an error or a log", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    fetchMock.mockResolvedValue(new Response(`echo ${KEY}`, { status: 500 }));
    const err = await embedQuery("a").catch((e: Error) => e);
    expect(String((err as Error).message) + String((err as Error).stack)).not.toContain(KEY);
    expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(KEY);
    spies.forEach((s) => s.mockRestore());
  });
});
