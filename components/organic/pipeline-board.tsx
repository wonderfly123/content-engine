"use client";

import { Suspense, useCallback, useEffect, useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { subDays } from "date-fns";
import { ChevronRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { buildPipeline, type PipelineCard, type PipelineColumn, type PipelinePost, type PostTotals } from "@/lib/organic/pipeline";
import { CutDrawer } from "@/components/organic/cut-drawer";
import { LazyPicture, LazyVideo } from "@/components/reels/cut-lane";
import { coverPhotoUrl, isPicture, slideUrl, THUMB_NAME } from "@/components/reels/picture-logic";
import { keyOf, mediaUrl } from "@/components/reels/shared";
import { cutFromParams, withCut } from "@/lib/reels/cut-display";
import { canOpen } from "@/lib/reels/review-lists";
import { usePendingAccepts, withPendingAccepts } from "@/lib/reels/pending-accepts";
import { HoverTip } from "@/components/ui/hover-tip";

/**
 * Reels in review: cuts teammates uploaded (every member of the brand) plus, for the platform admin, the local jobs
 * on this machine. Any failure means "not available here", not "empty".
 */
async function fetchCuts(brandSlug: string): Promise<ReelCutView[] | null> {
  const res = await fetch(`/api/reels?brand=${encodeURIComponent(brandSlug)}`, { cache: "no-store" });
  if (!res.ok) return null;
  return ((await res.json()) as { cuts: ReelCutView[] }).cuts;
}

interface BoardPosts {
  posts: PipelinePost[];
  totals: PostTotals;
}

async function fetchPosts(brandId: string): Promise<BoardPosts | null> {
  const get = async (extra: Record<string, string>) => {
    const params = new URLSearchParams({ brandId, limit: "50", ...extra });
    const res = await fetch(`/api/posts?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = ((await res.json()) as { data: { posts: PipelinePost[]; total?: number } | null }).data;
    const posts = data?.posts ?? [];
    return { posts, total: data?.total ?? posts.length };
  };
  try {
    const [upcoming, published] = await Promise.all([
      get({ status: "queued,publishing,failed" }),
      get({ status: "published", from: subDays(new Date(), 30).toISOString() }),
    ]);
    return { posts: [...upcoming.posts, ...published.posts], totals: { scheduled: upcoming.total, published: published.total } };
  } catch {
    return null;
  }
}

/** A small picture of the cut: a picture piece's thumbnail, a video's cover photo, or its frame (loaded only once the card is near the screen). */
function CardThumb({ cut }: { cut: ReelCutView }) {
  const photo = coverPhotoUrl(cut);
  return (
    <div className="w-9 shrink-0">
      {photo
        ? <LazyPicture thumb={photo} fallback={photo} alt="" />
        : isPicture(cut)
        ? <LazyPicture thumb={slideUrl(cut, THUMB_NAME)} fallback={slideUrl(cut, cut.slides[0] ?? "slide-01.jpg")} alt="" />
        : <LazyVideo src={`${mediaUrl(cut, cut.final ?? cut.preview)}#t=${(cut.coverAt ?? 1).toFixed(2)}`} />}
    </div>
  );
}

const plannedLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function CardBody({ card }: { card: PipelineCard }) {
  return (
    <>
      {card.cut && <CardThumb cut={card.cut} />}
      <span className="min-w-0 flex-1">
        <b className="mb-0.5 block truncate text-[12.5px]">{card.title}</b>
        <span className="block truncate text-muted-foreground">{card.detail}</span>
        {card.plannedDate && <span className="block truncate text-muted-foreground">Planned {plannedLabel(card.plannedDate)}</span>}
      </span>
    </>
  );
}

function CardItem({ card, onOpen }: { card: PipelineCard; onOpen: (ref: string) => void }) {
  const cls = cn("flex w-full min-w-0 gap-2 rounded-lg border bg-card p-2 text-left text-xs", card.tone === "danger" && "border-destructive/50");
  // A reel cut opens in the drawer; a cut still being finished does nothing yet; a post goes to its page.
  if (card.cut && !canOpen(card.cut)) {
    return (
      <HoverTip content={"Being finished. It opens when the video is ready."}><div aria-disabled="true" className={cn(cls, "opacity-70")}>
        <CardBody card={card} />
      </div></HoverTip>
    );
  }
  if (card.cut) {
    return (
      <button type="button" onClick={() => onOpen(keyOf(card.cut!))} className={cn(cls, "cursor-pointer hover:bg-accent")}>
        <CardBody card={card} />
      </button>
    );
  }
  return (
    <Link href={card.href} className={cn(cls, "hover:bg-accent")}>
      <CardBody card={card} />
    </Link>
  );
}

function Column({ col, onOpen }: { col: PipelineColumn; onOpen: (ref: string) => void }) {
  return (
    <div className="flex min-w-[240px] flex-1 basis-0 flex-col gap-2">
      <Link href={col.href} className="group flex items-center justify-between text-xs text-muted-foreground hover:text-foreground">
        <span className="font-medium group-hover:underline">{col.label}</span>
        <span className="flex items-center gap-1 tabular-nums">
          {col.available && col.planned ? <span className="font-normal opacity-70">{col.cards.length} · {col.planned} planned</span> : col.available ? (col.total ?? col.cards.length) : "-"}
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </Link>
      {!col.available ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">Not available on this machine.</p>
      ) : col.cards.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">{col.hint}: nothing here.</p>
      ) : (
        <div className="flex h-[max(400px,calc(100vh-13rem))] flex-col gap-2 overflow-y-auto pr-1">
          {col.cards.map((c) => <CardItem key={c.id} card={c} onOpen={onOpen} />)}
        </div>
      )}
    </div>
  );
}

function Board({ brandId, brandSlug }: { brandId: string; brandSlug: string }) {
  // The review columns (Review and edit, Claude queue, Final review) are the way into the review pages; they show
  // whether Chats is on or off for the brand.
  const cutsQ = useQuery({
    // Under "reels", so every save in the drawer (text, caption, pictures) that invalidates ["reels"] refreshes the board too.
    queryKey: ["reels", brandSlug, "board"],
    queryFn: () => fetchCuts(brandSlug),
    refetchInterval: 30_000,
  });
  const postsQ = useQuery({
    queryKey: ["organic-posts", brandId],
    queryFn: () => fetchPosts(brandId),
    refetchInterval: 60_000,
  });
  const qc = useQueryClient();
  // Resolves once the refetches land, so an Accept keeps its pending mark until the board has the server's answer.
  const refresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["organic-posts", brandId] }),
      qc.invalidateQueries({ queryKey: ["reels"] }),
    ]);
  }, [qc, brandSlug, brandId]);
  // A cut whose Accept is in flight shows as accepted and being finished at once (as on the review pages), so it leaves Review and edit and the drawer closes.
  const accepting = usePendingAccepts();
  const cuts = useMemo(() => (cutsQ.data ? withPendingAccepts(cutsQ.data, accepting) : null), [cutsQ.data, accepting]);

  // The open cut lives in the address (?cut=<ref>, a cut's `ref`): a link opens it, a reload keeps it, closing removes it.
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const openKey = cutFromParams(search);
  const setOpenKey = useCallback((key: string | null) => {
    const q = withCut(search, key);
    const url = q ? `${pathname}?${q}` : pathname;
    if (key) router.push(url, { scroll: false });
    else router.replace(url, { scroll: false });
  }, [router, pathname, search]);
  const openCut = (openKey && cuts?.find((c) => keyOf(c) === openKey && canOpen(c))) || null;
  // A link to a cut that is gone: drop the stale parameter once the cuts have loaded.
  useEffect(() => {
    if (openKey && cuts && !openCut) setOpenKey(null);
  }, [openKey, cuts, openCut, setOpenKey]);

  if (cutsQ.isLoading || postsQ.isLoading) {
    return (
      <div className="flex gap-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-[max(400px,calc(100vh-13rem))] min-w-[240px] flex-1 basis-0" />
        ))}
      </div>
    );
  }
  const columns = buildPipeline(cuts, postsQ.data?.posts ?? null, postsQ.data?.totals);
  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-1 pr-1">
        {columns.map((col) => (
          <Column key={col.key} col={col} onOpen={setOpenKey} />
        ))}
      </div>
      <CutDrawer cut={openCut} onClose={() => setOpenKey(null)} onDone={refresh} />
    </>
  );
}

/** Stage columns for the brand: reels in review, then scheduled and published posts. A reel opens in a drawer over the board. */
export function PipelineBoard(props: { brandId: string; brandSlug: string }) {
  // useSearchParams needs a Suspense boundary on a statically rendered page.
  return (
    <Suspense fallback={<Skeleton className="h-24 w-full" />}>
      <Board {...props} />
    </Suspense>
  );
}
