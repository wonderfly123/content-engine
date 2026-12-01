/**
 * Event names: spotting a near-duplicate of an existing event before a new one is made, and the local tidy used when
 * the AI cleaner is unavailable. Pure (no server or browser imports), so the upload panel and the tests share it.
 */

/** Lowercase, accents and punctuation gone, spaces collapsed: "Bloomingdale's - Activation" and "bloomingdales activation" match. */
export function normaliseName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const tokens = (name: string): string[] => normaliseName(name).split(" ").filter(Boolean);

export function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** 1 for identical normalised names, 0 for nothing in common. */
export function editSimilarity(a: string, b: string): number {
  const x = normaliseName(a);
  const y = normaliseName(b);
  const longest = Math.max(x.length, y.length);
  return longest === 0 ? 1 : 1 - levenshtein(x, y) / longest;
}

/** Share of words the two names have in common (order and repeats ignored). */
export function tokenSimilarity(a: string, b: string): number {
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

export interface NameMatch {
  name: string;
  /** "same" = equal apart from case, punctuation and spacing; "close" = a likely spelling variant or word-order change. */
  kind: "same" | "close";
  score: number;
}

/** Edit similarity at or above this, or token overlap at or above TOKEN_THRESHOLD with two or more words, is "close". */
export const EDIT_THRESHOLD = 0.85;
export const TOKEN_THRESHOLD = 0.75;

/** The existing event a typed name most likely means, or null when none is close. */
export function findNearDuplicate(name: string, existing: readonly string[]): NameMatch | null {
  const typed = normaliseName(name);
  if (!typed) return null;
  let best: NameMatch | null = null;
  for (const e of existing) {
    const n = normaliseName(e);
    if (!n) continue;
    const edit = editSimilarity(name, e);
    const tok = tokens(name).length >= 2 && tokens(e).length >= 2 ? tokenSimilarity(name, e) : 0;
    const same = n === typed;
    const close = same || edit >= EDIT_THRESHOLD || tok >= TOKEN_THRESHOLD;
    if (!close) continue;
    const score = same ? 1 : Math.max(edit, tok);
    if (!best || score > best.score) best = { name: e, kind: same ? "same" : "close", score };
  }
  return best;
}

const SMALL = new Set(["x", "and", "of", "the", "at", "in", "on", "for", "a", "an", "to", "with", "by"]);

/** Trim and collapse spaces; an all-lowercase or ALL-CAPS name is title-cased (small words stay lowercase, "A x B" stays). Mixed-case names are left as typed. */
export function localTidy(name: string): string {
  const t = name.replace(/\s+/g, " ").trim();
  if (!t || (t !== t.toLowerCase() && t !== t.toUpperCase())) return t;
  return t
    .toLowerCase()
    .split(" ")
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
