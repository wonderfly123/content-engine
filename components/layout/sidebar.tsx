"use client";

import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  LayoutDashboard,
  Megaphone,
  Share2,
  Terminal,
  TrendingUp,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { useSidebarStore } from "@/lib/stores/sidebar-store";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { BrandSwitcher } from "./brand-switcher";
import { NavLink } from "./nav-link";
import { UserMenu, useCurrentUser } from "./user-menu";

// Mirrors the Content section of the marketing agent: its sub-tabs are top-level items here.
const mainLinks = [
  { href: "/dashboard", icon: LayoutDashboard, label: "Dashboard" },
  { href: "/organic", icon: Share2, label: "Organic social" },
  { href: "/paid", icon: Megaphone, label: "Paid" },
  { href: "/calendar", icon: Calendar, label: "Calendar" },
  { href: "/assets", icon: FolderOpen, label: "Assets" },
];

const analyticsLinks = [
  { href: "/analytics", icon: TrendingUp, label: "Organic" },
  { href: "/analytics/paid", icon: Megaphone, label: "Paid (coming soon)", disabled: true },
];

/** Claude Code setup: set apart from the ordinary links, one primary accent, same active state and collapsed tooltip as NavLink. */
function ClaudeCodeLink({ collapsed }: { collapsed: boolean }) {
  const active = usePathname().startsWith("/claude-code");
  const className = cn(
    "flex items-center gap-3 rounded-md border px-3 py-2 text-sm font-medium transition-colors",
    collapsed && "justify-center px-2",
    active
      ? "border-primary/30 bg-accent text-accent-foreground"
      : "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15",
  );
  const link = (
    <Link href="/claude-code" className={className} aria-current={active ? "page" : undefined} aria-label={collapsed ? "Claude Code" : undefined}>
      <Terminal className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      {!collapsed && <span className="truncate">Claude Code</span>}
    </Link>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">Claude Code</TooltipContent>
    </Tooltip>
  );
}

function SectionLabel({ collapsed, children }: { collapsed: boolean; children: string }) {
  return (
    <div className={cn("px-3 pt-3 pb-1", collapsed && "px-2")}>
      {!collapsed && (
        <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          {children}
        </span>
      )}
      {collapsed && <Separator />}
    </div>
  );
}

export function Sidebar() {
  // `pinnedClosed` is the remembered choice. Unpinned, the rail opens on hover
  // over the page (it does not push content) and closes shortly after leaving.
  const { collapsed: pinnedClosed, toggle } = useSidebarStore();
  const [hovered, setHovered] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapsed = pinnedClosed && !hovered;
  // Null while loading or when sign-in is not configured; the Admin link then stays visible and the server decides.
  const user = useCurrentUser();

  const onEnter = () => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    setHovered(true);
  };
  const onLeave = () => {
    leaveTimer.current = setTimeout(() => setHovered(false), 150);
  };

  return (
    <TooltipProvider delayDuration={100}>
     <div className={cn("relative h-screen shrink-0 transition-[width] duration-200", pinnedClosed ? "w-16" : "w-60")}>
      <aside
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        className={cn(
          "absolute inset-y-0 left-0 z-40 flex h-screen flex-col border-r bg-background transition-[width] duration-200",
          collapsed ? "w-16" : "w-60",
          pinnedClosed && hovered && "shadow-xl",
        )}
        aria-label="Main navigation"
      >
        <div className={cn("flex flex-col gap-2 p-3", collapsed && "items-center p-2")}>
          <span
            className={cn("px-1 text-sm font-semibold tracking-tight", collapsed && "px-0 text-xs")}
            aria-label="Nekter"
          >
            {collapsed ? "N" : "Nekter"}
          </span>
          <BrandSwitcher collapsed={collapsed} />
        </div>

        <Separator />

        <div className={cn("p-2", collapsed && "p-1")}>
          <ClaudeCodeLink collapsed={collapsed} />
        </div>

        <ScrollArea className="flex-1">
          <nav className={cn("flex flex-col gap-1 p-2", collapsed && "p-1")}>
            {mainLinks.map((l) => (
              <NavLink key={l.href} {...l} collapsed={collapsed} />
            ))}

            <SectionLabel collapsed={collapsed}>Analytics</SectionLabel>
            {analyticsLinks.map((l) => (
              <NavLink key={l.href} {...l} collapsed={collapsed} />
            ))}

          </nav>
        </ScrollArea>

        <div className="border-t p-2">
          <UserMenu collapsed={collapsed} user={user} />
          <Button
            variant="ghost"
            size="sm"
            onClick={toggle}
            className="w-full justify-center"
            aria-label={pinnedClosed ? "Keep sidebar open" : "Collapse sidebar"}
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            ) : pinnedClosed ? (
              <>
                <ChevronRight className="mr-2 h-4 w-4" aria-hidden="true" />
                Keep open
              </>
            ) : (
              <>
                <ChevronLeft className="mr-2 h-4 w-4" aria-hidden="true" />
                Collapse
              </>
            )}
          </Button>
        </div>
      </aside>
     </div>
    </TooltipProvider>
  );
}
