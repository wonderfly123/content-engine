"use client";

import { useEffect, useState, use } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, Download, Heart } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { KindIcon, KIND_LABEL } from "@/components/assets/kind-icon";
import { AssetDetailNav } from "@/components/assets/asset-detail-nav";
import { AssetDetailEditor } from "@/components/assets/asset-detail-editor";
import { ArchiveDialog } from "@/components/assets/archive-dialog";
import { AssetAiCard } from "@/components/assets/asset-ai-card";
import { AssetPeopleChips } from "@/components/assets/asset-people-chips";
import type { AssetPersonChip } from "@/components/assets/people-types";
import { usePick } from "@/components/assets/use-pick";
import { formatDuration, type AssetRow } from "@/components/assets/asset-card";
import { isFinishedAsset, isPostedAsset } from "@/lib/assets/posted";
import { useCan } from "@/lib/stores/brand-store";
import { EVENT_TYPE_LABEL, ORIENTATION_LABEL, RIGHTS_LABEL, labelOf, monthLabel } from "../filters";

interface UsedByRow {
  draftId: string;
  channel: string;
  format: string;
  slotIndex: number;
  role: string;
}

type Load = { state: "loading" } | { state: "missing" } | { state: "ready"; asset: AssetRow; usedBy: UsedByRow[]; people: AssetPersonChip[]; suggested: AssetPersonChip[] };

function Preview({ asset }: { asset: AssetRow }) {
  const frame = "overflow-hidden rounded-lg border bg-muted";
  if (isPostedAsset(asset)) {
    // The media itself is not stored (storageUrl is the Instagram permalink): show the picture we kept, if any.
    return (
      <div className={`${frame} flex min-h-48 items-center justify-center`}>
        {asset.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.thumbnailUrl} alt={asset.label || "Posted"} className="max-h-[75vh] w-full object-contain" />
        ) : (
          <p className="p-6 text-sm text-muted-foreground">No preview kept.</p>
        )}
      </div>
    );
  }
  if (asset.kind === "video") {
    return (
      <div className={frame}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video key={asset.id} src={asset.storageUrl} poster={asset.thumbnailUrl ?? undefined} controls playsInline preload="metadata" className="max-h-[75vh] w-full bg-black object-contain" />
      </div>
    );
  }
  if (asset.kind === "audio") {
    return (
      <div className={`${frame} flex aspect-video items-center justify-center`}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio src={asset.storageUrl} controls className="w-full px-4" />
      </div>
    );
  }
  return <ImagePreview key={asset.id} asset={asset} frame={frame} />;
}

/** The picture; HEIC shows its JPEG (previewUrl), and a picture that fails to load falls back to the thumbnail. */
function ImagePreview({ asset, frame }: { asset: AssetRow; frame: string }) {
  const [src, setSrc] = useState(asset.previewUrl ?? asset.storageUrl);
  return (
    <div className={frame}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={asset.description || asset.label || "asset"}
        className="max-h-[75vh] w-full object-contain"
        onError={() => {
          if (asset.thumbnailUrl && src !== asset.thumbnailUrl) setSrc(asset.thumbnailUrl);
        }}
      />
    </div>
  );
}

/** One row of the facts list; a fact with no value is left out. */
function Fact({ label, children, small }: { label: string; children: React.ReactNode; small?: boolean }) {
  if (children == null || children === "" || children === false) return null;
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={small ? "break-all text-xs" : ""}>{children}</dd>
    </>
  );
}

function PickButton({ asset }: { asset: AssetRow }) {
  const [picked, toggle] = usePick(asset);
  return (
    <Button variant="outline" aria-pressed={picked} onClick={toggle}>
      <Heart className={`mr-1.5 h-4 w-4 ${picked ? "fill-rose-500 text-rose-500" : ""}`} aria-hidden />
      {picked ? "In my picks" : "Add to my picks"}
    </Button>
  );
}

export default function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const queryClient = useQueryClient();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoad({ state: "loading" });
    fetch(`/api/assets/${id}`)
      .then(async (r) => (r.ok ? ((await r.json()) as { asset: AssetRow; usedBy?: UsedByRow[]; people?: AssetPersonChip[]; suggested?: AssetPersonChip[] }) : null))
      .then((d) => {
        if (cancelled) return;
        setLoad(d ? { state: "ready", asset: { ...d.asset, tags: d.asset.tags ?? [] }, usedBy: d.usedBy ?? [], people: d.people ?? [], suggested: d.suggested ?? [] } : { state: "missing" });
      })
      .catch(() => !cancelled && setLoad({ state: "missing" }));
    return () => {
      cancelled = true;
    };
  }, [id]);

  // A Viewer looks and downloads: the fields are read-only and there is no pick, archive or delete.
  const canEdit = useCan("edit");

  async function archive(asset: AssetRow) {
    setArchiving(true);
    const res = await fetch(`/api/assets/${id}`, { method: "DELETE" }).catch(() => null);
    setArchiving(false);
    if (!res?.ok) return toast.error("Could not archive");
    setConfirmArchive(false);
    toast.success("Archived");
    setLoad((l) => (l.state === "ready" ? { ...l, asset: { ...asset, archived: true } } : l));
    void queryClient.invalidateQueries({ queryKey: ["assets"] });
  }

  if (load.state === "loading") {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <AssetDetailNav currentId={id} />
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }
  if (load.state === "missing") {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <AssetDetailNav currentId={id} />
        <p className="text-sm text-muted-foreground">This asset was not found.</p>
      </div>
    );
  }

  const { asset, usedBy, people, suggested } = load;
  const posted = isPostedAsset(asset);
  const finished = isFinishedAsset(asset);
  const instagramUrl = posted && /^https?:\/\//i.test(asset.storageUrl) ? asset.storageUrl : null;
  const from = finished ? asset.aiJson?.finishedFrom : undefined;
  const sourceIds = from?.sourceAssetIds ?? [];
  const clipCount = Math.max(from?.clipCount ?? 0, sourceIds.length);
  const setAsset = (a: AssetRow) => setLoad({ state: "ready", asset: a, usedBy, people, suggested });

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <AssetDetailNav currentId={id} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-3">
          <Preview asset={asset} />
          {/* Everyone who can see the asset can download it; the server answers 404 for anything without a stored file. */}
          {!posted && (
            <Button asChild variant="outline" size="sm" className="w-fit">
              <a href={`/api/assets/${asset.id}/download`} download>
                <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Download
              </a>
            </Button>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <Fact label="Type">
              <span className="inline-flex items-center gap-1.5">
                <KindIcon kind={asset.kind} /> {KIND_LABEL[asset.kind]}
              </span>
              {asset.archived && <Badge variant="secondary" className="ml-2">Archived</Badge>}
            </Fact>
            {(finished || posted) && <Fact label="Status">{posted ? "Posted" : "Finished"}</Fact>}
            <Fact label="Event">
              {asset.eventName ? `${asset.eventName}${asset.eventDate ? ` · ${asset.eventDate}` : asset.eventMonth ? ` · ${monthLabel(asset.eventMonth)}` : ""}` : ""}
            </Fact>
            <Fact label="Client">{asset.client}</Fact>
            <Fact label="Event type">{labelOf(EVENT_TYPE_LABEL, asset.eventType)}</Fact>
            <Fact label="Usage rights">{asset.eventName ? labelOf(RIGHTS_LABEL, asset.usageRights ?? "unset") : ""}</Fact>
            <Fact label="Captured">{asset.capturedAt ? new Date(asset.capturedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : ""}</Fact>
            <Fact label="Orientation">{labelOf(ORIENTATION_LABEL, asset.orientation)}</Fact>
            <Fact label="Dimensions">{asset.width && asset.height ? `${asset.width}×${asset.height}` : ""}</Fact>
            <Fact label="Duration">{asset.durationSec != null ? formatDuration(asset.durationSec) : ""}</Fact>
            {finished && clipCount > 0 && (
              <Fact label="Made from">
                {sourceIds.length > 0 ? (
                  <Link href={`/assets?${sourceIds.map((i) => `assetId=${i}`).join("&")}`} className="underline-offset-2 hover:underline">
                    {clipCount} {clipCount === 1 ? "clip" : "clips"}
                  </Link>
                ) : (
                  `${clipCount} ${clipCount === 1 ? "clip" : "clips"}`
                )}
              </Fact>
            )}
            <Fact label={finished ? "Posted as" : "Used by"}>{finished ? (usedBy.length ? usedBy.map((u) => `${u.channel} ${u.format}`).join(", ") : "Not posted yet") : `${asset.usageCount ?? usedBy.length} draft(s)`}</Fact>
          </dl>
          {instagramUrl && (
            <a href={instagramUrl} target="_blank" rel="noopener noreferrer" className="inline-block text-sm underline-offset-2 hover:underline">
              View on Instagram
            </a>
          )}
          {usedBy.length > 0 && (
            <ul className="rounded-lg border text-sm">
              {usedBy.map((u) => (
                <li key={`${u.draftId}-${u.slotIndex}`} className="border-b px-3 py-2 last:border-b-0">
                  <Link href={`/drafts/${u.draftId}`} className="hover:underline">
                    {u.channel}/{u.format}
                  </Link>{" "}
                  · slot {u.slotIndex} · {u.role}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-4">
          {asset.kind !== "logo" && !finished && !posted && <AssetAiCard asset={asset} onChange={setAsset} />}
          <fieldset disabled={!canEdit} className="contents">
            <AssetPeopleChips key={asset.id} brandId={asset.brandId} assetId={asset.id} initial={people} initialSuggested={suggested} />
          </fieldset>
          <AssetDetailEditor key={`${asset.id}-${asset.taggedAt ?? ""}`} asset={asset} onSaved={setAsset} />
          {canEdit && (
            <div className="flex flex-wrap gap-2 border-t pt-4">
              <PickButton asset={asset} />
              {!asset.archived && (
                <Button variant="outline" onClick={() => setConfirmArchive(true)}>
                  <Archive className="mr-1 h-4 w-4" aria-hidden />
                  Archive
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {confirmArchive && <ArchiveDialog busy={archiving} onClose={() => setConfirmArchive(false)} onConfirm={() => void archive(asset)} />}
    </div>
  );
}
