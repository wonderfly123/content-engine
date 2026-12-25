"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronsUpDown, LogOut, Plug, Settings } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { accessFromClaims, type Access } from "@/lib/auth/access";
import { createClient } from "@/lib/supabase/browser";
import { supabaseEnv } from "@/lib/supabase/env";
import { cn } from "@/lib/utils";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { useBrandStore, useRole } from "@/lib/stores/brand-store";
import { HoverTip } from "@/components/ui/hover-tip";

/** The signed-in user, for display only. Authorization happens on the server. */
export interface CurrentUser extends Access {
  /** Name from the sign-in provider (Google gives one; email sign-ups may not). */
  name: string | null;
}

type SessionUser = { id: string; email?: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

function nameOf(u: SessionUser): string | null {
  const meta = u.user_metadata ?? {};
  for (const key of ["full_name", "name"]) {
    const v = meta[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

export function useCurrentUser(): CurrentUser | null {
  const [user, setUser] = useState<CurrentUser | null>(null);
  useEffect(() => {
    if (!supabaseEnv()) return;
    const supabase = createClient();
    const read = (session: { user: SessionUser } | null) => {
      if (!session) return setUser(null);
      const access = accessFromClaims({ sub: session.user.id, email: session.user.email, app_metadata: session.user.app_metadata });
      setUser(access ? { ...access, name: nameOf(session.user) } : null);
    };
    void supabase.auth.getSession().then(({ data }) => read(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => read(session));
    return () => sub.subscription.unsubscribe();
  }, []);
  return user;
}

const initials = (user: CurrentUser) => {
  const source = user.name ?? user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (user.name ? parts[1]?.[0] ?? "" : "")).toUpperCase() || "?";
};

/** Your name at the bottom of the sidebar; click it for your role, the Claude connector, settings and signing out. Adding a brand lives in the brand switcher. */
export function UserMenu({ collapsed, user }: { collapsed: boolean; user: CurrentUser | null }) {
  // The person's role for the brand they are looking at; before a brand is chosen, their role in their own organization.
  const brandRole = useRole();
  const homeRole = useBrandStore((s) => s.workspaceRole);
  const role = brandRole ?? homeRole ?? undefined;
  if (!user) return null;
  const label = user.name ?? user.email;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
          collapsed && "justify-center px-0",
        )}
        aria-label="Account menu"
      >
        <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-500 to-orange-600 text-xs font-semibold text-white branded:from-primary branded:to-primary branded:text-primary-foreground">
          {initials(user)}
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <HoverTip content={label}><span className="block truncate text-sm font-medium">{label}</span></HoverTip>
              {user.name && <HoverTip content={user.email}><span className="block truncate text-xs text-muted-foreground">{user.email}</span></HoverTip>}
            </span>
            <ChevronsUpDown className="ml-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate text-sm font-medium">{label}</span>
          {user.name && <span className="block truncate text-xs text-muted-foreground">{user.email}</span>}
          {role && <span className="mt-1 block truncate text-xs text-muted-foreground">Your role: <span className="font-medium text-foreground">{ROLE_LABEL[role]}</span></span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          asChild
          className="bg-orange-500/10 font-medium text-orange-700 focus:bg-orange-500/15 focus:ring-1 focus:ring-orange-500/50 focus:text-orange-800 dark:text-orange-300 dark:focus:text-orange-200 branded:bg-brand-tint branded:text-brand-ink branded:focus:bg-brand-tint branded:focus:text-brand-ink branded:focus:ring-primary/50"
        >
          <Link href="/claude-code"><Plug className="text-orange-600 dark:text-orange-400 branded:text-brand-ink" aria-hidden="true" />Claude connector</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings"><Settings aria-hidden="true" />Settings</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <form action="/auth/signout" method="post">
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full"><LogOut aria-hidden="true" />Sign out</button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
