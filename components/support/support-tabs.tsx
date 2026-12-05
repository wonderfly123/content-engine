"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/support/organizations", label: "Organizations" },
  { href: "/support/people", label: "All people" },
  { href: "/support", label: "Social accounts" },
  { href: "/support/editor-steps", label: "Editor steps" },
  { href: "/support/claude", label: "Claude connector" },
  { href: "/support/views", label: "Views" },
  { href: "/support/errors", label: "Problems" },
  { href: "/support/spend", label: "Spend" },
  { href: "/support/platform-key", label: "Platform key" },
] as const;

/** The Support area's tabs; each tab is its own page under /support. */
export function SupportTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Support sections" className="flex gap-1 overflow-x-auto border-b">
      {TABS.map((t) => {
        const active = t.href === "/support" ? pathname === "/support" : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
