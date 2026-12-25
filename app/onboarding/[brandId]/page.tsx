import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { tryBrand } from "@/lib/auth/workspace";
import { db } from "@/lib/db";
import { brands } from "@/lib/db/schema";
import { metaScopesForWorkspace } from "@/lib/connections/meta-scopes-workspace";
import { connectionsForCaller } from "@/lib/credentials/view";
import { platformCovers } from "@/lib/credentials/platform";
import { listCredentials } from "@/lib/credentials/store";
import { FLOW_STEP_COUNT, flowStateOf, resumeStep, skipConnectStep } from "@/lib/onboarding/flow";
import { hasInstagramConnection } from "@/lib/onboarding/instagram-captions";
import { reviewInitial } from "@/lib/onboarding/review-initial";
import { StepIndicator } from "@/components/onboarding/step-indicator";
import { ConnectClaude } from "./steps/connect-claude";
import { AboutForm } from "./steps/about-form";
import { ResearchProgress } from "./steps/research-progress";
import { ReviewForm } from "./steps/review-form";
import { Extras } from "./steps/extras";
import { Done } from "./steps/done";
import { SITE } from "@/lib/site";
import { createSkillToken, SKILL_PAGE_LINK_TTL_MS } from "@/lib/mcp/skill-token";

export const dynamic = "force-dynamic";

/** Row shape used by the Settings tabs that reuse the older step components. */
export type Brand = typeof brands.$inferSelect;

interface PageProps {
  params: Promise<{ brandId: string }>;
  searchParams: Promise<{ step?: string; connected?: string }>;
}

/** Steps 2 to 7 of the onboarding flow for one draft brand (step 1 is /onboarding). */
export default async function OnboardingStepPage({ params, searchParams }: PageProps) {
  const { brandId } = await params;
  const { step: stepParam, connected } = await searchParams;

  // Someone else's brand answers 404, the same as one that does not exist.
  const access = await tryBrand(brandId);
  if (!access) notFound();
  const [brand] = await db.select().from(brands).where(eq(brands.id, access.brandId));
  if (!brand) notFound();

  const state = flowStateOf(brand.settingsJson);
  const connections = await connectionsForCaller();
  const anthropic = connections?.items.find((i) => i.provider === "anthropic");
  const keyWorks = Boolean(anthropic?.connected && anthropic.status === "ok");
  // With no working key of their own, Nekter's platform key may run the research (lib/credentials/platform.ts).
  const platformCoversResearch = keyWorks ? false : await platformCovers(access.workspaceId, "brand_research").catch(() => false);
  const skipConnect = skipConnectStep({ keyWorks, platformCoversResearch });

  // How far they have got; a step further on than that cannot be opened by changing the address.
  let reached = resumeStep(state);
  if (reached === 2 && skipConnect) reached = 3;
  const requested = Number.parseInt(stepParam ?? "", 10);
  let step = Number.isInteger(requested) ? Math.min(Math.max(requested, 2), reached) : reached;

  if (brand.status === "active") {
    if (requested !== 7) redirect(`/dashboard?brand=${brand.slug}`);
    step = 7;
  } else if (step === 7) {
    step = 6;
  }
  if (step === 2 && skipConnect) step = 3;
  if (step === 4 && !state.about?.summary) step = 3;
  if (step === 5 && !state.draft) step = 4;
  if (Number.isInteger(requested) && requested !== step) redirect(`/onboarding/${brand.id}?step=${step}`);

  // The one-day skill download link for the Claude setup message, made here because the token code is server-only.
  // access.user.userId is the same id the MCP tools see (both come from getAccess()).
  let skillUrl: string | null = null;
  if (step === 7) {
    try {
      const { token } = createSkillToken(access.user.userId, Date.now(), undefined, SKILL_PAGE_LINK_TTL_MS);
      skillUrl = `https://${SITE.appHost}/api/mcp/skill?token=${token}`;
    } catch {
      // TOKEN_ENCRYPTION_KEY is not set: the message falls back to get_editor_setup.
    }
  }

  const instagramConnected = step === 3 || step === 6 ? await hasInstagramConnection(brand.id) : false;

  // Statuses only, never the key. The same test the editor's brief uses (lib/mcp/edit-brief.ts).
  const epidemic = step === 6 ? (await listCredentials(access.workspaceId).catch(() => [])).find((c) => c.provider === "epidemic_sound") : undefined;
  const epidemicConnected = Boolean(epidemic?.connected && epidemic.status !== "failing");

  return (
    <div className="space-y-6">
      <StepIndicator current={Math.min(step, FLOW_STEP_COUNT)} hidden={skipConnect && step !== 2 ? [2] : []} />
      {step === 2 && connections && <ConnectClaude connections={connections} />}
      {step === 3 && (
        <AboutForm
          brandId={brand.id}
          instagramConnected={instagramConnected}
          initial={{
            websiteUrl: brand.websiteUrl ?? "",
            instagramHandle: state.about?.instagramHandle ?? "",
            summary: state.about?.summary ?? brand.description,
            captions: state.about?.captions ?? [],
          }}
        />
      )}
      {step === 4 && <ResearchProgress brandId={brand.id} hasWebsite={Boolean(brand.websiteUrl)} />}
      {step === 5 && (
        <ReviewForm brandId={brand.id} initial={reviewInitial(brand)} note={state.draft?.note} sourceCount={state.draft?.sources.length ?? 0} />
      )}
      {step === 6 && (
        <Extras
          brandId={brand.id}
          instagramConnected={instagramConnected}
          epidemicConnected={epidemicConnected}
          justConnected={connected === "1"}
          appId={process.env.NEXT_PUBLIC_META_APP_ID}
          redirectUri={process.env.NEXT_PUBLIC_META_OAUTH_REDIRECT_URI}
          scopes={metaScopesForWorkspace(brand.workspaceId)}
        />
      )}
      {step === 7 && (
        <Done
          brand={{ id: brand.id, name: brand.name, slug: brand.slug }}
          appHost={SITE.appHost}
          skillUrl={skillUrl}
          videoUrl={process.env.NEXT_PUBLIC_SETUP_VIDEO_URL}
        />
      )}
    </div>
  );
}
