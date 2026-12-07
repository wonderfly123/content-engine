/**
 * The sidecar the library-copy batch writes next to each copy (`<dir>/copies/<asset id>.json`, scripts/library-copy):
 * the source's facts, the decision, the copy's size and its checks. Pure: parses what was read, never trusts it further
 * than the checks in ./plan.ts allow.
 *
 * Fields read (anything else is ignored):
 *   decision                  "copy made", "copy made (first N s only)", "keep as is" or "failed"
 *   settings.max_seconds      set when only the first N seconds were encoded (such a copy is never used)
 *   source.size_bytes         the original's size when the copy was made (required)
 *   source.duration, .fps     the original's length (seconds) and frame rate (required for a copy)
 *   source.width, .height     the original's displayed size
 *   output_bytes              the copy's size as the batch wrote it
 *   checks.all_ok             the batch's own checks (duration, frame rate, audio, upright, colour, metadata, black/freeze, picture)
 *   asset_id | assetId | source.asset_id      optional: the asset the copy is for (must equal the file name when given)
 *   source_key | source.key | source.storage_key  optional: the original's R2 key (must equal the asset's when given)
 *   source_md5 | source.md5   optional: the original's MD5 (must equal the asset's content_md5 when both exist)
 */

export type Decision = "copy" | "partial" | "keep" | "failed" | "unknown";

export interface Sidecar {
  assetId: string | null;
  decision: Decision;
  decisionText: string;
  source: {
    sizeBytes: number;
    durationSec: number | null;
    fps: number | null;
    width: number | null;
    height: number | null;
    key: string | null;
    md5: string | null;
  };
  outputBytes: number | null;
  /** null when the sidecar carries no checks. */
  checksOk: boolean | null;
  /** The names of the checks that did not pass (`*_ok` false). */
  failedChecks: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function decisionOf(text: string, maxSeconds: unknown): Decision {
  const t = text.toLowerCase();
  if (t === "keep as is") return "keep";
  if (t === "failed") return "failed";
  if (t.startsWith("copy made")) return t.includes("first") || (num(maxSeconds) ?? 0) > 0 ? "partial" : "copy";
  return "unknown";
}

export function parseSidecar(raw: unknown): { ok: true; sidecar: Sidecar } | { ok: false; error: string } {
  if (!isObj(raw)) return { ok: false, error: "the sidecar is not a JSON object" };
  const source = isObj(raw.source) ? raw.source : null;
  if (!source) return { ok: false, error: "the sidecar has no source facts" };
  const sizeBytes = num(source.size_bytes);
  if (sizeBytes === null || sizeBytes <= 0) return { ok: false, error: "the sidecar has no source size" };
  const decisionText = str(raw.decision) ?? "";
  const settings = isObj(raw.settings) ? raw.settings : {};
  const checks = isObj(raw.checks) ? raw.checks : null;
  const failedChecks = checks ? Object.entries(checks).filter(([k, v]) => k.endsWith("_ok") && k !== "all_ok" && v !== true).map(([k]) => k) : [];
  const md5 = (str(raw.source_md5) ?? str(source.md5))?.toLowerCase() ?? null;
  return {
    ok: true,
    sidecar: {
      assetId: (str(raw.asset_id) ?? str(raw.assetId) ?? str(source.asset_id))?.toLowerCase() ?? null,
      decision: decisionOf(decisionText, settings.max_seconds),
      decisionText,
      source: {
        sizeBytes,
        durationSec: num(source.duration),
        fps: num(source.fps),
        width: num(source.width),
        height: num(source.height),
        key: str(raw.source_key) ?? str(source.key) ?? str(source.storage_key),
        md5: md5 && /^[0-9a-f]{32}$/.test(md5) ? md5 : null,
      },
      outputBytes: num(raw.output_bytes),
      checksOk: checks ? checks.all_ok === true && failedChecks.length === 0 : null,
      failedChecks,
    },
  };
}
