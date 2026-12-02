/**
 * A folder's manifest.csv: `file,original_in_zip,captured`. `file` is relative to the manifest's own folder;
 * `captured` is the local wall-clock time the photo or video was taken. Pure.
 */
import { parseCaptured } from "./dates";

/** A small CSV reader: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

export interface ManifestEntry {
  /** As written, relative to the manifest's folder, `/`-separated. */
  file: string;
  /** ISO string with the same wall-clock digits, or null when the cell was empty or unreadable. */
  capturedAt: string | null;
}

/** The manifest's rows. Needs a `file` column; `captured` is optional. Rows without a file are dropped. */
export function parseManifest(text: string): ManifestEntry[] {
  const rows = parseCsv(text);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const fileAt = header.indexOf("file");
  if (fileAt < 0) return [];
  const capAt = header.indexOf("captured");
  return rows.slice(1).flatMap((r) => {
    const file = (r[fileAt] ?? "").trim().replace(/\\/g, "/");
    if (!file) return [];
    return [{ file, capturedAt: capAt >= 0 ? parseCaptured(r[capAt] ?? "") : null }];
  });
}

/** Joins a manifest's folder (relative to the import folder, "" for the root) and one of its `file` cells, refusing `..`. */
export function manifestPath(manifestDir: string, file: string): string | null {
  if (!file.split("/").some((p) => p !== "" && p !== ".")) return null;
  const parts = [...(manifestDir ? manifestDir.split("/") : []), ...file.split("/")];
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") return null;
    out.push(p);
  }
  return out.length ? out.join("/").normalize("NFC") : null;
}
