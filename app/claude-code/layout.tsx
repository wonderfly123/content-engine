import { AppColorsTheme } from "@/components/brands/app-colors-theme";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { SupportViewBanner } from "@/components/support/view-banner";

// The same app shell as Settings (sidebar and topbar, no onboarding redirect).
export default function ClaudeCodeLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <div className="flex flex-1 flex-col overflow-hidden">
        <Topbar />
        <main className="flex-1 overflow-auto p-6">{children}</main>
      </div>
      <SupportViewBanner />
      <AppColorsTheme />
    </div>
  );
}
