"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { MAX_GUIDANCE } from "@/lib/comment-replies/types";
import { commentRepliesRequest } from "@/app/(brand)/comments/api";
import { withSaved, type CommentPages } from "@/app/(brand)/comments/cache";

const PLACEHOLDER = [
  "Keep it to one line. Thank people by first name when it shows.",
  "If someone asks about booking, tell them to send a DM.",
  "No emoji except 🥥.",
].join("\n");

/** How this brand answers, in the admin's own words. */
export function GuidanceCard({ brandId, brandName, saved, canEdit }: { brandId: string; brandName: string; saved: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["comment-replies", brandId];
  // null: nothing typed, so the box follows what is saved.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  const dirty = value !== saved;

  const save = useMutation({
    mutationFn: (guidance: string) => commentRepliesRequest(brandId, { guidance }),
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onSuccess: (next, sent) => {
      qc.setQueryData<CommentPages>(key, (old) => old && withSaved(old, next));
      setDraft((current) => (current === sent ? null : current));
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">
          <label htmlFor="comment-replies-guidance">How {brandName} answers</label>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <Textarea
          id="comment-replies-guidance"
          rows={5}
          value={value}
          maxLength={MAX_GUIDANCE}
          placeholder={PLACEHOLDER}
          disabled={!canEdit}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="flex justify-between gap-3 text-xs text-muted-foreground">
          <p>Used together with this brand&apos;s Persona &amp; Voice.</p>
          {value.length >= MAX_GUIDANCE - 200 && (
            <span className="tabular-nums">{value.length} / {MAX_GUIDANCE}</span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Nekter also learns from the replies you edit and write yourself.</p>
        {canEdit && (
          <Button className="self-start" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
