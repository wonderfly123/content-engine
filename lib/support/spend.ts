/**
 * Nekter Support > Spend: what each organization and each service cost in a month. Server use only; every figure is a
 * US dollar amount rounded to cents, and every month is a UTC calendar month written "YYYY-MM".
 *
 *   organizationSpend(month)  one row per organization: AI spend on Nekter's shared key (platform_key_usage, summed for
 *                             the month), storage used now priced per GB, and cloud editor cost (editor_jobs.cost_usd,
 *                             which the editor worker measures, summed over jobs created in the month).
 *   serviceSpend(month)       one row per service. Anthropic (shared key) and Cloudflare R2 are computed from the same
 *                             figures and are "measured"; the others are typed in by Nekter Support (service_costs) and
 *                             are "entered".
 *
 * "Measured" is the app's own count (its recorded token costs and the bytes it stored), not the provider's bill.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageBytesByWorkspace } from "@/lib/limits/storage";

/**
 * Cloudflare R2 standard storage, US dollars per GB per month. This is R2's list price (checked against Cloudflare's
 * price list when it was written); check it against the current price list before relying on it. A GB here is 1024^3
 * bytes, as in the storage allowance. R2's free tier and operation charges are not modelled.
 */
export const R2_USD_PER_GB_MONTH = 0.015;

const BYTES_PER_GB = 1024 ** 3;

/** The services on the "By service" table, in the order shown. */
export const SERVICES = ["Anthropic (shared key)", "Cloudflare R2", "Supabase", "Vercel", "Editor compute", "Voyage", "Resend", "Music"] as const;
export type ServiceName = (typeof SERVICES)[number];
export type SpendSource = "measured" | "entered";

/** The services computed from the app's own records; the rest are entered by hand. */
export const MEASURED_SERVICES: readonly ServiceName[] = ["Anthropic (shared key)", "Cloudflare R2"];
export const isEnterableService = (s: string): boolean => (SERVICES as readonly string[]).includes(s) && !(MEASURED_SERVICES as readonly string[]).includes(s);

/** Rounds to cents (half up on the decimal figure, so 1.005 gives 1.01). */
export function roundCents(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Number(`${Math.round(Number(`${n.toFixed(6)}e2`))}e-2`);
}

/** The month as "YYYY-MM" when it is one (years 2020 to 2100), else null. */
export function parseMonth(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  return year >= 2020 && year <= 2100 ? value : null;
}

/** The current month in UTC. */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface MonthRange {
  month: string;
  /** First instant of the month, UTC (inclusive). */
  start: Date;
  /** First instant of the next month, UTC (exclusive). */
  end: Date;
  /** The first day as a date string, the key in service_costs. */
  firstDay: string;
}

export function monthRange(month: string): MonthRange {
  const ok = parseMonth(month);
  if (!ok) throw new Error("The month must look like 2026-12.");
  const [y, m] = ok.split("-").map(Number);
  return { month: ok, start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)), firstDay: `${ok}-01` };
}

export interface OrganizationSpendRow {
  workspaceId: string;
  name: string;
  /** Spend on Nekter's shared key this month. */
  aiUsd: number;
  aiCalls: number;
  /** Bytes stored now. */
  storageBytes: number;
  storageGb: number;
  /** What that storage costs for a month at R2_USD_PER_GB_MONTH. */
  storageUsd: number;
  /** Cloud editor jobs created this month, at the cost the editor worker measured. */
  editorUsd: number;
  totalUsd: number;
}

export interface OrganizationSpend {
  month: string;
  /** Highest total first. */
  rows: OrganizationSpendRow[];
  totals: { aiUsd: number; aiCalls: number; storageBytes: number; storageGb: number; storageUsd: number; editorUsd: number; totalUsd: number };
}

const sumOf = (rows: readonly number[]): number => rows.reduce((a, b) => a + b, 0);

/** One row per organization for the month, highest total first (ties by name), and the totals row. */
export async function organizationSpend(monthInput: string): Promise<OrganizationSpend> {
  const { month, start, end } = monthRange(monthInput);
  const orgs = await db.select({ id: schema.workspaces.id, name: schema.workspaces.name }).from(schema.workspaces);
  const aiRows = await db
    .select({
      workspaceId: schema.platformKeyUsage.workspaceId,
      usd: sql<string>`coalesce(sum(${schema.platformKeyUsage.costUsd}), 0)`,
      calls: sql<number>`count(*)::int`,
    })
    .from(schema.platformKeyUsage)
    .where(and(gte(schema.platformKeyUsage.createdAt, start), lt(schema.platformKeyUsage.createdAt, end)))
    .groupBy(schema.platformKeyUsage.workspaceId);
  const editorRows = await db
    .select({ workspaceId: schema.editorJobs.workspaceId, usd: sql<string>`coalesce(sum(${schema.editorJobs.costUsd}), 0)` })
    .from(schema.editorJobs)
    .where(and(gte(schema.editorJobs.createdAt, start), lt(schema.editorJobs.createdAt, end)))
    .groupBy(schema.editorJobs.workspaceId);
  const storage = await storageBytesByWorkspace();

  const rows = orgs
    .map((o): OrganizationSpendRow => {
      const ai = aiRows.find((r) => r.workspaceId === o.id);
      const storageBytes = storage.get(o.id) ?? 0;
      const storageGb = storageBytes / BYTES_PER_GB;
      const aiUsd = roundCents(Number(ai?.usd ?? 0));
      const storageUsd = roundCents(storageGb * R2_USD_PER_GB_MONTH);
      const editorUsd = roundCents(Number(editorRows.find((r) => r.workspaceId === o.id)?.usd ?? 0));
      return { workspaceId: o.id, name: o.name, aiUsd, aiCalls: Number(ai?.calls ?? 0), storageBytes, storageGb, storageUsd, editorUsd, totalUsd: roundCents(aiUsd + storageUsd + editorUsd) };
    })
    .sort((a, b) => b.totalUsd - a.totalUsd || a.name.localeCompare(b.name));

  const storageBytes = sumOf(rows.map((r) => r.storageBytes));
  return {
    month,
    rows,
    totals: {
      aiUsd: roundCents(sumOf(rows.map((r) => r.aiUsd))),
      aiCalls: sumOf(rows.map((r) => r.aiCalls)),
      storageBytes,
      storageGb: storageBytes / BYTES_PER_GB,
      storageUsd: roundCents(sumOf(rows.map((r) => r.storageUsd))),
      editorUsd: roundCents(sumOf(rows.map((r) => r.editorUsd))),
      totalUsd: roundCents(sumOf(rows.map((r) => r.totalUsd))),
    },
  };
}

export interface ServiceSpendRow {
  service: ServiceName;
  source: SpendSource;
  /** Null for an entered service nobody has typed a figure for in this month. */
  amountUsd: number | null;
  note: string | null;
}

export interface ServiceSpend {
  month: string;
  rows: ServiceSpendRow[];
  /** Sum of the figures that exist. */
  totalUsd: number;
}

/** The eight services for the month. Pass `organizations` when the caller already has them, to skip a second pass. */
export async function serviceSpend(monthInput: string, organizations?: OrganizationSpend): Promise<ServiceSpend> {
  const { month, firstDay } = monthRange(monthInput);
  const orgs = organizations && organizations.month === month ? organizations : await organizationSpend(month);
  const entered = await db.select().from(schema.serviceCosts).where(eq(schema.serviceCosts.month, firstDay));
  const rows = SERVICES.map((service): ServiceSpendRow => {
    if (service === "Anthropic (shared key)") return { service, source: "measured", amountUsd: orgs.totals.aiUsd, note: null };
    if (service === "Cloudflare R2") return { service, source: "measured", amountUsd: orgs.totals.storageUsd, note: null };
    const saved = entered.find((e) => e.service === service);
    return { service, source: "entered", amountUsd: saved ? roundCents(Number(saved.amountUsd)) : null, note: saved?.note ?? null };
  });
  return { month, rows, totalUsd: roundCents(sumOf(rows.map((r) => r.amountUsd ?? 0))) };
}

/** Saves what an entered service cost in a month (replacing any earlier figure). Throws on a measured or unknown service, a bad month or a bad amount. */
export async function saveServiceCost(monthInput: string, service: string, amountUsd: number, note: string | null): Promise<void> {
  const { firstDay } = monthRange(monthInput);
  if (!isEnterableService(service)) throw new Error("That service is not entered by hand.");
  if (!Number.isFinite(amountUsd) || amountUsd < 0 || amountUsd > 10_000_000) throw new Error("The amount must be a number of dollars, zero or more.");
  const cleanNote = note?.trim() ? note.trim().slice(0, 500) : null;
  const amount = roundCents(amountUsd).toFixed(2);
  await db
    .insert(schema.serviceCosts)
    .values({ month: firstDay, service, amountUsd: amount, source: "entered", note: cleanNote })
    .onConflictDoUpdate({ target: [schema.serviceCosts.month, schema.serviceCosts.service], set: { amountUsd: amount, note: cleanNote, source: "entered", updatedAt: new Date() } });
}
