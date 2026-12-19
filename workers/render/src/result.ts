/** The result the runner concludes with: the container's answer cut down to the known fields and a link-free message. Pure. */
import { safeMessage, type AnyResult } from "./contract.ts";
import { cleanReport } from "./report.ts";
import { cleanPhases, cleanShotCounts } from "./shot-cache.ts";
import { cleanTranscriptSegments } from "./transcribe.ts";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function cleanResult(r: AnyResult): AnyResult {
  if (!r.ok) return { ok: false, error: safeMessage(String(r.error ?? "Rendering failed.")) || "Rendering failed." };
  if ("pictures" in r) {
    const pictures = Array.isArray(r.pictures) ? r.pictures.map((p) => ({ sizeBytes: Number(p?.sizeBytes), width: Number(p?.width), height: Number(p?.height), ...(p?.cropped === true ? { cropped: true } : {}), ...(p?.fitted === true ? { fitted: true } : {}) })) : [];
    return { ok: true, pictures, computeSeconds: Number(r.computeSeconds) };
  }
  // A transcribe result never carries the audio on: it is not stored or sent (src/index.ts hands it to Workers AI first).
  if ("hasAudio" in r) {
    return {
      ok: true, seconds: Number(r.seconds), hasAudio: r.hasAudio === true, meanDb: num(r.meanDb), maxDb: num(r.maxDb), computeSeconds: Number(r.computeSeconds),
      text: typeof r.text === "string" ? r.text : "", segments: cleanTranscriptSegments(r.segments),
    };
  }
  if ("graded" in r) {
    const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
    return { ok: true, graded: n(r.graded), cached: n(r.cached), failed: n(r.failed), computeSeconds: Number(r.computeSeconds) };
  }
  const report = cleanReport(r.report);
  const phases = cleanPhases(r.phases);
  const shots = cleanShotCounts(r.shots);
  return {
    ok: true, seconds: Number(r.seconds), sizeBytes: Number(r.sizeBytes), width: Number(r.width), height: Number(r.height), computeSeconds: Number(r.computeSeconds),
    text: r.text === true, voice: r.voice === true, captions: r.captions === true,
    textSizePct: num(r.textSizePct),
    textColor: typeof r.textColor === "string" && /^#[0-9A-F]{6}$/.test(r.textColor) ? r.textColor : null,
    textWidthPct: num(r.textWidthPct),
    captionsWidthPct: num(r.captionsWidthPct),
    // Only what the job used: a result without them stays exactly as it was.
    ...(num(r.bedSizeBytes) !== null ? { bedSizeBytes: r.bedSizeBytes } : {}),
    ...(r.luts === true ? { luts: true } : {}),
    ...(report ? { report } : {}),
    ...(phases ? { phases } : {}),
    ...(shots ? { shots } : {}),
  };
}
