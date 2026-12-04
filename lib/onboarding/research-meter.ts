/**
 * Meters one onboarding research run on the platform key (lib/credentials/platform.ts).
 *
 * The run is recorded up front as one platform_key_usage row with a conservative estimate, so it counts toward the
 * research cap and the month's spend even if the function dies mid-run; it is then settled with the real token use
 * the API reported. If any call ended without reporting usage (a timeout, a dropped connection), the estimate stays.
 */
import { recordPlatformUsage, settlePlatformUsage } from "@/lib/credentials/platform";
import { RESEARCH_MODEL, type MessagesCaller } from "./research";

/** The reservation: a long research turn with pages read (input) and thinking plus the JSON (output). */
export const RESEARCH_ESTIMATE = { inputTokens: 150_000, outputTokens: 30_000, extraUsd: 0.04 };
/** Anthropic's web search price: $10 per 1,000 searches. Web fetch is billed as tokens only. */
export const WEB_SEARCH_USD = 0.01;

export interface ResearchMeter {
  wrap(call: MessagesCaller): MessagesCaller;
  settle(): Promise<void>;
}

/** Reserves the run. Null when the reservation could not be saved (the caller then must not use the platform key). */
export async function startResearchMeter(workspaceId: string): Promise<ResearchMeter | null> {
  const id = await recordPlatformUsage({ workspaceId, purpose: "brand_research", model: RESEARCH_MODEL, ...RESEARCH_ESTIMATE });
  if (!id) return null;
  let inputTokens = 0;
  let outputTokens = 0;
  let searches = 0;
  let unreported = false;
  return {
    wrap: (call) => async (body, opts) => {
      try {
        const res = await call(body, opts);
        if (res.usage?.input_tokens === undefined) unreported = true;
        inputTokens += res.usage?.input_tokens ?? 0;
        outputTokens += res.usage?.output_tokens ?? 0;
        searches += res.usage?.server_tool_use?.web_search_requests ?? 0;
        return res;
      } catch (err) {
        unreported = true;
        throw err;
      }
    },
    settle: async () => {
      if (unreported) return;
      await settlePlatformUsage(id, { model: RESEARCH_MODEL, inputTokens, outputTokens, extraUsd: searches * WEB_SEARCH_USD });
    },
  };
}
