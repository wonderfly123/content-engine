"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface NavLinkProps {
  href: string;
  icon: LucideIcon;
  label: string;
  collapsed?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  exact?: boolean;
  /** Things waiting there; nothing is shown for zero. */
  count?: number;
}

/** The small count on a navigation item, styled like the alert bell's. */
export function NavCount({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span aria-hidden="true" className={cn("flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground", className)}>
      {count > 9 ? "9+" : count}
    </span>
  );
}

export function NavLink({
  href,
  icon: Icon,
  label,
  collapsed = false,
  disabled = false,
  disabledReason = "Coming soon",
  exact = false,
  count = 0,
}: NavLinkProps) {
  const pathname = usePathname();
  const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  const name = count > 0 ? `${label}, ${count} waiting` : label;

  const base = cn(
    "relative flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
    collapsed && "justify-center px-2",
    active && !disabled && "bg-brand-tint text-brand-ink font-medium",
    !active && !disabled && "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
    disabled && "text-muted-foreground/50 cursor-not-allowed",
  );

  const content = (
    <>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {!collapsed && <span className="truncate">{label}</span>}
      <NavCount count={count} className={collapsed ? "absolute right-1 top-0.5" : "ml-auto"} />
    </>
  );

  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            className={base}
            aria-disabled="true"
            role="link"
            tabIndex={-1}
            aria-label={`${label} (${disabledReason})`}
          >
            {content}
          </div>
        </TooltipTrigger>
        <TooltipContent side="right">{disabledReason}</TooltipContent>
      </Tooltip>
    );
  }

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={href}
            className={base}
            aria-current={active ? "page" : undefined}
            aria-label={name}
          >
            {content}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">{name}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Link href={href} className={base} aria-current={active ? "page" : undefined} aria-label={count > 0 ? name : undefined}>
      {content}
    </Link>
  );
}
