import { getAccess } from "@/lib/auth/session";
import { SupportTabs } from "@/components/support/support-tabs";
import { SupportViewBanner } from "@/components/support/view-banner";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";

/** Nekter Support's own frame: not the customer app's sidebar, top bar or brand switcher. */
export default async function SupportLayout({ children }: { children: React.ReactNode }) {
  const access = await getAccess().catch(() => null);
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <header className="flex items-center justify-between gap-4 border-b px-6 py-3">
        <h1 className="text-xl font-semibold tracking-tight">Nekter Support</h1>
        <div className="flex items-center gap-3 text-sm">
          {access && <span className="truncate text-muted-foreground">{access.email}</span>}
          <form action="/auth/signout" method="post">
            <Button type="submit" size="sm" variant="outline">Sign out</Button>
          </form>
        </div>
      </header>
      <main className="flex-1 overflow-auto p-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
          <SupportTabs />
          {children}
        </div>
      </main>
      <SupportViewBanner />
      <Toaster />
    </div>
  );
}
