"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/stores/brand-store";
import { needsReview, type AssetRow } from "./asset-card";

const FACES: Record<string, string> = { true: "Yes", partial: "Partly", false: "No" };

/** The note the AI left, without the technical check it appends. */
const plainNote = (note: string | undefined): string => (note ? note.split("[validation]")[0].trim() : "");

/** What the AI said about the asset besides how it was shot (that is on the dropdowns): its note, what it is good for, faces, when it was tagged, and "Tag again". */
export function AssetAiCard({ asset, onChange }: { asset: AssetRow; /** Gets the asset again after "Tag again" (pending first, then the finished answer). */ onChange?: (asset: AssetRow) => void }) {
  const ai = asset.aiJson ?? null;
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = asset.describeStatus === "pending";
  const canEdit = useCan("edit", asset.brandId);

  // While the AI works, look again every few seconds (only when the page can take the new row).
  useEffect(() => {
    if (!pending || !onChange) return;
    const timer = setInterval(() => {
      void fetch(`/api/assets/${asset.id}`)
        .then(async (r) => (r.ok ? ((await r.json()) as { asset: AssetRow }) : null))
        .then((d) => {
          if (d && d.asset.describeStatus !== "pending") {
            onChange({ ...d.asset, tags: d.asset.tags ?? [] });
            void queryClient.invalidateQueries({ queryKey: ["assets"] });
          }
        })
        .catch(() => undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [pending, onChange, asset.id, queryClient]);

  async function tagAgain() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/assets/${asset.id}/retag`, { method: "POST" });
      if (!res.ok) throw new Error();
      onChange?.({ ...asset, describeStatus: "pending", describeError: null });
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    } catch {
      setError("Could not start tagging. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (pending) {
    return (
      <p className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> The AI is tagging this asset. {onChange ? "This updates by itself." : "Reload in a minute."}
      </p>
    );
  }
  const failed = needsReview(asset);
  const note = plainNote(ai?.agentNotes);
  const faces = ai?.facesVisible && FACES[ai.facesVisible] ? FACES[ai.facesVisible] : null;
  if (!failed && !note && !faces && !ai?.useCases?.length && !asset.taggedAt) return null;

  return (
    <section aria-label="AI notes" className="space-y-3 rounded-lg border p-3">
      {failed && (
        <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>Needs review{asset.describeError ? `: ${asset.describeError}` : ": the AI found no tags."}</span>
        </p>
      )}
      {failed && canEdit && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void tagAgain()}>
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
            Tag again
          </Button>
          {error && <span className="text-xs text-muted-foreground">{error}</span>}
        </div>
      )}
      {note && <p className="whitespace-pre-wrap rounded bg-muted/60 p-2 text-sm">{note}</p>}
      {ai?.useCases && ai.useCases.length > 0 && (
        <p className="text-sm">
          <span className="text-muted-foreground">Good for: </span>
          {ai.useCases.map((u) => u.replace(/_/g, " ")).join(", ")}
        </p>
      )}
      {faces && (
        <p className="text-sm">
          <span className="text-muted-foreground">Faces: </span>
          {faces}
        </p>
      )}
      {asset.taggedAt && <p className="text-xs text-muted-foreground">Tagged {new Date(asset.taggedAt).toLocaleDateString("en-US", { dateStyle: "medium" })}</p>}
    </section>
  );
}
