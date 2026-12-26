"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Calendar, FolderOpen, LayoutDashboard, Lightbulb, Megaphone, MessageCircle, MessagesSquare, MoreHorizontal, Share2, TrendingUp, type LucideIcon } from "lucide-react";
import { useCommentsNav } from "@/app/(brand)/comments/use-comment-replies";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useChatsEnabled } from "@/lib/stores/brand-store";
import { cn } from "@/lib/utils";
import { BrandSwitcher } from "./brand-switcher";
import { NavCount } from "./nav-link";
import { UserMenu, useCurrentUser } from "./user-menu";

interface Tab { href: string; icon: LucideIcon; label: string }

// The same icons as the desktop sidebar. Comments, Inspiration, Paid and Organic analytics live behind More.
const tabs: Tab[] = [
  { href: "/dashboard", icon: LayoutDashboard, label: "Dashboard" },
  { href: "/organic", icon: Share2, label: "Organic" },
  { href: "/calendar", icon: Calendar, label: "Calendar" },
  { href: "/assets", icon: FolderOpen, label: "Assets" },
];
const moreLinks: Tab[] = [
  { href: "/inspiration", icon: Lightbulb, label: "Inspiration" },
  { href: "/paid", icon: Megaphone, label: "Paid" },
  { href: "/analytics", icon: TrendingUp, label: "Organic analytics" },
];

const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** True while any modal dialog (the review dialog, the clip editor) has locked the page's scroll. */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const read = () => setOpen(document.body.hasAttribute("data-scroll-locked"));
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.body, { attributes: true, attributeFilter: ["data-scroll-locked"] });
    return () => mo.disconnect();
  }, []);
  return open;
}

const tabClass = (active: boolean) =>
  cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] leading-tight", active ? "font-medium text-foreground branded:text-brand-ink" : "text-muted-foreground");

/** Phone navigation: a fixed bar at the bottom (the desktop sidebar is hidden below md) with a More sheet for the rest. */
export function MobileNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const modalOpen = useModalOpen();
  const user = useCurrentUser();
  const comments = useCommentsNav();
  const chatsOn = useChatsEnabled();
  // Chats is there only while the active brand has Chats on, Comments only while it has comment replies on.
  const more = [
    ...(chatsOn ? [{ href: "/chats", icon: MessagesSquare, label: "Chats" }] : []),
    ...(comments.shown ? [{ href: "/comments", icon: MessageCircle, label: "Comments" }] : []),
    ...moreLinks,
  ];
  const moreActive = more.some((l) => isActive(pathname, l.href));

  // Choosing a destination closes the sheet.
  useEffect(() => setMoreOpen(false), [pathname]);

  return (
    <>
      {!modalOpen && (
        <nav aria-label="Main navigation" className="fixed inset-x-0 bottom-0 z-40 flex h-14 items-stretch border-t bg-background pb-[env(safe-area-inset-bottom)] box-content md:hidden">
          {tabs.map(({ href, icon: Icon, label }) => {
            const active = isActive(pathname, href);
            return (
              <Link key={href} href={href} aria-current={active ? "page" : undefined} className={tabClass(active)}>
                <span className={cn("flex h-7 w-12 items-center justify-center rounded-full", active && "bg-brand-tint")}>
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="truncate">{label}</span>
              </Link>
            );
          })}
          <button type="button" onClick={() => setMoreOpen(true)} aria-haspopup="dialog" className={tabClass(moreActive)}>
            <span className={cn("relative flex h-7 w-12 items-center justify-center rounded-full", moreActive && "bg-brand-tint")}>
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              <NavCount count={comments.waiting} className="absolute right-0.5 top-0" />
            </span>
            <span>More</span>
          </button>
        </nav>
      )}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent side="bottom" className="gap-3 rounded-t-xl p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:hidden">
          <SheetTitle>More</SheetTitle>
          <SheetDescription className="sr-only">{[chatsOn && "chats", comments.shown && "comments", "inspiration"].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase())}, paid, organic analytics, switch brand and your account.</SheetDescription>
          <div className="flex flex-col gap-1">
            {more.map(({ href, icon: Icon, label }) => (
              <Link key={href} href={href} className={cn("flex items-center gap-3 rounded-md px-3 py-2.5 text-sm", isActive(pathname, href) ? "bg-brand-tint font-medium text-brand-ink" : "text-muted-foreground hover:bg-accent")}>
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}
                {href === "/comments" && <NavCount count={comments.waiting} className="ml-auto" />}
              </Link>
            ))}
          </div>
          <BrandSwitcher />
          <UserMenu collapsed={false} user={user} />
        </SheetContent>
      </Sheet>
    </>
  );
}
