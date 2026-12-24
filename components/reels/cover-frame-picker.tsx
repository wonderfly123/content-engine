"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { coverPhotoUrl } from "./picture-logic";
import { mediaUrl, patch } from "./shared";

/**
 * A video cut's frame cover: the chosen frame, and a button that saves the player's current frame straight away.
 * `coverAt` defaults to what the cut holds. `children` are extra buttons.
 */
export function CoverFramePicker({
  cut, videoRef, file, coverAt = cut.coverAt ?? null, canSave, disabled, onSaved, children,
}: {
  cut: ReelCutView;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  file: string;
  coverAt?: number | null;
  canSave: boolean;
  disabled?: boolean;
  onSaved?: (coverAt: number) => void;
  children?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (at: number) => patch(cut, { action: "save_cover", coverAt: at }).then(() => at),
    onSuccess: (at) => {
      onSaved?.(at);
      toast.success("Cover saved");
      // Returned, so the buttons stay busy until the cut shows the saved cover.
      return qc.invalidateQueries({ queryKey: ["reels"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = disabled || save.isPending;
  const photo = cut.coverAssetId ? coverPhotoUrl({ ref: cut.ref, coverAssetId: cut.coverAssetId }) : null;
  const shape = "aspect-[9/16] w-16 shrink-0 rounded-md";

  return (
    <div className="flex items-center gap-3">
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="Chosen cover photo" className={`${shape} bg-black object-cover`} />
      ) : coverAt === null ? (
        <div className={`${shape} flex items-center justify-center border border-dashed text-[10px] text-muted-foreground`}>none</div>
      ) : (
        <video key={coverAt} src={`${mediaUrl(cut, file)}#t=${coverAt.toFixed(2)}`} muted playsInline preload="metadata" className={`${shape} bg-black object-cover`} aria-label="Chosen cover frame" />
      )}
      <div className="flex flex-1 flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          {cut.coverAssetId ? "The cover is a photo from the library. Pause on a frame and press \"Use current frame\" to use the video instead."
            : coverAt === null ? "Pause the video on the frame you want as the cover."
            : `Cover at ${coverAt.toFixed(1)}s. Pause on another frame and press "Use current frame" to change it.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {canSave && (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate(Number((videoRef.current?.currentTime ?? 0).toFixed(2)))}>
                {save.isPending ? "Saving…" : "Use current frame"}
              </Button>
            </>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
