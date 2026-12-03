/**
 * A small tar.gz writer with no dependencies: ustar headers plus node:zlib. It holds only what the
 * skill download needs (regular files, names up to 255 characters), and refuses a path that could
 * escape the folder it is unpacked into.
 */
import { gzipSync } from "node:zlib";

export interface TarEntry {
  /** Forward-slash path inside the archive. */
  path: string;
  content: string | Uint8Array;
  /** File mode, for example 0o755. */
  mode: number;
}

const BLOCK = 512;

/** True for a path that is safe to unpack: relative, no `..`, no empty parts, no backslashes or NUL. */
export function isSafeTarPath(p: string): boolean {
  if (!p || p.startsWith("/") || p.includes("\\") || p.includes("\0") || p.includes("..")) return false;
  return p.split("/").every((part) => part.length > 0 && part !== ".");
}

function field(buf: Buffer, offset: number, length: number, text: string): void {
  buf.write(text, offset, length, "utf8");
}

const octal = (n: number, width: number) => n.toString(8).padStart(width - 1, "0") + "\0";

/** ustar splits a long path into a 155-byte prefix and a 100-byte name at a slash. */
function splitName(p: string): { prefix: string; name: string } {
  if (Buffer.byteLength(p) <= 100) return { prefix: "", name: p };
  for (let i = p.indexOf("/"); i !== -1; i = p.indexOf("/", i + 1)) {
    const prefix = p.slice(0, i);
    const name = p.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { prefix, name };
  }
  throw new Error(`Path too long for a tar archive: ${p}`);
}

function header(entry: TarEntry, size: number, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  const { prefix, name } = splitName(entry.path);
  field(h, 0, 100, name);
  field(h, 100, 8, octal(entry.mode & 0o7777, 8));
  field(h, 108, 8, octal(0, 8));
  field(h, 116, 8, octal(0, 8));
  field(h, 124, 12, octal(size, 12));
  field(h, 136, 12, octal(mtime, 12));
  field(h, 148, 8, "        "); // checksum counts these eight bytes as spaces
  h.write("0", 156); // regular file
  field(h, 257, 6, "ustar\0");
  field(h, 263, 2, "00");
  field(h, 345, 155, prefix);
  let sum = 0;
  for (const b of h) sum += b;
  field(h, 148, 8, sum.toString(8).padStart(6, "0") + "\0 ");
  return h;
}

/** The files as an uncompressed tar archive. Throws on an unsafe or duplicate path. */
export function tarBuffer(entries: TarEntry[], mtime: number = Math.floor(Date.now() / 1000)): Buffer {
  const seen = new Set<string>();
  const parts: Buffer[] = [];
  for (const entry of entries) {
    if (!isSafeTarPath(entry.path)) throw new Error(`Unsafe path in archive: ${entry.path}`);
    if (seen.has(entry.path)) throw new Error(`Duplicate path in archive: ${entry.path}`);
    seen.add(entry.path);
    const data = typeof entry.content === "string" ? Buffer.from(entry.content, "utf8") : Buffer.from(entry.content);
    parts.push(header(entry, data.length, mtime), data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2)); // end of archive
  return Buffer.concat(parts);
}

/** The files as a .tar.gz. */
export function tarGz(entries: TarEntry[], mtime?: number): Buffer {
  return gzipSync(tarBuffer(entries, mtime));
}
