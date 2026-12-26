"use client";

import { Switch } from "@/components/ui/switch";
import type { ReplyMode } from "@/lib/comment-replies/types";
import { useSaveSettings } from "./use-save-settings";

/** The Auto reply switch in the Comments header; everyone else reads where it stands. */
export function AutoReplyToggle({ brandId, mode, canEdit }: { brandId: string; mode: ReplyMode; canEdit: boolean }) {
  const save = useSaveSettings(brandId);
  const auto = mode === "auto";
  if (!canEdit) return <p className="text-sm text-muted-foreground">Auto reply is {auto ? "on" : "off"}</p>;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="comments-auto-reply" className="text-sm font-medium">Auto reply</label>
      <Switch id="comments-auto-reply" checked={auto} disabled={save.isPending} onCheckedChange={(on) => save.mutate({ mode: on ? "auto" : "review" })} />
    </div>
  );
}
