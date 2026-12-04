/**
 * Cleans text a person's Claude Code sends in a problem report before it is stored: strings that look like
 * keys or tokens are blanked and the person's home folder becomes `~`. Pure. This is a safety net, not a promise:
 * the skill also tells Claude never to send credentials.
 */

export const REDACTED = "[redacted]";

/** Names whose value is secret when written `name=value` or `name: value`. */
const SECRET_NAME = "(?:api[_-]?key|apikey|access[_-]?key|secret(?:[_-]?key)?|token|passw(?:or)?d|pwd|auth(?:orization)?|signature|key)";

const PATTERNS: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  // Authorization headers and bare bearer tokens.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`],
  // sk-... style keys (sk-ant-..., sk-proj-...).
  [/\bsk-[A-Za-z0-9_-]{12,}/g, REDACTED],
  // GitHub, Slack and AWS key shapes, and JSON web tokens.
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // key=..., token: "...", password=..., in text, JSON and URLs. Keeps the name, blanks the value.
  [
    new RegExp(`(\\b[A-Za-z0-9_-]*${SECRET_NAME}[A-Za-z0-9_-]*["']?\\s*[=:]\\s*)(["']?)(?!Bearer\\s|\\[redacted\\])[^\\s"'&,;)}\\]]{6,}`, "gi"),
    (_all: string, head: string, quote: string) => `${head}${quote}${REDACTED}`,
  ],
];

/** `/Users/<name>`, `/home/<name>` and `C:\Users\<name>` (either slash) followed by a separator or the end. */
const HOME = /(?:[A-Za-z]:[\\/]Users[\\/]|\/Users\/|\/home\/)[^\\/\s"'`:;,)]+(?=[\\/]|$|[\s"'`:;,)])/g;

/** Text with secrets blanked and the home folder replaced by `~`. */
export function redactText(text: string): string {
  let out = text.replace(HOME, "~");
  for (const [re, to] of PATTERNS) out = out.replace(re, to as never);
  return out;
}

const SECRET_KEY = new RegExp(`^${SECRET_NAME}$|[_-]${SECRET_NAME}$`, "i");

/** A JSON-ish value with every string redacted and the values under secret-looking keys blanked. Depth and size are bounded. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return undefined;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactValue(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      out[k.slice(0, 80)] = SECRET_KEY.test(k) && v !== null && typeof v !== "boolean" ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return undefined;
}
