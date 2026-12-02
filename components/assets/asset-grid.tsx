"use client";

import { Fragment } from "react";
import { AssetCard, type AssetRow } from "./asset-card";
import { GRID_SIZE_CLASS, type GridSize } from "@/lib/assets/grid-size";
import { saveAssetNav } from "./asset-nav";

interface Props {
  assets: AssetRow[];
  size?: GridSize;
  /** The library page's query string, remembered for the detail page's Back link. */
  query?: string;
  hasMore?: boolean;
  emptyMessage?: string;
  selected?: ReadonlySet<string>;
  onSelect?: (asset: AssetRow, shift: boolean) => void;
}

export function AssetGrid({ assets, size = "medium", query = "", hasMore = false, emptyMessage = "No assets yet.", selected, onSelect }: Props) {
  if (assets.length === 0) {
    return <div className="flex items-center justify-center rounded-lg border border-dashed p-10 text-sm text-muted-foreground">{emptyMessage}</div>;
  }
  const firstSimilar = assets.findIndex((a) => a.match === "similar");
  return (
    <>
      <div className={`grid gap-3 ${GRID_SIZE_CLASS[size]}`}>
        {assets.map((a, i) => (
          <Fragment key={a.id}>
            {i === firstSimilar && (
              <div role="separator" className="col-span-full flex items-center gap-3 py-1 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" aria-hidden />
                Similar results
                <span className="h-px flex-1 bg-border" aria-hidden />
              </div>
            )}
            <AssetCard compact={size === "small"} asset={a} onOpen={() => saveAssetNav({ ids: assets.map((x) => x.id), query, hasMore })} selected={selected?.has(a.id)} selecting={(selected?.size ?? 0) > 0} onSelect={onSelect} />
          </Fragment>
        ))}
      </div>
    </>
  );
}
