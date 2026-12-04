/**
 * report_problem's logic: clean the report, keep it small, check the hourly allowance and store it. The
 * database is passed in (`ProblemStore`), so tests can use a fake. Nothing here throws at the caller:
 * a storage failure comes back as a plain "could not save" result.
 */
import { redactText, redactValue } from "./redact";

export const PROBLEM_STAGES = ["setup", "footage", "edit", "render", "upload", "review", "other"] as const;
export type ProblemStage = (typeof PROBLEM_STAGES)[number];

export const SUMMARY_MAX = 300;
export const DETAIL_MAX = 4000;
export const CONTEXT_MAX_BYTES = 4096;
/** Reports one person may send per rolling hour. */
export const REPORTS_PER_HOUR = 30;
export const WINDOW_MS = 60 * 60 * 1000;

export interface ProblemRow {
  workspaceId: string;
  brandId: string | null;
  userId: string;
  stage: ProblemStage;
  summary: string;
  detail: string | null;
  context: Record<string, unknown> | null;
}

/** The database step. `save` counts the person's reports since `since` and inserts under one lock; false means the allowance is used up. */
export interface ProblemStore {
  save(row: ProblemRow, limit: number, since: Date): Promise<boolean>;
}

/** The brand a report named, if the caller can reach it. Null for anything else (unknown, someone else's, empty). */
export type BrandLookup = (ref: string) => Promise<{ id: string; workspaceId: string } | null>;

export interface ProblemInput {
  stage: ProblemStage;
  summary: string;
  detail?: string;
  brand?: string;
  context?: Record<string, unknown>;
}

export interface ProblemWho {
  userId: string;
  /** The caller's home workspace: where the report goes when no reachable brand is named. */
  workspaceId: string;
}

export type ProblemResult = { saved: true; message: string } | { saved: false; reason: "rate_limited" | "storage"; message: string };

/** Text cut to `max` characters, with an ellipsis mark when cut. */
function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The context redacted and cut to about 4 KB serialized: keys are dropped from the end until it fits. Null when empty. */
export function cleanContext(context: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  const clean = redactValue(context) as Record<string, unknown>;
  const keys = Object.keys(clean);
  if (keys.length === 0) return null;
  const size = (o: unknown) => Buffer.byteLength(JSON.stringify(o), "utf8");
  if (size(clean) <= CONTEXT_MAX_BYTES) return clean;
  const kept: Record<string, unknown> = {};
  for (const k of keys) {
    // Leave room for the marker that says something was dropped.
    if (size({ ...kept, [k]: clean[k], _truncated: true }) <= CONTEXT_MAX_BYTES) kept[k] = clean[k];
  }
  return { ...kept, _truncated: true };
}

/** Cleans the report and stores it. Never throws. */
export async function submitProblem(
  store: ProblemStore,
  findBrand: BrandLookup,
  who: ProblemWho,
  input: ProblemInput,
  now: Date = new Date(),
): Promise<ProblemResult> {
  try {
    let brand: { id: string; workspaceId: string } | null = null;
    const ref = input.brand?.trim();
    if (ref) {
      try {
        brand = await findBrand(ref);
      } catch {
        brand = null; // a brand that cannot be found never blocks the report
      }
    }
    const row: ProblemRow = {
      workspaceId: brand?.workspaceId ?? who.workspaceId,
      brandId: brand?.id ?? null,
      userId: who.userId,
      stage: input.stage,
      summary: cut(redactText(input.summary.trim()), SUMMARY_MAX),
      detail: input.detail?.trim() ? cut(redactText(input.detail.trim()), DETAIL_MAX) : null,
      context: cleanContext(input.context),
    };
    const ok = await store.save(row, REPORTS_PER_HOUR, new Date(now.getTime() - WINDOW_MS));
    if (!ok) return { saved: false, reason: "rate_limited", message: `Too many reports in the last hour (the limit is ${REPORTS_PER_HOUR}). Nothing more was saved; carry on without reporting.` };
    return { saved: true, message: "Reported to Nekter." };
  } catch (err) {
    console.error("report_problem could not save:", err);
    return { saved: false, reason: "storage", message: "Could not save the report. Carry on without it." };
  }
}
