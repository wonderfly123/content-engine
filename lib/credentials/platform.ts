/**
 * The shared ("platform") Anthropic key. A workspace with no working key of its own has a few small AI jobs
 * (COVERED_PURPOSES) run on it, so a new user is never asked for a key just to get their assets tagged and their brand
 * drafted. Where the shared key comes from (`sharedKeyMode`):
 *
 *   "env"        PLATFORM_ANTHROPIC_KEY is set and non-empty: that is the shared key. It belongs to no organization,
 *                so no organization is special: every organization's covered use is recorded and capped the same way.
 *   "workspace"  Otherwise, PLATFORM_KEY_WORKSPACE_ID is a uuid: the Anthropic credential stored for that one
 *                workspace is the shared key, and that workspace's own use is never recorded (behaviour before the env key).
 *   "off"        Neither: every workspace needs its own key.
 *
 * Limits, per workspace: PLATFORM_KEY_MONTHLY_USD (default 5) of recorded spend per calendar month (UTC), and
 * RESEARCH_RUN_CAP onboarding research runs ever. Spend is recorded in platform_key_usage by the caller after each
 * call (recordPlatformUsage); when a workspace is over, the resolver answers null and the feature behaves as it does
 * with no key.
 *
 * Server use only. The env key is read here and handed only to the caller that makes the AI call; it is never logged,
 * written to the database or returned to a browser. `platformCovers` answers only a yes or no about the caller's own
 * workspace, and `sharedKeyMode` names the mode, never the key.
 */
import { and, count, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { priceOf } from "@/lib/assets/tagging";
import { getCredentialState } from "./store";

export const KEY_PURPOSES = [
  "asset_tagging",
  "event_name",
  "conversation_naming",
  "brand_research",
  "editor",
  "style_learning",
  "campaign_brainstorm",
  "briefs",
  "drafts",
  "voice_script",
] as const;
export type KeyPurpose = (typeof KEY_PURPOSES)[number];

/** The only purposes the platform key may pay for. */
export const COVERED_PURPOSES: readonly KeyPurpose[] = ["asset_tagging", "event_name", "conversation_naming", "brand_research"];

export const RESEARCH_RUN_CAP = 3;
export const DEFAULT_MONTHLY_USD = 5;

export interface ResolvedKey {
  key: string;
  paidBy: "workspace" | "platform";
}

/** The environment the settings are read from (process.env by default; tests pass their own). */
export type Env = Record<string, string | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The platform workspace's id, or null when the feature is off (unset or not a uuid). */
export function platformWorkspaceId(env: Env = process.env): string | null {
  const id = env.PLATFORM_KEY_WORKSPACE_ID?.trim();
  return id && UUID.test(id) ? id.toLowerCase() : null;
}

export type SharedKeyMode = "env" | "workspace" | "off";

/** The shared key held in the environment, or null when PLATFORM_ANTHROPIC_KEY is unset or blank. Not exported: only `sharedKeyState` hands it on. */
function envSharedKey(env: Env): string | null {
  const key = env.PLATFORM_ANTHROPIC_KEY?.trim();
  return key ? key : null;
}

/** Which shared-key mode is active. Says nothing about the key itself. */
export function sharedKeyMode(env: Env = process.env): SharedKeyMode {
  if (envSharedKey(env)) return "env";
  return platformWorkspaceId(env) ? "workspace" : "off";
}

/** The shared key and whether it is known to be failing, or null when there is none. The caller must not log or return `secret`. */
async function sharedKeyState(env: Env, forWorkspaceId: string): Promise<{ secret: string; failing: boolean } | null> {
  const fromEnv = envSharedKey(env);
  if (fromEnv) return { secret: fromEnv, failing: false };
  const holder = platformWorkspaceId(env);
  // The workspace that holds the key never runs on it as the shared key (it uses its own, as before).
  if (!holder || holder === forWorkspaceId.toLowerCase()) return null;
  return getCredentialState(holder, "anthropic");
}

/** The monthly allowance in US dollars; a missing, negative or unreadable value is the default. */
export function monthlyAllowanceUsd(env: Env = process.env): number {
  const raw = env.PLATFORM_KEY_MONTHLY_USD?.trim();
  if (!raw) return DEFAULT_MONTHLY_USD;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MONTHLY_USD;
}

export const isCovered = (purpose: KeyPurpose): boolean => COVERED_PURPOSES.includes(purpose);

/** The first instant of the current calendar month, UTC. */
export function monthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Recorded platform-key spend for a workspace this calendar month, in US dollars. */
export async function monthSpendUsd(workspaceId: string, now: Date = new Date()): Promise<number> {
  const t = schema.platformKeyUsage;
  const [row] = await db
    .select({ total: sql<string | null>`coalesce(sum(${t.costUsd}), 0)` })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), gte(t.createdAt, monthStart(now))));
  return Number(row?.total ?? 0);
}

/** Onboarding research runs a workspace has had on the platform key, ever. */
export async function researchRuns(workspaceId: string): Promise<number> {
  const t = schema.platformKeyUsage;
  const [row] = await db
    .select({ n: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.purpose, "brand_research")));
  return Number(row?.n ?? 0);
}

/** Whether this workspace may still spend on the platform key for `purpose` (allowlist, month, research cap). */
export async function underAllowance(workspaceId: string, purpose: KeyPurpose, env: Env = process.env): Promise<boolean> {
  if (!isCovered(purpose)) return false;
  if ((await monthSpendUsd(workspaceId)) >= monthlyAllowanceUsd(env)) return false;
  if (purpose === "brand_research" && (await researchRuns(workspaceId)) >= RESEARCH_RUN_CAP) return false;
  return true;
}

/**
 * The Anthropic key to use for `purpose`. The workspace's own key when it has a working one. Otherwise, for a covered
 * purpose only, the platform key while the workspace is under its allowance. Otherwise the workspace's own key even
 * when marked failing (the same as before this existed), or null.
 */
export async function anthropicKeyFor(workspaceId: string, purpose: KeyPurpose, env: Env = process.env): Promise<ResolvedKey | null> {
  const own = await getCredentialState(workspaceId, "anthropic");
  if (own && !own.failing) return { key: own.secret, paidBy: "workspace" };
  const fallback: ResolvedKey | null = own ? { key: own.secret, paidBy: "workspace" } : null;

  if (!isCovered(purpose)) return fallback;
  if (!(await underAllowance(workspaceId, purpose, env))) return fallback;
  const shared = await sharedKeyState(env, workspaceId);
  if (!shared || shared.failing) return fallback;
  return { key: shared.secret, paidBy: "platform" };
}

/**
 * Yes or no: would the platform key pay for `purpose` for this workspace right now (it has no working key of its own,
 * the feature is on and the workspace is under its allowance). Says nothing about the platform key's own health.
 */
export async function platformCovers(workspaceId: string, purpose: KeyPurpose, env: Env = process.env): Promise<boolean> {
  if (!isCovered(purpose)) return false;
  const own = await getCredentialState(workspaceId, "anthropic");
  if (own && !own.failing) return false;
  if (!(await sharedKeyState(env, workspaceId))) return false;
  return underAllowance(workspaceId, purpose, env);
}

export interface PlatformUsage {
  workspaceId: string;
  purpose: KeyPurpose;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Extra cost beyond tokens (web searches), in US dollars. */
  extraUsd?: number;
}

/** Token cost at list price (lib/assets/tagging.ts priceOf), plus any extra. */
export function usageCostUsd(u: Pick<PlatformUsage, "model" | "inputTokens" | "outputTokens" | "extraUsd">): number {
  const p = priceOf(u.model);
  return (u.inputTokens * p.input + u.outputTokens * p.output) / 1_000_000 + (u.extraUsd ?? 0);
}

/** Records one platform-key spend. Returns the row id, or null when it could not be saved. Never throws. */
export async function recordPlatformUsage(u: PlatformUsage): Promise<string | null> {
  try {
    const [row] = await db
      .insert(schema.platformKeyUsage)
      .values({
        workspaceId: u.workspaceId,
        purpose: u.purpose,
        model: u.model,
        inputTokens: Math.max(0, Math.round(u.inputTokens)),
        outputTokens: Math.max(0, Math.round(u.outputTokens)),
        costUsd: usageCostUsd(u).toFixed(6),
      })
      .returning({ id: schema.platformKeyUsage.id });
    return row?.id ?? null;
  } catch (err) {
    console.warn(`[platform-key] could not record usage for workspace ${u.workspaceId}: ${(err as Error).name}`);
    return null;
  }
}

/** Replaces a recorded row's numbers (a research run reserved up front, settled with its real usage). Never throws. */
export async function settlePlatformUsage(id: string, u: Omit<PlatformUsage, "workspaceId" | "purpose">): Promise<void> {
  try {
    await db
      .update(schema.platformKeyUsage)
      .set({
        model: u.model,
        inputTokens: Math.max(0, Math.round(u.inputTokens)),
        outputTokens: Math.max(0, Math.round(u.outputTokens)),
        costUsd: usageCostUsd(u).toFixed(6),
      })
      .where(eq(schema.platformKeyUsage.id, id));
  } catch (err) {
    console.warn(`[platform-key] could not settle usage ${id}: ${(err as Error).name}`);
  }
}

/** Records usage only when the platform paid; a workspace's own key is its own business. */
export async function recordIfPlatform(resolved: ResolvedKey | null, u: PlatformUsage): Promise<void> {
  if (resolved?.paidBy === "platform") await recordPlatformUsage(u);
}
