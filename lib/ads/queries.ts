/**
 * The Ads page's database reads, shared by app/api/ads/** and the connector's ad tools. Callers check
 * that the person may see the brand first; these functions only read `ad_insights` and `ad_campaigns`
 * for the brand they are given. Blended CTR and CPC are computed from summed totals (clicks over
 * impressions, spend over clicks), never by averaging per-row ratios.
 */
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** The window the campaign table sums over. */
export const AGG_WINDOW_DAYS = 30;

export interface AdsDailyPoint {
  day: string;
  spend: number;
  impressions: number;
  clicks: number;
}

export interface AdsSummary {
  topline: {
    spend: number;
    impressions: number;
    clicks: number;
    /** Fraction (0-1); multiply by 100 for display. */
    ctr: number;
    /** Dollars per click. */
    cpc: number;
  };
  daily: AdsDailyPoint[];
}

export interface AdCampaignRow {
  id: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  objective: string | null;
  /** Major currency units (dollars), normalized at ingest. */
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  spend: number;
  impressions: number;
  clicks: number;
  /** Fraction (0-1); multiply by 100 for display. */
  ctr: number;
  /** Dollars per click. */
  cpc: number;
}

/** Drizzle numeric / bigint aggregates come back as strings; parse safely. */
function num(v: string | number | null | undefined): number {
  if (v == null) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** numeric columns (budgets) come back as strings; null stays null. */
function numOrNull(v: string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** A days value cut to the 7 to 90 the Ads page allows; anything that is not a number is 30. */
export function clampDays(raw: string | number | null | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 30;
  return Math.min(90, Math.max(7, Math.trunc(n)));
}

function sinceDay(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Topline totals and one row per day over the trailing `days` (already clamped by the caller). */
export async function loadAdsSummary(brandId: string, days: number): Promise<AdsSummary> {
  const since = sinceDay(days);
  const rows = await db
    .select({
      day: schema.adInsights.day,
      spend: sql<string | null>`sum(${schema.adInsights.spend})`,
      impressions: sql<string | null>`sum(${schema.adInsights.impressions})`,
      clicks: sql<string | null>`sum(${schema.adInsights.clicks})`,
    })
    .from(schema.adInsights)
    .where(and(eq(schema.adInsights.brandId, brandId), gte(schema.adInsights.day, since)))
    .groupBy(schema.adInsights.day)
    .orderBy(asc(schema.adInsights.day));

  const daily = rows.map((r) => ({
    day: r.day,
    spend: num(r.spend),
    impressions: num(r.impressions),
    clicks: num(r.clicks),
  }));

  const spend = daily.reduce((a, d) => a + d.spend, 0);
  const impressions = daily.reduce((a, d) => a + d.impressions, 0);
  const clicks = daily.reduce((a, d) => a + d.clicks, 0);

  return {
    topline: {
      spend,
      impressions,
      clicks,
      ctr: impressions > 0 ? clicks / impressions : 0,
      cpc: clicks > 0 ? spend / clicks : 0,
    },
    daily,
  };
}

/** Every campaign of the brand with its trailing-30-day totals, highest spend first. */
export async function loadAdCampaigns(brandId: string): Promise<AdCampaignRow[]> {
  const since = sinceDay(AGG_WINDOW_DAYS);
  const [campaigns, aggs] = await Promise.all([
    db
      .select({
        id: schema.adCampaigns.id,
        name: schema.adCampaigns.name,
        status: schema.adCampaigns.status,
        effectiveStatus: schema.adCampaigns.effectiveStatus,
        objective: schema.adCampaigns.objective,
        dailyBudget: schema.adCampaigns.dailyBudget,
        lifetimeBudget: schema.adCampaigns.lifetimeBudget,
      })
      .from(schema.adCampaigns)
      .where(eq(schema.adCampaigns.brandId, brandId)),
    db
      .select({
        campaignId: schema.adInsights.campaignId,
        spend: sql<string | null>`sum(${schema.adInsights.spend})`,
        impressions: sql<string | null>`sum(${schema.adInsights.impressions})`,
        clicks: sql<string | null>`sum(${schema.adInsights.clicks})`,
      })
      .from(schema.adInsights)
      .where(and(eq(schema.adInsights.brandId, brandId), gte(schema.adInsights.day, since)))
      .groupBy(schema.adInsights.campaignId),
  ]);

  const aggByCampaign = new Map(
    aggs.map((a) => [a.campaignId, { spend: num(a.spend), impressions: num(a.impressions), clicks: num(a.clicks) }]),
  );

  return campaigns
    .map((c) => {
      const agg = aggByCampaign.get(c.id) ?? { spend: 0, impressions: 0, clicks: 0 };
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        effectiveStatus: c.effectiveStatus,
        objective: c.objective,
        dailyBudget: numOrNull(c.dailyBudget),
        lifetimeBudget: numOrNull(c.lifetimeBudget),
        spend: agg.spend,
        impressions: agg.impressions,
        clicks: agg.clicks,
        ctr: agg.impressions > 0 ? agg.clicks / agg.impressions : 0,
        cpc: agg.clicks > 0 ? agg.spend / agg.clicks : 0,
      };
    })
    .sort((a, b) => b.spend - a.spend);
}
