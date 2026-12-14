"use client";

import { useCallback, useEffect } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Maximize2 } from "lucide-react";
import { useBrandStore } from "@/lib/stores/brand-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { CutLane, LazyPicture, LazyVideo } from "@/components/reels/cut-lane";
import { isPicture, pictureSubtitle, slideUrl, THUMB_NAME } from "@/components/reels/picture-logic";
import { FinalReviewTabs } from "@/components/organic/final-review-tabs";
import { CutPanel, cutSubtitle as subtitle, queueNote } from "@/components/organic/cut-panel";
import { footageUrl, keyOf, mediaUrl } from "@/components/reels/shared";
import { useWriteMissingScripts } from "@/components/reels/use-voice-script";
import { asksForVoiceOver, cutFromParams, humanizeJob, withCut } from "@/lib/reels/cut-display";
import { canOpen, claudeQueueCount, listedOn, stageOrder } from "@/lib/reels/review-lists";
import { usePendingAccepts, withPendingAccepts } from "@/lib/reels/pending-accepts";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { HoverTip } from "@/components/ui/hover-tip";

// The review pipeline for every brand, whether Chats is on or off: one tile per cut (one `reel_cuts` row each), for any
// member who reaches the brand. What a cut offers here (voice-over, opening text, Edit clips) follows its flags.
// Which cuts each page lists is in lib/reels/review-lists.ts: an accepted cut being finished in the background leaves
// Review and edit at once and shows in Final review as a tile that cannot be opened until its video lands.
const STAGES = {
  // Sent-back cuts, read-only: Claude is making the changes and each one returns to Review and edit with a new version.
  claude: { title: "Claude queue" },
  cuts: { title: "Review and edit" },
  final: { title: "Final review" },
} as const;
type StageKey = keyof typeof STAGES;

const TILE_ACTION: Record<string, string> = { cut_review: "Review and edit", voiceover: "Review and edit", final_review: "Review and schedule", editing: "With the editor", scheduled: "Scheduled" };
const inFirstReview = (cut: ReelCutView) => cut.stage === "cut_review" || cut.stage === "voiceover";
/** The tile's video: while a render is in flight, the first shot of the edit straight from the library footage (the live clips); otherwise the cut's own file. */
const tileVideo = (cut: ReelCutView) => {
  const first = cut.rendering ? cut.pendingClips?.[0] : undefined;
  return first ? `${footageUrl(cut, first.file)}#t=${(first.in + 0.05).toFixed(2)}` : `${mediaUrl(cut, cut.final ?? cut.preview)}#t=${(cut.coverAt ?? 1).toFixed(2)}`;
};
export default function InstagramPipelinePage() {
  const params = useParams<{ stage: string }>();
  const stageKey: StageKey = params.stage in STAGES ? (params.stage as StageKey) : "cuts";
  const stage = STAGES[stageKey];
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["reels"] });
  // The open cut lives in the address (?cut=<ref>), so a link opens it, a reload keeps it and closing removes it.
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

  const { data, isPending } = useQuery({
    queryKey: ["reels", brand?.slug],
    queryFn: async () => {
      const res = await fetch(`/api/reels?brand=${encodeURIComponent(brand!.slug)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { cuts: ReelCutView[] }).cuts;
    },
    enabled: Boolean(brand?.slug),
    // Faster while a saved clip edit is rendering, so the new video shows soon after it lands.
    refetchInterval: (q) => (q.state.data?.some((c) => c.rendering || c.finishing || c.preparing?.length) ? 5_000 : 15_000),
  });

  // Still loading until the brand is known and its cuts have arrived (a query waiting on the brand is not "empty").
  const isLoading = isPending && (!brandsLoaded || Boolean(brand?.slug));
  useWriteMissingScripts(data ?? [], refresh);
  // A cut sent back from the first review is with the editor: it leaves this list until the editor clears the notes.
  // An Accept in flight shows as already accepted (lib/reels/pending-accepts.ts), so the cut leaves this list at once.
  const accepting = usePendingAccepts();
  const shown = withPendingAccepts(data ?? [], accepting);
  const inClaudeQueue = stageKey === "cuts" ? claudeQueueCount(shown) : 0;
  const cuts = shown.filter((c) => listedOn(stageKey, c));
  // Stage first, then job; within a job the cuts keep the order the editor listed them in (the sort is stable).
  cuts.sort((a, b) => stageOrder(stageKey, a) - stageOrder(stageKey, b) || a.job.localeCompare(b.job));
  // The dialog follows the list: when a cut leaves this stage (approved, sent back), it closes by itself. A cut being
  // finished in the background cannot be opened until its video lands.
  const openCut = cuts.find((c) => keyOf(c) === openKey && canOpen(c)) ?? null;
  // One section per job (project), never per video length.
  const jobs = [...new Set(cuts.map((c) => c.job))].sort((x, y) => x.localeCompare(y));
  // A link to a cut that is gone (or in another stage) just shows the list: drop the stale parameter once the list has loaded.
  useEffect(() => {
    if (openKey && data && !openCut) setOpenKey(null);
  }, [openKey, data, openCut, setOpenKey]);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-0 md:p-6">
      <header>
        <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
        <h1 className="text-2xl font-semibold">{stage.title}</h1>
        {stageKey === "final" && <FinalReviewTabs active="videos" />}
        {inClaudeQueue > 0 && <p className="mt-1 text-sm text-muted-foreground"><Link href="/instagram/claude" className="underline underline-offset-2">{inClaudeQueue} in the Claude queue</Link></p>}
      </header>

      {isLoading && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">{openKey ? "Opening the video…" : "Loading cuts…"}</CardContent>
        </Card>
      )}
      {!isLoading && cuts.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            {stageKey === "claude" ? "Nothing in the Claude queue." : `Nothing here for ${brand?.name ?? "this brand"} yet. Cuts and posts show up here when they are sent for review.`}
          </CardContent>
        </Card>
      )}

      {jobs.map((job) => (
      <CutLane
        key={job}
        title={humanizeJob(job)}
        hint={job}
        items={cuts.filter((c) => c.job === job)}
        itemKey={keyOf}
        renderItem={(cut) => (
          <Card className="overflow-hidden transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-1 hover:shadow-[0_0_0_2px_rgb(251_146_60),0_10px_28px_-6px_rgb(249_115_22_/_0.55)] focus-within:shadow-[0_0_0_2px_rgb(251_146_60)] motion-reduce:transition-none motion-reduce:hover:translate-y-0">
            <CardContent className="flex flex-col gap-2 p-3">
              <button type="button" onClick={() => setOpenKey(keyOf(cut))} disabled={!canOpen(cut)} className="relative block w-full cursor-pointer rounded-md outline-none disabled:cursor-default" aria-label={canOpen(cut) ? `Open ${cut.title}` : `${cut.title}: finishing your video`}>
                {isPicture(cut)
                  ? <LazyPicture thumb={slideUrl(cut, THUMB_NAME)} fallback={slideUrl(cut, cut.slides[0] ?? "slide-01.jpg")} alt={`${cut.title}: ${pictureSubtitle(cut)}`} />
                  : <LazyVideo src={tileVideo(cut)} />}
                {/* The editor marked this cut for the reviewer's own voice and none is recorded yet. */}
                {!isPicture(cut) && inFirstReview(cut) && !cut.finishing && asksForVoiceOver(cut) && <Badge className="absolute right-2 top-2">Voice-over</Badge>}
                {cut.finishing
                  ? <Badge variant="outline" className="absolute bottom-2 left-2 bg-background/80">Finishing your video</Badge>
                  : cut.rendering && <Badge variant="outline" className="absolute bottom-2 left-2 bg-background/80">Rendering your edit</Badge>}
              </button>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <HoverTip content={cut.title}><p className="line-clamp-2 break-words text-sm font-medium">{cut.title}</p></HoverTip>
                  <p className="truncate text-xs text-muted-foreground">{subtitle(cut)}</p>
                  {stageKey === "claude" && queueNote(cut) && <p className="line-clamp-3 text-xs text-muted-foreground">{queueNote(cut)}</p>}
                </div>
                {canOpen(cut) && (
                  <button type="button" onClick={() => setOpenKey(keyOf(cut))} className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Expand ${cut.title}`}>
                    <Maximize2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
              {canOpen(cut)
                ? <Button size="sm" className="h-auto min-h-8 cursor-pointer whitespace-normal py-1.5 text-xs sm:text-sm" variant={cut.stage === "editing" || cut.stage === "scheduled" ? "outline" : "default"} onClick={() => setOpenKey(keyOf(cut))}>{stageKey === "claude" ? "Open" : TILE_ACTION[cut.stage] ?? "Open"}</Button>
                : <Button size="sm" className="h-auto min-h-8 whitespace-normal py-1.5 text-xs sm:text-sm" variant="outline" disabled>Finishing your video</Button>}
            </CardContent>
          </Card>
        )}
      />
      ))}

      <Dialog open={Boolean(openCut)} onOpenChange={(o) => { if (!o) setOpenKey(null); }}>
        <DialogContent className="max-h-[94vh] w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-4xl">
          {openCut && <CutPanel cut={openCut} onDone={refresh} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
