"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EditorClip } from "@/lib/reels/clips";
import type { CaptionWindow } from "@/lib/reels/captions";
import type { HookPlacement } from "@/lib/reels/hook-placement";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { DEFAULT_TEXT_WIDTH, type HookStyle } from "@/lib/reels/text-style";
import { CaptionsOverlay } from "./captions-step";
import { HookOverlay } from "./hook-overlay";
import { footageUrl, mediaUrl } from "./shared";
import { useClipPlayer } from "./use-clip-player";
import { ClipSoundTags, useClipSound } from "./use-clip-sound";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Seconds since the edit was saved, counting up once a second. */
function useElapsed(since: string): number {
  const start = Date.parse(since);
  const read = () => (Number.isFinite(start) ? Math.max(0, Math.floor((Date.now() - start) / 1000)) : 0);
  const [seconds, setSeconds] = useState(read);
  useEffect(() => {
    setSeconds(read());
    const timer = setInterval(() => setSeconds(read()), 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since]);
  return seconds;
}

/** The captions the render in flight burns in, in the shape CaptionsOverlay draws (every line is its own window). */
function captionsOf(cut: ReelCutView) {
  const c = cut.pendingEdit?.captions;
  if (!c) return null;
  const windows: CaptionWindow[] = c.lines.map((l, line) => ({ line, from: l.from, to: l.to }));
  return { draft: { on: true, style: { y: c.y, size: c.size, color: c.color, width: c.width ?? DEFAULT_TEXT_WIDTH }, texts: c.lines.map((l) => l.text) }, windows };
}

interface Props {
  cut: ReelCutView;
  /** The opening text as the reviewer has it now, drawn over the video; null for none. */
  hook: { text: string; placement: HookPlacement; style: HookStyle } | null;
  /** A voice-over is going to replace the music: keep the preview silent. */
  muted?: boolean;
}

/**
 * Plays the edit that is being rendered, straight from the library footage, so the reviewer sees and hears it at once
 * instead of the old video: the same clip player as Edit clips, with the sound the render will mix (use-clip-sound.tsx).
 * A label says the final video is still being made and for how long. The opening text and the captions are drawn over
 * it (the captions as that render burns them). The cut's own refetch swaps this for the new video when it lands.
 */
export function PendingEditPlayer({ cut, hook, muted = false }: Props) {
  const list = cut.pendingClips;
  const sig = JSON.stringify(list);
  const clips = useMemo<EditorClip[]>(() => (list ?? []).map((c, i) => ({ ...c, key: `p${i}`, max: c.in + c.dur })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sig]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const srcOf = useCallback((file: string) => footageUrl(cut, file), [cut.ref]);
  const player = useClipPlayer(clips, srcOf);
  const sound = useClipSound(player, clips, {
    audioSrc: cut.cloudSound ? mediaUrl(cut, "audio") : null,
    voiceSrc: cut.cloudSound?.voice ? mediaUrl(cut, "voice") : null,
    bed: Boolean(cut.cloudSound?.bed),
    muted,
  });
  const elapsed = useElapsed(cut.rendering ?? "");
  const total = clips.reduce((sum, c) => sum + c.dur / c.speed, 0);
  const captions = captionsOf(cut);

  return (
    <div className="flex flex-col gap-2">
      <div className="relative mx-auto w-full max-w-[calc(70dvh*9/16)]" style={{ containerType: "inline-size" }}>
        <div className="relative aspect-[9/16] w-full cursor-pointer overflow-hidden rounded-md bg-black" onClick={player.toggle} role="presentation">
          <video ref={player.videoA} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover" />
          <video ref={player.videoB} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover opacity-0" />
        </div>
        {hook && player.time < hook.placement.seconds && (
          <HookOverlay text={hook.text} x={hook.placement.x} y={hook.placement.y} size={hook.style.size} width={hook.style.width} color={hook.style.color} />
        )}
        {captions && <CaptionsOverlay draft={captions.draft} windows={captions.windows} time={player.time} />}
        <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/70 px-2.5 py-1 text-xs text-white tabular-nums">
          Your edit · making the final video · {clock(elapsed)}
        </span>
        <ClipSoundTags sound={sound} />
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"}>
          {player.playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
        </Button>
        <input type="range" min={0} max={Math.max(total, 0.1)} step={0.05} value={Math.min(player.time, total)} onChange={(e) => { player.pause(); player.seek(Number(e.target.value)); }}
          aria-label="Position in your edit" className="min-w-0 flex-1" />
        <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">{clock(player.time)} / {clock(total)}</span>
      </div>
      <p className="sr-only" role="status">Your edit is playing from the original footage while the final video is made. It is swapped in when it is ready.</p>
    </div>
  );
}
