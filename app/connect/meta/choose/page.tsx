import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { MetaPageChoices } from "@/components/onboarding/meta-page-choices";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { atLeast } from "@/lib/auth/roles";
import { tryBrand } from "@/lib/auth/workspace";
import { socialAccountsPath } from "@/lib/connections/meta-messages";
import { decodePageChoices, META_CHOICES_COOKIE } from "@/lib/connections/meta-page-choices";
import { metaScopesForWorkspace } from "@/lib/connections/meta-scopes-workspace";

export const metadata = { title: "Choose a Facebook Page · Nekter" };
export const dynamic = "force-dynamic";

/** Where the Meta OAuth callback sends a person whose Facebook account manages several Pages. */
export default async function ChooseMetaPage({ searchParams }: { searchParams: Promise<{ brandId?: string }> }) {
  const { brandId } = await searchParams;
  // Connecting a social account is a brand admin's, as in the callback.
  const access = await tryBrand(brandId);
  if (!access || !atLeast(access.role, "brand_admin")) notFound();

  const choices = decodePageChoices((await cookies()).get(META_CHOICES_COOKIE)?.value, access.brandId);
  if (!choices) redirect(socialAccountsPath(access.brandId, "expired"));

  const appId = process.env.NEXT_PUBLIC_META_APP_ID;
  const redirectUri = process.env.NEXT_PUBLIC_META_OAUTH_REDIRECT_URI;
  if (!appId || !redirectUri) redirect(socialAccountsPath(access.brandId, "not_configured"));

  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1>Choose a Facebook Page</h1>
          </CardTitle>
          <CardDescription>
            This account manages more than one Page. Pick the one for {access.name}. Its linked Instagram account is connected with it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <MetaPageChoices
            pages={choices.pages}
            signIn={{ brandId: access.brandId, appId, redirectUri, scopes: metaScopesForWorkspace(access.workspaceId) }}
          />
          <Button asChild variant="ghost" size="sm" className="w-full">
            <Link href={socialAccountsPath(access.brandId)}>Cancel</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
