/**
 * Ads tools (read only): the Ads page's topline numbers with a daily trend, and the campaign table.
 * They use the same lib/ads/queries.ts functions as app/api/ads/**. Only totals and campaign
 * names/status/budgets go out; no account ids, tokens or raw Meta responses.
 */
import { z } from "zod";
import { AGG_WINDOW_DAYS, clampDays, loadAdCampaigns, loadAdsSummary } from "@/lib/ads/queries";
import { defineTool } from "../registry";
import { MAX_PAGE } from "./helpers";

export const getAdsSummary = defineTool({
  name: "get_ads_summary",
  title: "Ads summary",
  description:
    "Paid ads topline for one brand over the last N days (spend, impressions, clicks, CTR as a 0-1 fraction, cost per click) plus one row per day. Use it to answer how the ads are doing.",
  feature: "ads",
  mode: "read",
  brandScoped: true,
  input: {
    days: z.number().int().min(7).max(90).optional().describe("Trailing window in days: 7 to 90 (default 30)."),
  },
  handler: async (args, ctx) => {
    const days = clampDays(args.days);
    const summary = await loadAdsSummary(ctx.brand!.id, days);
    return { brand: ctx.brand!.slug, days, ...summary };
  },
});

export const listAdCampaigns = defineTool({
  name: "list_ad_campaigns",
  title: "Ad campaigns",
  description: `The brand's ad campaigns with status, objective, budgets and the last ${AGG_WINDOW_DAYS} days of spend, impressions, clicks, CTR and cost per click, highest spend first.`,
  feature: "ads",
  mode: "read",
  brandScoped: true,
  input: {
    limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many campaigns (default 20, at most ${MAX_PAGE}).`),
    offset: z.number().int().min(0).max(100_000).optional().describe("How many to skip, for the next page."),
  },
  handler: async (args, ctx) => {
    const limit = Math.min(MAX_PAGE, Math.max(1, args.limit ?? 20));
    const offset = Math.max(0, args.offset ?? 0);
    const all = await loadAdCampaigns(ctx.brand!.id);
    return {
      brand: ctx.brand!.slug,
      windowDays: AGG_WINDOW_DAYS,
      total: all.length,
      campaigns: all.slice(offset, offset + limit),
      offset,
      limit,
      hasMore: all.length > offset + limit,
    };
  },
});

export const adsTools = [getAdsSummary, listAdCampaigns];
