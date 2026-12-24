import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AppColorsDialog } from "@/components/brands/app-colors-dialog";
import { AppColorsTheme } from "@/components/brands/app-colors-theme";
import { ConnectionsBanner } from "@/components/layout/connections-banner";
import { MobileNav } from "@/components/layout/mobile-nav";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { WelcomeDialog } from "@/components/onboarding/welcome-dialog";
import { SupportViewBanner } from "@/components/support/view-banner";
import { Toaster } from "@/components/ui/sonner";
import { pausedRedirect } from "@/lib/auth/paused";
import { onboardingRedirect } from "@/lib/onboarding/gate";

export default async function BrandLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Someone with no brand yet sets one up first, rather than landing in an empty app. The check
  // reads the session, so these pages render per request rather than once at build time.
  await connection();
  // Everyone's organization paused by Nekter Support: say so, rather than showing an empty app.
  const paused = await pausedRedirect();
  if (paused) redirect(paused);
  const to = await onboardingRedirect();
  if (to) redirect(to);

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <MobileNav />
      <div className="flex flex-1 flex-col overflow-hidden">
        <Topbar />
        <ConnectionsBanner />
        <main className="flex-1 overflow-auto p-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:p-6">{children}</main>
      </div>
      {/* The toasts of the pages in this section ("Deleting 3…", "Saved"); without one mounted they never showed. */}
      <SupportViewBanner />
      <Toaster />
      <WelcomeDialog />
      <AppColorsDialog />
      <AppColorsTheme />
    </div>
  );
}
