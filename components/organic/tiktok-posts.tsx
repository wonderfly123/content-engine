"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIcon, STATUS_LABELS } from "@/components/organic/place-mark";
import { postName, statusMark, type PostLike } from "@/lib/calendar/post-view";
import type { TikTokAccountStatus } from "@/lib/connections/tiktok-account";
import { shortWhen } from "@/lib/reels/post-summary";
import { useIsBrandAdmin } from "@/lib/stores/brand-store";

type TikTokRow = PostLike & { externalUrl?: string | null };

async function fetchPosts(brandId: string): Promise<TikTokRow[]> {
  const res = await fetch(`/api/posts?${new URLSearchParams({ brandId, channel: "tiktok", status: "queued,publishing,failed,published", limit: "100", order: "desc" })}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: { posts: TikTokRow[] } }).data.posts;
}

/** Organic social > TikTok: the connected account, and the brand's scheduled and posted TikTok videos (newest first). */
export function TikTokPosts({ brandId, account }: { brandId: string; account: TikTokAccountStatus }) {
  const admin = useIsBrandAdmin(brandId);
  const posts = useQuery({ queryKey: ["tiktok-posts", brandId], queryFn: () => fetchPosts(brandId), refetchInterval: 60_000 });
  const connected = account.status === "connected";

  return (
    <section aria-label="TikTok posts" className="space-y-3 rounded-lg border bg-card p-4">
      <p className="text-sm">
        {connected ? <>Connected{account.accountName && <>: <span className="font-medium">{account.accountName}</span></>}. To post a video, open it in <Link href="/instagram/final" className="underline underline-offset-2">Final review</Link> and choose TikTok.</>
          : <>{account.status ? "The TikTok account needs reconnecting. " : "No TikTok account is connected. "}
            {admin ? <Link href={`/settings?${new URLSearchParams({ brandId, tab: "social-accounts" })}`} className="underline underline-offset-2">Connect it in Settings</Link> : "A brand admin can connect it in Settings."}</>}
      </p>
      {posts.isPending ? <Skeleton className="h-24 w-full" />
        : posts.isError ? <p className="text-sm text-destructive" role="alert">The TikTok posts could not be loaded.</p>
        : posts.data.length === 0 ? <p className="text-sm text-muted-foreground">No TikTok posts yet.</p>
        : (
          <ul className="divide-y border-t text-sm">
            {posts.data.map((p) => {
              const status = statusMark(p.status);
              return (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <Link href={`/calendar?post=${p.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{postName(p)}</Link>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground"><StatusIcon status={status} />{status ? STATUS_LABELS[status] : "Scheduled"} · {shortWhen(p.scheduledFor)}</span>
                  {p.externalUrl && <a href={p.externalUrl} target="_blank" rel="noreferrer" aria-label="Open on TikTok" className="text-muted-foreground hover:text-foreground"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a>}
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}
