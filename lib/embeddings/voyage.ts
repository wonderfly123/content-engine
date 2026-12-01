/**
 * Voyage AI embeddings (voyage-3-lite, 512 numbers). Stored text goes in as "document", searches as "query": Voyage
 * trains the two modes to meet each other, so use the matching one on each side.
 *
 * The key is read from process.env.VOYAGE_API_KEY on the server only, sent as a header, and never logged or put in an
 * error. A request that times out, gets 429 or a 5xx is tried once more. Everything else throws a VoyageError.
 */

const URL = "https://api.voyageai.com/v1/embeddings";
export const VOYAGE_MODEL = "voyage-3-lite";
export const EMBEDDING_DIMENSIONS = 512;
/** Voyage accepts up to 128 texts per request; 64 keeps each request small. */
export const VOYAGE_BATCH = 64;
/** voyage-3-lite list price, USD per million tokens. Only used to estimate and report cost. */
export const VOYAGE_USD_PER_MTOK = 0.02;
const TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 400;
const MAX_CHARS = 8_000;

export type VoyageErrorKind = "not_configured" | "timeout" | "rate_limited" | "http" | "bad_response";

export class VoyageError extends Error {
  constructor(readonly kind: VoyageErrorKind, message: string, readonly status?: number) {
    super(message);
    this.name = "VoyageError";
  }
}

const apiKey = (): string | null => process.env.VOYAGE_API_KEY?.trim() || null;

/** True when a key is set, so callers can skip the work without an error. */
export const voyageConfigured = (): boolean => apiKey() !== null;

type InputType = "document" | "query";
interface VoyageResponse {
  data?: Array<{ embedding?: unknown }>;
  usage?: { total_tokens?: number };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function request(inputs: string[], inputType: InputType): Promise<{ embeddings: number[][]; tokens: number }> {
  const key = apiKey();
  if (!key) throw new VoyageError("not_configured", "VOYAGE_API_KEY is not set.");
  let last: VoyageError | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAY_MS);
    let res: Response;
    try {
      res = await fetch(URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ input: inputs.map((t) => t.slice(0, MAX_CHARS)), model: VOYAGE_MODEL, input_type: inputType }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      last = new VoyageError("timeout", `Voyage could not be reached (${(err as Error).name}).`);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      last = new VoyageError(res.status === 429 ? "rate_limited" : "http", `Voyage answered HTTP ${res.status}.`, res.status);
      continue;
    }
    if (!res.ok) throw new VoyageError("http", `Voyage answered HTTP ${res.status}.`, res.status);
    const body = (await res.json().catch(() => null)) as VoyageResponse | null;
    const vectors = (body?.data ?? []).map((d) => d.embedding);
    const good = vectors.length === inputs.length && vectors.every((v) => Array.isArray(v) && v.length === EMBEDDING_DIMENSIONS && v.every((n) => typeof n === "number" && Number.isFinite(n)));
    if (!good) throw new VoyageError("bad_response", "Voyage returned vectors in an unexpected shape.");
    return { embeddings: vectors as number[][], tokens: Number(body?.usage?.total_tokens ?? 0) };
  }
  throw last ?? new VoyageError("http", "Voyage failed.");
}

/** Vectors for stored text (input_type "document"), in batches of 64. Throws a VoyageError; no partial result. */
export async function embedDocumentsWithUsage(texts: string[]): Promise<{ embeddings: number[][]; tokens: number }> {
  const embeddings: number[][] = [];
  let tokens = 0;
  for (let i = 0; i < texts.length; i += VOYAGE_BATCH) {
    const out = await request(texts.slice(i, i + VOYAGE_BATCH), "document");
    embeddings.push(...out.embeddings);
    tokens += out.tokens;
  }
  return { embeddings, tokens };
}

export async function embedDocuments(texts: string[]): Promise<number[][]> {
  return (await embedDocumentsWithUsage(texts)).embeddings;
}

/** The vector for a search (input_type "query"). */
export async function embedQuery(text: string): Promise<number[]> {
  return (await request([text], "query")).embeddings[0];
}
