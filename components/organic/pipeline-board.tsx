"use client";

import { Suspense, useCallback, useEffect, useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { subDays } from "date-fns";
import { CalendarRange, ChevronRight } from "lucide-react";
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
import { PostDrawer } from "@/components/organic/post-drawer";

const POST_PARAM = "post";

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
        <b className="mb-0.5 block break-words text-[12.5px] md:truncate">{card.title}</b>
        <span className="block truncate text-muted-foreground">{card.detail}</span>
        {card.plannedDate && <span className="block truncate text-muted-foreground">Planned {plannedLabel(card.plannedDate)}</span>}
      </span>
    </>
  );
}

function CardItem({ card, onOpen, onOpenPost }: { card: PipelineCard; onOpen: (ref: string) => void; onOpenPost: (id: string) => void }) {
  const cls = cn("flex w-full min-w-0 gap-2 rounded-lg border bg-card p-2 text-left text-xs", card.tone === "danger" && "border-destructive/50");
  // A post opens in the post drawer (its card carries the source cut for the thumbnail only); a reel cut opens in the cut drawer; a cut still being finished does nothing yet.
  if (card.postId) {
    return (
      <button type="button" onClick={() => onOpenPost(card.postId!)} className={cn(cls, "cursor-pointer hover:bg-accent")}>
        <CardBody card={card} />
      </button>
    );
  }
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

function Column({ col, onOpen, onOpenPost }: { col: PipelineColumn; onOpen: (ref: string) => void; onOpenPost: (id: string) => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 md:min-w-[240px] md:flex-1 md:basis-0">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <Link href={col.href} className="group flex min-w-0 flex-1 items-center justify-between hover:text-foreground">
          <span className="font-medium group-hover:underline">{col.label}</span>
          <span className="flex items-center gap-1 tabular-nums">
            {col.available && col.planned ? <span className="font-normal opacity-70">{col.cards.length} · {col.planned} planned</span> : col.available ? (col.total ?? col.cards.length) : "-"}
            <ChevronRight className="h-3 w-3" aria-hidden="true" />
          </span>
        </Link>
        {col.key === "scheduled" && (
          <Link href="/instagram/plan" className="flex shrink-0 items-center gap-1 hover:text-foreground hover:underline">
            <CalendarRange className="h-3 w-3" aria-hidden="true" />Plan
          </Link>
        )}
      </div>
      {!col.available ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">Not available on this machine.</p>
      ) : col.cards.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">{col.hint}: nothing here.</p>
      ) : (
        <div className="flex flex-col gap-2 md:h-[max(400px,calc(100vh-13rem))] md:overflow-y-auto md:pr-1">
          {col.cards.map((c) => <CardItem key={c.id} card={c} onOpen={onOpen} onOpenPost={onOpenPost} />)}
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
      qc.invalidateQueries({ queryKey: ["ig-scheduled-posts"] }),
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
  const openPostId = search.get(POST_PARAM);
  // One drawer at a time: opening a cut clears the post, and the other way round. Push on open, replace on close.
  const setOpen = useCallback((next: { cut?: string; post?: string } | null) => {
    const p = new URLSearchParams(withCut(search, next?.cut ?? null));
    if (next?.post) p.set(POST_PARAM, next.post);
    else p.delete(POST_PARAM);
    const q = p.toString();
    const url = q ? `${pathname}?${q}` : pathname;
    if (next) router.push(url, { scroll: false });
    else router.replace(url, { scroll: false });
  }, [router, pathname, search]);
  const setOpenKey = useCallback((key: string | null) => setOpen(key ? { cut: key } : null), [setOpen]);
  const setOpenPost = useCallback((id: string | null) => setOpen(id ? { post: id } : null), [setOpen]);
  const openCut = (openKey && cuts?.find((c) => keyOf(c) === openKey && canOpen(c))) || null;
  // A link to a cut that is gone: drop the stale parameter once the cuts have loaded.
  useEffect(() => {
    if (openKey && cuts && !openCut) setOpenKey(null);
  }, [openKey, cuts, openCut, setOpenKey]);

  if (cutsQ.isLoading || postsQ.isLoading) {
    return (
      <div className="flex flex-col gap-3 md:flex-row">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-24 md:h-[max(400px,calc(100vh-13rem))] md:min-w-[240px] md:flex-1 md:basis-0" />
        ))}
      </div>
    );
  }
  const columns = buildPipeline(cuts, postsQ.data?.posts ?? null, postsQ.data?.totals);
  return (
    <>
      <div className="flex flex-col gap-5 md:flex-row md:gap-3 md:overflow-x-auto md:pb-1 md:pr-1">
        {columns.map((col) => (
          <Column key={col.key} col={col} onOpen={setOpenKey} onOpenPost={setOpenPost} />
        ))}
      </div>
      <CutDrawer cut={openCut} onClose={() => setOpenKey(null)} onDone={refresh} />
      <PostDrawer
        brandId={brandId}
        postId={openPostId}
        posts={postsQ.data?.posts ?? []}
        cuts={cuts ?? []}
        onClose={() => setOpenPost(null)}
        onChanged={refresh}
      />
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
