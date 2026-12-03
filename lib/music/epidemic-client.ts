/**
 * Epidemic Sound from the app's server, for the connector: search the catalogue and get a signed
 * download link, using the workspace's own MCP Server API key. A TypeScript port of the parts of
 * workers/editor/epidemic.py (EpidemicClient: connect, call, search, download_url; compact) that the
 * connector needs. Same server, same tool names (SearchRecordings, DownloadRecording), same checks.
 *
 * The key stays in this file's closure. Every message of `EpidemicError` is safe to show a person or
 * a model: it never holds the key and never holds a link. `fetch` is injected so tests use fakes.
 */
import { z } from "zod";
import { EPIDEMIC_SOUND_MCP_URL } from "@/lib/credentials/verify";

export const EPIDEMIC_PROTOCOL = "2025-03-26";
export const ASSET_HOST_SUFFIX = ".epidemicsound.com";
/** The most results one search returns (MAX_RESULTS in epidemic.py). */
export const MAX_RESULTS = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const recordingIdSchema = z.string().regex(UUID_RE, "That is not a recording id. Use an id from search_music.");

/** What went wrong, in one word: the key was refused, Epidemic Sound was unreachable, or the request failed. */
export type EpidemicErrorKind = "rejected" | "unreachable" | "failed";

/** A failure whose message is safe to show. */
export class EpidemicError extends Error {
  constructor(
    message: string,
    public readonly kind: EpidemicErrorKind = "failed",
  ) {
    super(message);
    this.name = "EpidemicError";
  }
}

export interface Track {
  id: string;
  title: string;
  artist: string | null;
  bpm: number | null;
  seconds: number | null;
  tags: string[];
}

export interface SearchOptions {
  bpmMin?: number;
  bpmMax?: number;
  vocals?: boolean;
  count?: number;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Pick<Response, "ok" | "status" | "headers" | "text">>;

export interface ClientOptions {
  url?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The JSON-RPC message in a response body: plain JSON, or the last `data:` line of an event stream. */
export function firstDataEvent(raw: string): Record<string, unknown> | null {
  const body = raw.trim();
  if (body.startsWith("{")) return JSON.parse(body) as Record<string, unknown>;
  const lines = body
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l.startsWith("{"));
  return lines.length ? (JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>) : null;
}

/** One short line of someone else's message, with any link (and the key, if it ever appears) taken out. */
export function cleanText(text: unknown, maxLen = 200, secret?: string): string {
  if (typeof text !== "string") return "";
  let out = text;
  if (secret) out = out.split(secret).join("[key]");
  return out.replace(/https?:\/\/\S+/g, "[link]").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/** What the editor needs to choose a track: id, title, artist, tempo, length and a few tags. Null for anything malformed. */
export function compact(rec: unknown): Track | null {
  if (!isRecord(rec) || typeof rec.id !== "string" || !UUID_RE.test(rec.id) || typeof rec.title !== "string") return null;
  const ms = isRecord(rec.audioFile) ? rec.audioFile.durationInMilliseconds : null;
  const seconds = isNum(ms) && ms > 0 ? Math.round(ms / 100) / 10 : null;
  const credits = Array.isArray(rec.credits) ? rec.credits : [];
  const main = credits.find((c) => isRecord(c) && c.role === "MAIN_ARTIST" && isRecord(c.artist));
  const artist = isRecord(main) && isRecord(main.artist) ? main.artist.name : null;
  const tags = (Array.isArray(rec.tags) ? rec.tags : []).flatMap((t) => (isRecord(t) && typeof t.displayName === "string" ? [t.displayName] : []));
  const bpm = rec.bpm;
  return {
    id: rec.id.toLowerCase(),
    title: cleanText(rec.title) || "Untitled",
    artist: cleanText(artist, 100) || null,
    bpm: isNum(bpm) && bpm > 0 && bpm <= 400 ? bpm : null,
    seconds,
    tags: tags.slice(0, 10).map((t) => cleanText(t, 60)),
  };
}

/** es-<safe title>-<first 8 of the id>.mp3: the file name the worker gives a downloaded track (track_filename in epidemic.py). */
export function trackFilename(title: string, recordingId: string): string {
  const stem =
    title
      .normalize("NFKD")
      .replace(/[^\x00-\x7f]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 40)
      .replace(/-+$/, "") || "track";
  return `es-${stem}-${recordingId.slice(0, 8).toLowerCase()}.mp3`;
}

/** A minimal MCP client for Epidemic Sound's server. One per call; not shared. */
export class EpidemicClient {
  private session: string | null = null;
  private nextId = 0;
  private readonly url: string;
  private readonly doFetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(
    private readonly apiKey: string,
    options: ClientOptions = {},
  ) {
    this.url = options.url ?? EPIDEMIC_SOUND_MCP_URL;
    this.doFetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private async post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    let raw: string;
    try {
      const res = await this.doFetch(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status === 401 || res.status === 403) throw new EpidemicError("Epidemic Sound rejected the workspace's key.", "rejected");
      if (!res.ok) throw new EpidemicError(`Epidemic Sound answered HTTP ${res.status}.`);
      this.session = res.headers.get("Mcp-Session-Id") ?? this.session;
      raw = await res.text();
    } catch (err) {
      if (err instanceof EpidemicError) throw err;
      throw new EpidemicError("Epidemic Sound could not be reached.", "unreachable");
    }
    try {
      return firstDataEvent(raw);
    } catch {
      throw new EpidemicError("Epidemic Sound sent an answer that could not be read.");
    }
  }

  private rpc(method: string, params?: Record<string, unknown>, notify = false): Promise<Record<string, unknown> | null> {
    const body: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (params) body.params = params;
    if (!notify) body.id = ++this.nextId;
    return this.post(body);
  }

  async connect(): Promise<void> {
    this.session = null;
    await this.rpc("initialize", { protocolVersion: EPIDEMIC_PROTOCOL, capabilities: {}, clientInfo: { name: "nekter-connector", version: "1" } });
    await this.rpc("notifications/initialized", undefined, true);
  }

  /** Calls one of the server's tools and returns the `data` object of its answer. */
  async call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.session) await this.connect();
    const params = { name: tool, arguments: args };
    let msg: Record<string, unknown> | null;
    try {
      msg = await this.rpc("tools/call", params);
    } catch (err) {
      if (err instanceof EpidemicError && err.kind === "rejected") throw err;
      await this.connect(); // the session may have ended: once more on a new one
      msg = await this.rpc("tools/call", params);
    }
    if (!msg) throw new EpidemicError("Epidemic Sound sent no answer.");
    if (isRecord(msg.error)) throw new EpidemicError(cleanText(msg.error.message, 200, this.apiKey) || "Epidemic Sound refused the request.");
    const result = isRecord(msg.result) ? msg.result : {};
    const content = Array.isArray(result.content) ? result.content : [];
    const textPart = content.find((c) => isRecord(c) && c.type === "text" && typeof c.text === "string");
    const text = isRecord(textPart) ? (textPart.text as string) : null;
    let payload: unknown = null;
    try {
      payload = text === null ? null : JSON.parse(text);
    } catch {
      payload = null;
    }
    const errors = isRecord(payload) && Array.isArray(payload.errors) ? payload.errors : null;
    const data = isRecord(payload) ? payload.data : null;
    if (result.isError === true || (errors && errors.length > 0) || !isRecord(data)) {
      const first = errors && isRecord(errors[0]) ? errors[0] : {};
      const ext = isRecord(first.extensions) ? first.extensions : {};
      const code = typeof ext.code === "string" ? cleanText(ext.code, 40) : "";
      const detail = cleanText(first.message, 200, this.apiKey) || (result.isError === true ? cleanText(text, 200, this.apiKey) : "");
      throw new EpidemicError(`Epidemic Sound: ${detail || "the request failed"}${code ? ` (${code})` : ""}`);
    }
    return data;
  }

  /** Tracks for a plain-words search (mood, genre, feel), most relevant first. */
  async search(term: string, opts: SearchOptions = {}): Promise<Track[]> {
    const filter: Record<string, unknown> = {};
    if (opts.bpmMin !== undefined || opts.bpmMax !== undefined) {
      filter.bpm = { ...(opts.bpmMin !== undefined ? { min: opts.bpmMin } : {}), ...(opts.bpmMax !== undefined ? { max: opts.bpmMax } : {}) };
    }
    if (opts.vocals !== undefined) filter.vocals = opts.vocals;
    const args: Record<string, unknown> = { query: { term }, first: Math.max(1, Math.min(MAX_RESULTS, opts.count ?? 8)) };
    if (Object.keys(filter).length) args.filter = filter;
    return tracksOf(await this.call("SearchRecordings", args));
  }

  /** One recording by id (the search tool's `recordingIDs` filter), or null when the catalogue has none. */
  async lookup(recordingId: string): Promise<Track | null> {
    const data = await this.call("SearchRecordings", { filter: { recordingIDs: [recordingId] }, first: 1 });
    return tracksOf(data).find((t) => t.id === recordingId.toLowerCase()) ?? null;
  }

  /** A signed link to the full track as an mp3, on Epidemic Sound's own hosts. */
  async downloadUrl(recordingId: string): Promise<string> {
    const data = await this.call("DownloadRecording", { id: recordingId, options: { fileType: "MP3", stemType: "FULL" } });
    const dl = data.recordingDownload;
    const url = isRecord(dl) ? dl.assetUrl : null;
    if (typeof url !== "string" || !isAssetUrl(url)) throw new EpidemicError("Epidemic Sound gave no download for that track.");
    return url;
  }
}

/** True for an https link on a host ending `.epidemicsound.com`. */
export function isAssetUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  // No quote, backtick, dollar, backslash or space: the link goes inside a shell line the model runs.
  return u.protocol === "https:" && `.${u.hostname}`.endsWith(ASSET_HOST_SUFFIX) && !/["`$\\\s]/.test(url);
}

function tracksOf(data: Record<string, unknown>): Track[] {
  const rec = data.recordings;
  const nodes = isRecord(rec) && Array.isArray(rec.nodes) ? rec.nodes : [];
  return nodes.flatMap((n) => {
    const t = isRecord(n) ? compact(n.recording) : null;
    return t ? [t] : [];
  });
}
