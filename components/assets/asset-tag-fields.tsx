"use client";

import { X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { TagPicker } from "@/components/ui/tag-picker";

interface Props {
  groups: Record<string, string[]>;
  meanings?: Record<string, string>;
  picked: string[];
  onPickedChange: (tags: string[]) => void;
  /** Tags on the asset that are not on the brand's list: they can be taken off, never added. */
  other: string[];
  onRemoveOther: (tag: string) => void;
}

/** The tags of an asset: a picker over the brand's fixed list, and a small "Other" row for older tags that are not on it. */
export function AssetTagFields({ groups, meanings, picked, onPickedChange, other, onRemoveOther }: Props) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="asset-tags">Tags</Label>
      <TagPicker id="asset-tags" groups={groups} meanings={meanings} value={picked} onChange={onPickedChange} placeholder="Choose from the tag list" />
      {other.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Other</span>
          <ul className="flex flex-wrap gap-1.5" aria-label="Other tags">
            {other.map((t) => (
              <li key={t} className="flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5">
                {t}
                <button type="button" aria-label={`Remove ${t}`} className="rounded-full hover:text-destructive" onClick={() => onRemoveOther(t)}>
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
