/** The Epidemic Sound client: the same cases as the worker's tests (workers/editor/test_editor.py, EpidemicTests), with a fake fetch. */
import { describe, expect, it } from "vitest";
import { compact, EpidemicClient, EpidemicError, isAssetUrl, trackFilename } from "../epidemic-client";

const KEY = "es-key-123";
const REC_ID = "bc654f2f-4b61-4278-8f98-2cfb5c3aad7b";
const RECORDING = {
  id: REC_ID,
  title: "Summer Knot (Instrumental)",
  bpm: 105,
  audioFile: { durationInMilliseconds: 192463, lqmp3Url: "https://audiocdn.epidemicsound.com/lqmp3/x.mp3" },
  credits: [
    { role: "COMPOSER", artist: { name: "Someone Else" } },
    { role: "MAIN_ARTIST", artist: { name: "American Legion" } },
  ],
  tags: [
    { displayName: "hopeful", dimension: { name: "mood" } },
    { displayName: "tropical house", dimension: { name: "genre" } },
  ],
};
const ASSET = "https://audiocdn.epidemicsound.com/audiofiles/mp3/x.mp3?signature=s3cret";

interface Seen {
  auth: Set<string | null>;
  calls: Array<[string, unknown]>;
  lastSearch?: Record<string, unknown>;
}

/** A stand-in for the MCP server. `plain` answers with plain JSON, otherwise with an event stream. */
function fakeServer(opts: { asset?: string; searchError?: string; plain?: boolean; status?: number; nodes?: unknown[] } = {}) {
  const seen: Seen = { auth: new Set(), calls: [] };
  const fetchFn = async (_url: string, init: { headers: Record<string, string>; body: string }) => {
    seen.auth.add(init.headers.Authorization ?? null);
    const msg = JSON.parse(init.body);
    seen.calls.push([msg.method, msg.params?.name]);
    const reply = (body: string, headers: Record<string, string> = {}, status = 200) =>
      ({ ok: status < 400, status, headers: new Headers(headers), text: async () => body }) as never;
    if (opts.status) return reply("", {}, opts.status);
    if (msg.method === "initialize") return reply('data: \n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n', { "Mcp-Session-Id": "sess-1" });
    if (msg.method === "notifications/initialized") return reply("");
    expect(init.headers["Mcp-Session-Id"]).toBe("sess-1");
    const args = msg.params.arguments;
    let data: unknown;
    if (msg.params.name === "SearchRecordings") {
      seen.lastSearch = args;
      data = opts.searchError
        ? { errors: [{ message: opts.searchError, extensions: { code: "RETRY_LATER" } }] }
        : { data: { recordings: { nodes: opts.nodes ?? [{ recording: RECORDING }, { recording: { id: "nope", title: "bad id" } }] } } };
    } else {
      data = { data: { recordingDownload: { assetUrl: opts.asset ?? ASSET } } };
    }
    const result = { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: false } };
    return opts.plain ? reply(JSON.stringify(result)) : reply(`data: ${JSON.stringify(result)}\n\n`);
  };
  return { seen, client: new EpidemicClient(KEY, { fetch: fetchFn as never }) };
}

describe("search", () => {
  it("returns compact tracks and sends the filters (event-stream answer)", async () => {
    const { seen, client } = fakeServer();
    const tracks = await client.search("upbeat summer", { bpmMin: 100, bpmMax: 130, vocals: false, count: 50 });
    expect(tracks).toEqual([{ id: REC_ID, title: "Summer Knot (Instrumental)", artist: "American Legion", bpm: 105, seconds: 192.5, tags: ["hopeful", "tropical house"] }]);
    expect(seen.lastSearch).toEqual({ query: { term: "upbeat summer" }, first: 10, filter: { bpm: { min: 100, max: 130 }, vocals: false } });
    expect(seen.auth).toEqual(new Set([`Bearer ${KEY}`]));
    expect(JSON.stringify(tracks)).not.toContain("http");
  });

  it("reads a plain JSON answer too, and sends no filter when none is given", async () => {
    const { seen, client } = fakeServer({ plain: true });
    expect(await client.search("calm")).toHaveLength(1);
    expect(seen.lastSearch).toEqual({ query: { term: "calm" }, first: 8 });
  });

  it("drops malformed results and trims tags to ten", () => {
    expect(compact({ id: "not-a-uuid", title: "x" })).toBeNull();
    expect(compact({ id: REC_ID })).toBeNull();
    expect(compact(null)).toBeNull();
    const many = { ...RECORDING, tags: Array.from({ length: 14 }, (_, i) => ({ displayName: `t${i}` })) };
    expect(compact(many)?.tags).toHaveLength(10);
    expect(compact({ ...RECORDING, bpm: 9000, audioFile: { durationInMilliseconds: 0 } })).toMatchObject({ bpm: null, seconds: null });
  });

  it("finds a recording by id with the search tool's recordingIDs filter", async () => {
    const { seen, client } = fakeServer();
    expect((await client.lookup(REC_ID.toUpperCase()))?.title).toBe("Summer Knot (Instrumental)");
    expect(seen.lastSearch).toEqual({ filter: { recordingIDs: [REC_ID.toUpperCase()] }, first: 1 });
    expect(await fakeServer({ nodes: [] }).client.lookup(REC_ID)).toBeNull();
  });
});

describe("download link", () => {
  it("is an https link on an epidemicsound.com host", async () => {
    expect(await fakeServer().client.downloadUrl(REC_ID)).toBe(ASSET);
    for (const asset of ["https://evil.example/x.mp3", "http://audiocdn.epidemicsound.com/x.mp3", "https://notepidemicsound.com/x.mp3", "https://audiocdn.epidemicsound.com/x.mp3?a=\"; rm -rf ~ #"]) {
      await expect(fakeServer({ asset }).client.downloadUrl(REC_ID)).rejects.toThrow(EpidemicError);
    }
    expect(isAssetUrl("https://epidemicsound.com/x")).toBe(true); // the bare domain is Epidemic Sound itself (same as epidemic.py)
    expect(isAssetUrl("not a url")).toBe(false);
  });
});

describe("errors are safe to show", () => {
  it("keep links out and never hold the key", async () => {
    const err = await fakeServer({ searchError: `Try later, see https://internal.example/secret and ${KEY}` }).client.search("x").catch((e) => e);
    expect(err).toBeInstanceOf(EpidemicError);
    expect(err.message).toContain("RETRY_LATER");
    expect(err.message).not.toContain("http");
    expect(err.message).not.toContain(KEY);
  });

  it("turns a refused key, an HTTP failure and a dead connection into typed errors", async () => {
    const rejected = await fakeServer({ status: 401 }).client.search("x").catch((e) => e);
    expect(rejected).toMatchObject({ kind: "rejected" });
    expect(rejected.message).not.toContain(KEY);
    expect(await fakeServer({ status: 500 }).client.search("x").catch((e) => e)).toMatchObject({ kind: "failed", message: "Epidemic Sound answered HTTP 500." });
    const down = new EpidemicClient(KEY, { fetch: (async () => { throw new Error(`boom ${KEY}`); }) as never });
    const err = await down.search("x").catch((e) => e);
    expect(err).toMatchObject({ kind: "unreachable" });
    expect(err.message).not.toContain(KEY);
  });

  it("refuses an answer that is not JSON", async () => {
    const odd = new EpidemicClient(KEY, { fetch: (async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => "{nope" })) as never });
    await expect(odd.search("x")).rejects.toThrow("could not be read");
  });
});

describe("file names", () => {
  it("follow the worker's rule", () => {
    expect(trackFilename("Summer Knot (Instrumental)", REC_ID)).toBe("es-summer-knot-instrumental-bc654f2f.mp3");
    expect(trackFilename("???", REC_ID.toUpperCase())).toBe("es-track-bc654f2f.mp3");
    expect(trackFilename("Café Ñandú", REC_ID)).toBe("es-cafe-nandu-bc654f2f.mp3");
    expect(trackFilename("a".repeat(80), REC_ID)).toBe(`es-${"a".repeat(40)}-bc654f2f.mp3`);
  });
});
