import { SupportTabs } from "@/components/support/support-tabs";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { SupportViewBanner } from "@/components/support/view-banner";
import { Toaster } from "@/components/ui/sonner";

export default function SupportLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <div className="flex flex-1 flex-col overflow-hidden">
        <Topbar />
        <main className="flex-1 overflow-auto p-6">
          <div className="mx-auto flex max-w-6xl flex-col gap-6">
            <h1 className="text-2xl font-semibold tracking-tight">Nekter Support</h1>
            <SupportTabs />
            {children}
          </div>
        </main>
      </div>
      <SupportViewBanner />
      <Toaster />
    </div>
  );
}
