"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { fetchPeople, PEOPLE_KEY } from "@/components/admin/people-api";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/admin/people", label: "People" },
  { href: "/admin", label: "Connections" },
  { href: "/admin/editor-steps", label: "Editor steps" },
  { href: "/admin/claude", label: "Claude access" },
] as const;

/** The Admin section's tabs; each tab is its own page under /admin. */
export function AdminTabs() {
  const pathname = usePathname();
  // The count of people waiting for approval, shared with the People page's own query.
  const { data: people } = useQuery({ queryKey: PEOPLE_KEY, queryFn: fetchPeople, refetchInterval: 60_000 });
  const waiting = people?.filter((u) => u.status === "waiting").length ?? 0;
  return (
    <nav aria-label="Admin sections" className="flex gap-1 overflow-x-auto border-b">
      {TABS.map((t) => {
        const active = t.href === "/admin" ? pathname === "/admin" : pathname.startsWith(t.href);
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
            {t.href === "/admin/people" && waiting > 0 && (
              <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-xs font-medium text-primary-foreground" aria-label={`${waiting} waiting for approval`}>
                {waiting}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
