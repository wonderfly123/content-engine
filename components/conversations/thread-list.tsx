"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { useBrandStore } from "@/lib/stores/brand-store";
import { cn } from "@/lib/utils";
import { ConversationListToggle } from "./conversations-shell";
import { kindLabel, NewThreadButtons, type Kind } from "./shared";

interface ThreadRow {
  id: string;
  kind: Kind;
  title: string | null;
  status: "open" | "closed";
  brandId: string | null;
  mine: boolean;
  createdAt: string;
  closedReason: string | null;
  lastMessage: { body: string; direction: "in" | "out"; createdAt: string } | null;
}

export async function fetchThreads(brandId: string): Promise<{ threads: ThreadRow[] }> {
  const res = await fetch(`/api/conversations?${new URLSearchParams({ brandId })}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The active brand's id, when one is chosen. */
export function useActiveBrandId(): string | undefined {
  const active = useBrandStore((s) => s.active);
  return active && /^[0-9a-f-]{36}$/i.test(active.id) ? active.id : undefined;
}

/** The brand's threads. */
export function useThreads(brandId: string | undefined) {
  return useQuery({
    queryKey: ["conversations", brandId],
    queryFn: () => fetchThreads(brandId!),
    enabled: Boolean(brandId),
    refetchInterval: 15_000,
  });
}

/**
 * The conversations column, like ChatGPT's: New reel / New story at the top, the brand's threads
 * newest first, the open one highlighted.
 */
export function ConversationSidebar({ className }: { className?: string }) {
  const brandId = useActiveBrandId();
  const pathname = usePathname();
  const activeId = pathname.split("/")[2];
  const { data, isLoading, isError, refetch } = useThreads(brandId);
  // A thread just started (or a reply moved to a new one): show it straight away.
  useEffect(() => {
    if (brandId) void refetch();
  }, [pathname, brandId, refetch]);

  return (
    <aside className={cn("h-full w-full shrink-0 flex-col border-r bg-muted/20 md:w-64", className)} aria-label="Chats">
      <div className="px-2 pt-3">
        <div className="mb-2 flex h-9 items-center justify-between pl-2.5 pr-0.5">
          <span className="text-[15px] font-semibold tracking-tight">Chats</span>
          <ConversationListToggle />
        </div>
        <NewThreadButtons brandId={brandId} variant="nav" />
      </div>

      <div className="mt-5 px-4 pb-1">
        <span className="text-xs font-medium text-muted-foreground">Recents</span>
      </div>

      <nav className="min-h-0 flex-1 space-y-px overflow-y-auto px-2 pb-3">
        {!brandId && <p className="px-3 py-2 text-sm text-muted-foreground">Pick a brand to see its chats.</p>}
        {isLoading && [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}
        {isError && <p className="px-3 py-2 text-sm text-destructive">Could not load chats.</p>}
        {data && data.threads.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No chats yet.</p>}
        {data?.threads.map((t) => (
          <ThreadRowLink key={t.id} thread={t} active={t.id === activeId} />
        ))}
      </nav>
    </aside>
  );
}

function ThreadRowLink({ thread: t, active }: { thread: ThreadRow; active: boolean }) {
  const last = t.lastMessage;
  const closed = t.status === "closed";
  return (
    <Link
      href={`/chats/${t.id}`}
      aria-current={active ? "page" : undefined}
      className={cn(
        "block rounded-lg px-2.5 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        active ? "bg-muted" : "hover:bg-muted/70",
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className={cn("truncate text-sm", closed && "text-muted-foreground")}>{t.title ?? kindLabel(t.kind)}</span>
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/80">{formatDistanceToNowStrict(new Date(last?.createdAt ?? t.createdAt))}</span>
      </div>
      <p className="truncate text-xs text-muted-foreground/80">
        {!t.mine && "Teammate · "}
        {last ? last.body : "No messages yet"}
      </p>
    </Link>
  );
}
