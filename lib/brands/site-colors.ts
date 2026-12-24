/**
 * Reads a brand's homepage and up to three of its stylesheets for its colours. The URL is one a person
 * typed and the request comes from our server, so every hop is checked: the name is resolved first,
 * every address must be public, and the connection is made to the address that was checked (so a name
 * cannot answer differently the second time). Any failure gives [], never an error.
 */
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { attribute, extractColors } from "./extract-colors";
import { allowedUrl, isPublicAddress } from "./public-address";

const REQUEST_MS = 5_000;
const OVERALL_MS = 12_000;
const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const MAX_STYLESHEETS = 3;
// A plain, honest name. Some hosts drop a "Mozilla/5.0 (compatible; ...)" name they do not know (wonderflyarena.com did).
const USER_AGENT = "Nekter/1.0 (+https://nekter.io)";

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface SiteResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

export interface SiteDeps {
  resolve: (host: string) => Promise<ResolvedAddress[]>;
  /** One GET, connected to `address`, not following redirects. */
  get: (url: URL, address: ResolvedAddress, signal: AbortSignal) => Promise<SiteResponse>;
}

const realDeps: SiteDeps = {
  resolve: (host) => lookup(host, { all: true, verbatim: true }),
  get: (url, address, signal) =>
    new Promise((resolve, reject) => {
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(
        url,
        {
          agent: false,
          signal,
          headers: { "User-Agent": USER_AGENT, Accept: "text/html,text/css;q=0.9", "Accept-Encoding": "identity" },
          // Always the checked address; the host name is still what TLS and the Host header use.
          lookup: (_host, options, callback) => {
            if (options.all) (callback as (e: null, a: ResolvedAddress[]) => void)(null, [address]);
            else callback(null, address.address, address.family);
          },
        },
        (res: IncomingMessage) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
      );
      req.on("error", reject);
      req.end();
    }),
};

/** Rejects when the signal fires, for work that cannot be cancelled itself (DNS, a stalled body). */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error("timed out"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** The body as text, stopping (and keeping what arrived) at the size limit. */
async function readCapped(res: SiteResponse): Promise<string> {
  const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
  const unzip = encoding === "gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
  if (unzip) res.body.on("error", (e) => unzip.destroy(e));
  const stream: Readable = unzip ? res.body.pipe(unzip) : res.body;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk as Buffer);
    chunks.push(buffer.subarray(0, MAX_BYTES - size));
    size += buffer.length;
    if (size >= MAX_BYTES) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Fetches one page of the wanted type, following redirects by hand and checking each hop. */
async function fetchText(start: URL, type: "text/html" | "text/css", overall: AbortSignal, deps: SiteDeps): Promise<{ text: string; url: URL } | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const signal = AbortSignal.any([overall, AbortSignal.timeout(REQUEST_MS)]);
    const addresses = await within(deps.resolve(url.hostname.replace(/^\[|\]$/g, "")), signal);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) return null;
    const res = await within(deps.get(url, addresses[0]!, signal), signal);
    try {
      if (res.status >= 300 && res.status < 400) {
        const next = allowedUrl(String(res.headers.location ?? ""), url);
        if (!res.headers.location || !next) return null;
        url = next;
        continue;
      }
      const contentType = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (res.status !== 200 || contentType !== type) return null;
      return { text: await within(readCapped(res), signal), url };
    } finally {
      res.body.destroy();
    }
  }
  return null;
}

/** The page's own stylesheets first, then others; font services carry no brand colours. */
export function stylesheetUrls(html: string, page: URL): URL[] {
  const urls: URL[] = [];
  for (const [tag] of html.matchAll(/<link\b[^<>]*>/gi)) {
    if (!attribute(tag, "rel")?.toLowerCase().split(/\s+/).includes("stylesheet")) continue;
    const href = attribute(tag, "href");
    const url = href ? allowedUrl(href.replace(/&amp;/g, "&"), page) : null;
    if (!url || /(^|\.)(fonts\.googleapis\.com|typekit\.net)$/.test(url.hostname)) continue;
    if (!urls.some((u) => u.href === url.href)) urls.push(url);
  }
  const own = (u: URL) => (u.hostname === page.hostname ? 0 : 1);
  return urls.sort((a, b) => own(a) - own(b)).slice(0, MAX_STYLESHEETS);
}

/** The colours on a brand's website, best first; [] when there are none or the site cannot be read. */
export async function findSiteColors(websiteUrl: string, deps: SiteDeps = realDeps): Promise<string[]> {
  try {
    const trimmed = websiteUrl.trim();
    const start = allowedUrl(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (!start) return [];
    const overall = AbortSignal.timeout(OVERALL_MS);
    const page = await fetchText(start, "text/html", overall, deps);
    if (!page) return [];
    const sheets = await Promise.all(stylesheetUrls(page.text, page.url).map((u) => fetchText(u, "text/css", overall, deps).catch(() => null)));
    return extractColors(page.text, sheets.flatMap((s) => (s ? [s.text] : [])));
  } catch {
    return [];
  }
}
