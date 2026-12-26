import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { atLeast } from "@/lib/auth/roles";
import { BRAND_ADMIN_ONLY, listBrandIds, ORGANIZATION_ADMIN_ONLY, tryBrand, tryOrganizationAdmin, tryWorkspace } from "@/lib/auth/workspace";
import { db } from "@/lib/db";
import { brands, workspaces } from "@/lib/db/schema";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Step3ReviewProfile } from "@/app/onboarding/[brandId]/steps/3-review-profile";
import { Step4Icps } from "@/app/onboarding/[brandId]/steps/4-icps";
import { tiktokConnectMessage } from "@/lib/connections/tiktok-connect";
import { Step6Channels } from "@/app/onboarding/[brandId]/steps/6-channels";
import { ConnectionsCard } from "@/components/settings/connections-card";
import { connectionsForCaller } from "@/lib/credentials/view";
import { PhoneCard } from "@/components/settings/phone-card";
import { phoneForCaller } from "@/lib/conversations/phones";
import { Suspense } from "react";
import { AppColorsCard } from "./app-colors/app-colors-card";
import { SettingsBrandContent, SettingsBrandSync } from "./brand-sync";
import { CommentReplies } from "./comment-replies/comment-replies";
import { EditorStyle } from "./editor-style/editor-style";
import { MusicLibrary } from "./music/music-library";
import { StorageSettings } from "./storage/storage-settings";
import { PeopleSettings } from "./people/people-settings";
import { chatsEnabled } from "@/lib/brands/chats";
import { metaConnectMessage } from "@/lib/connections/meta-messages";
import { resolveSettingsTab } from "./tabs";
import { cn } from "@/lib/utils";

const listClass = "h-auto w-full items-stretch gap-0.5 rounded-none bg-transparent p-0";
const triggerClass =
  "h-auto min-h-9 flex-none justify-start px-2 py-2 text-left data-[state=active]:bg-brand-tint data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-brand-tint";

export const dynamic = "force-dynamic";

interface SettingsPageProps {
  searchParams?: Promise<{ brandId?: string; tab?: string; metaError?: string; tiktokError?: string; connected?: string }>;
}

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const sp = (await searchParams) ?? {};
  // The Claude setup moved to its own page; old links and the installed skill still say "Settings > Claude".
  if (sp.tab === "claude") redirect("/claude-code");

  // Resolve a brand to operate on. Prefer ?brandId= (only if it is the caller's);
  // fall back to the caller's most recently updated active brand. The brand tabs
  // below only ever receive this checked brand.
  let activeBrand:
    | (typeof brands.$inferSelect & { _exists: true })
    | null = null;
  try {
    const requested = sp.brandId ? await tryBrand(sp.brandId) : null;
    if (requested) {
      const [row] = await db
        .select()
        .from(brands)
        .where(eq(brands.id, requested.brandId));
      if (row) activeBrand = { ...row, _exists: true };
    }
    const brandIds = activeBrand ? [] : await listBrandIds();
    if (!activeBrand && brandIds.length > 0) {
      const [row] = await db
        .select()
        .from(brands)
        .where(and(eq(brands.status, "active"), inArray(brands.id, brandIds)))
        .orderBy(desc(brands.updatedAt))
        .limit(1);
      if (row) activeBrand = { ...row, _exists: true };
    }
  } catch {
    // DB not reachable (e.g. build-time without env) or not signed in. Render Integrations only.
  }

  // Settings above the caller's role are hidden (the server refuses them either way): the role in the brand's
  // organization decides brand settings, the caller's own organization decides Team.
  const brandAdmin = activeBrand ? atLeast((await tryBrand(activeBrand.id).catch(() => null))?.role ?? "viewer", "brand_admin") : false;
  const homeOwner = Boolean(await tryOrganizationAdmin().catch(() => null));
  const workspace = await tryWorkspace().catch(() => null);
  const signedIn = Boolean(workspace);
  const organizationAdminOnly = <p className="text-sm text-muted-foreground">{ORGANIZATION_ADMIN_ONLY}</p>;
  const brandAdminOnly = <p className="text-sm text-muted-foreground">{BRAND_ADMIN_ONLY}</p>;

  // The organization's own keys (statuses only), and whether the caller runs the platform.
  const connections = await connectionsForCaller().catch(() => null);
  // The caller's own mobile number, and whether it texts for this brand.
  const phone = activeBrand ? await phoneForCaller(activeBrand.id).catch(() => null) : null;

  // The organization's name for the Organization group: the active brand's organization, else the caller's own.
  const organizationId = activeBrand?.workspaceId ?? workspace?.workspaceId;
  const organizationName = organizationId
    ? ((await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, organizationId)).limit(1).catch(() => []))[0]?.name ?? null)
    : null;

  // Chats holds the texting card, so it is there only while Nekter Support has Chats on for the brand.
  const textingPhone = activeBrand && chatsEnabled(activeBrand.settingsJson) ? phone : null;

  const defaultTab = resolveSettingsTab(sp.tab, { hasBrand: Boolean(activeBrand), brandAdmin, organizationAdmin: homeOwner, chats: Boolean(textingPhone) });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Settings</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Brand settings follow the brand switcher; organization settings apply to every brand.
          </p>
        </div>
      </div>

      <Suspense fallback={null}>
        <SettingsBrandSync renderedBrandId={activeBrand?.id ?? null} />
      </Suspense>
      {!activeBrand && (
        <Card>
          <CardHeader>
            <CardTitle>No brand selected</CardTitle>
            <CardDescription>
              Activate a brand to access per-brand settings.{" "}
              <Link href="/onboarding" className="underline">
                Add a brand
              </Link>
              .
            </CardDescription>
          </CardHeader>
        </Card>
      )}
      <Tabs defaultValue={defaultTab} orientation="vertical" className="flex-col gap-6 md:flex-row md:items-start">
        <nav aria-label="Settings" className="w-full shrink-0 space-y-5 md:sticky md:top-4 md:w-52">
          {homeOwner && (
            <div>
              <p className="px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Organization</p>
              {organizationName && <p className="mb-1 truncate px-2 text-sm text-muted-foreground/80">{organizationName}</p>}
              <TabsList className={cn(listClass, !organizationName && "mt-1")}>
                <TabsTrigger className={triggerClass} value="team">Team</TabsTrigger>
                <TabsTrigger className={triggerClass} value="ai-keys">AI keys</TabsTrigger>
              </TabsList>
            </div>
          )}
          <div>
            <p className="px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Brand</p>
            <p className="mb-1 truncate px-2 text-sm text-muted-foreground/80">{activeBrand?.name ?? "No brand selected"}</p>
            <TabsList className={listClass}>
              <TabsTrigger className={triggerClass} value="persona" disabled={!activeBrand}>
                Persona &amp; Voice
              </TabsTrigger>
              <TabsTrigger className={triggerClass} value="icps" disabled={!activeBrand}>ICPs</TabsTrigger>
              <TabsTrigger className={triggerClass} value="editor-style" disabled={!activeBrand}>Editor style</TabsTrigger>
              <TabsTrigger className={triggerClass} value="comment-replies" disabled={!activeBrand}>Comment replies</TabsTrigger>
              {brandAdmin && <TabsTrigger className={triggerClass} value="music">Music</TabsTrigger>}
              {brandAdmin && <TabsTrigger className={triggerClass} value="storage">Storage</TabsTrigger>}
              {textingPhone && <TabsTrigger className={triggerClass} value="chats">Chats</TabsTrigger>}
              <TabsTrigger className={triggerClass} value="social-accounts" disabled={!activeBrand}>Social accounts</TabsTrigger>
            </TabsList>
          </div>
        </nav>

        <div className="min-w-0 flex-1">
        <TabsContent value="team" className="pt-4">
          {homeOwner ? <PeopleSettings /> : organizationAdminOnly}
        </TabsContent>

        {activeBrand && (
          <SettingsBrandContent key={activeBrand.id} renderedBrandId={activeBrand.id}>
            <TabsContent value="persona" className="space-y-4 pt-4">
              <Step3ReviewProfile brand={activeBrand} />
              {brandAdmin && <AppColorsCard key={activeBrand.id} brandId={activeBrand.id} brandName={activeBrand.name} />}
            </TabsContent>

            <TabsContent value="icps" className="pt-4">
<Step4Icps brand={activeBrand} />
            </TabsContent>

            <TabsContent value="editor-style" className="pt-4">
              <EditorStyle key={activeBrand.id} brandId={activeBrand.id} brandName={activeBrand.name} />
            </TabsContent>

            <TabsContent value="comment-replies" className="pt-4">
              <CommentReplies key={activeBrand.id} brandId={activeBrand.id} brandName={activeBrand.name} />
            </TabsContent>

            <TabsContent value="music" className="pt-4">
              {brandAdmin ? <MusicLibrary key={activeBrand.id} brandId={activeBrand.id} /> : brandAdminOnly}
            </TabsContent>

            <TabsContent value="storage" className="pt-4">
              {brandAdmin ? <StorageSettings key={activeBrand.id} brandId={activeBrand.id} /> : brandAdminOnly}
            </TabsContent>

            {textingPhone && (
              <TabsContent value="chats" className="space-y-4 pt-4">
                <PhoneCard
                  brandId={activeBrand.id}
                  brandName={activeBrand.name}
                  status={textingPhone.status}
                  textingEnabled={textingPhone.textingEnabled}
                  onForBrand={textingPhone.onForBrand}
                />
              </TabsContent>
            )}

            <TabsContent value="social-accounts" className="space-y-4 pt-4">
              {brandAdmin ? <Step6Channels brand={activeBrand} notice={metaConnectMessage(sp.metaError) ?? tiktokConnectMessage(sp.tiktokError)} justConnected={sp.connected === "1"} /> : brandAdminOnly}
              <Card>
                <CardHeader>
                  <CardTitle>Google Drive / Dropbox</CardTitle>
                  <CardDescription>Two-way sync with your cloud folders.</CardDescription>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground">Coming soon.</p>
                </CardContent>
              </Card>
            </TabsContent>
          </SettingsBrandContent>
        )}

        <TabsContent value="ai-keys" className="space-y-4 pt-4">
          {connections && (
            <div>
              <h3 className="text-lg font-semibold tracking-tight">AI keys</h3>
              <p className="text-sm text-muted-foreground">
                Your organization runs on its own keys. A key is tested when you save it, stored encrypted, and never shown again.
              </p>
            </div>
          )}
          {connections ? (
            <ConnectionsCard items={connections.items} canEdit={connections.canEdit} />
          ) : signedIn ? (
            <p className="text-sm text-muted-foreground">Only an organization admin can change AI keys.</p>
          ) : (
            <p className="text-sm text-muted-foreground">Sign in to manage connections.</p>
          )}
        </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
