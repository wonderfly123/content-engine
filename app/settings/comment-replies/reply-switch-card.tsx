"use client";

import { useSaveSettings } from "@/app/(brand)/comments/use-save-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import type { CommentReplySettings } from "@/lib/comment-replies/types";

/** The on/off switch and, while on, whether Nekter sends the replies itself. Each change is saved at once. */
export function ReplySwitchCard({ brandId, settings, canEdit }: { brandId: string; settings: CommentReplySettings; canEdit: boolean }) {
  const save = useSaveSettings(brandId);
  const locked = !canEdit || save.isPending;
  const auto = settings.mode === "auto";

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Reply to comments</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="comment-replies-on" className="text-sm font-medium">Reply to comments on Instagram</label>
          <Switch id="comment-replies-on" checked={settings.enabled} disabled={locked} onCheckedChange={(enabled) => save.mutate({ enabled })} />
        </div>
        {settings.enabled && (
          <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <label htmlFor="comment-replies-auto" className="text-sm font-medium">Auto reply</label>
                <p id="comment-replies-auto-detail" className="text-sm text-muted-foreground">
                  {auto
                    ? "Nekter posts each reply itself a minute or two after the comment."
                    : "Nekter writes each reply and waits under Comments for you to send, edit or dismiss it."}
                </p>
              </div>
              <Switch
                id="comment-replies-auto"
                aria-describedby="comment-replies-auto-detail"
                checked={auto}
                disabled={locked}
                onCheckedChange={(on) => save.mutate({ mode: on ? "auto" : "review" })}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Complaints, and questions Nekter has no facts for, are never answered automatically. They wait under Comments for a person.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
