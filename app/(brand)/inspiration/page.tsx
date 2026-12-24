"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AddCreatorForm } from "@/components/inspiration/add-creator-form";
import { CreatorChips } from "@/components/inspiration/creator-chips";
import { ReelPlayer } from "@/components/inspiration/reel-player";
import { ReelTile } from "@/components/inspiration/reel-tile";
import { SuggestedStrip } from "@/components/inspiration/suggested-strip";
import { useInspiration } from "@/components/inspiration/use-inspiration";
import { sortReels, type ReelSort } from "@/lib/inspiration/rank";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";

const SORTS: Array<{ value: ReelSort; label: string }> = [
  { value: "top", label: "Top" },
  { value: "newest", label: "Newest" },
];

/** Inspiration: outside creators this brand watches, and their reels ranked by how far they outran their audience. */
export default function InspirationPage() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  if (!brand) return <p className="text-sm text-muted-foreground">{brandsLoaded ? "No brand selected." : "Loading…"}</p>;
  // Keyed so a brand switch drops the filter.
  return <Inspiration key={brand.id} brandId={brand.id} />;
}

function Inspiration({ brandId }: { brandId: string }) {
  const list = useInspiration(brandId);
  // A Viewer looks but cannot add, approve or remove creators.
  const canEdit = useCan("edit");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState<ReelSort>("top");
  const [playing, setPlaying] = useState<string | null>(null);

  const accounts = list.data?.accounts ?? [];
  const approved = accounts.filter((a) => a.status === "approved");
  const suggested = accounts.filter((a) => a.status === "suggested");
  const filter = approved.some((a) => a.id === selected) ? selected : null;
  const reels = sortReels((list.data?.reels ?? []).filter((r) => !filter || r.accountId === filter), sort);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Inspiration</h2>
          <p className="mt-1 text-sm text-muted-foreground">Creators worth learning from, and their reels that did well for their audience size.</p>
        </div>
        {canEdit && <AddCreatorForm brandId={brandId} />}
      </div>

      {list.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : list.error ? (
        <div role="alert" className="flex items-center justify-between rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
          {(list.error as Error).message}
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : accounts.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          This tab collects reels from Instagram creators you want to learn from, ranked by how many views they got compared with the creator&apos;s followers.{" "}
          {canEdit ? "Add a creator above by their @handle or profile link. Only public Business and Creator accounts can be read." : "An Editor or Brand admin can add creators."}
        </div>
      ) : (
        <>
          {suggested.length > 0 && <SuggestedStrip brandId={brandId} accounts={suggested} canEdit={canEdit} />}
          {approved.length > 0 && (
            <>
              <CreatorChips brandId={brandId} accounts={approved} selected={filter} onSelect={setSelected} canEdit={canEdit} />
              <div className="flex justify-end gap-1" role="group" aria-label="Sort reels">
                {SORTS.map((s) => (
                  <Button key={s.value} size="sm" variant={sort === s.value ? "secondary" : "ghost"} aria-pressed={sort === s.value} onClick={() => setSort(s.value)}>
                    {s.label}
                  </Button>
                ))}
              </div>
              {reels.length === 0 ? (
                <p className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">No reels from the last 90 days yet.</p>
              ) : (
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {reels.map((r) => (
                    <li key={r.id}>
                      <ReelTile reel={r} onPlay={() => setPlaying(r.id)} />
                    </li>
                  ))}
                </ul>
              )}
              <ReelPlayer reels={reels} playingId={playing} onPlay={setPlaying} />
            </>
          )}
        </>
      )}
    </div>
  );
}
