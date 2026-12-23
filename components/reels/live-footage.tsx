"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { totalSeconds, type Clip, type EditorClip } from "@/lib/reels/clips";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { footageUrl } from "./shared";
import { useClipPlayer } from "./use-clip-player";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The current video's shots, once every library web copy they play is ready; null until then (asked again every few seconds). */
export function useLiveClips(cut: ReelCutView, enabled: boolean): EditorClip[] | null {
  const query = useQuery({
    queryKey: ["reel-live-clips", cut.ref, cut.version],
    queryFn: async () => {
      const res = await fetch(`/api/reels/clips?ref=${encodeURIComponent(cut.ref)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { clips?: Array<Clip & { max: number }>; footage?: Array<{ id: string; ready: boolean }>; error?: string };
      if (!res.ok || !body.clips) throw new Error(body.error ?? `HTTP ${res.status}`);
      const waiting = new Set((body.footage ?? []).filter((f) => !f.ready).map((f) => f.id));
      return { clips: body.clips.map((c, i): EditorClip => ({ ...c, key: `l${i}` })), ready: !body.clips.some((c) => waiting.has(c.file)) };
    },
    enabled,
    staleTime: Infinity,
    refetchInterval: (q) => (enabled && q.state.data && !q.state.data.ready ? 5000 : false),
  });
  return enabled && query.data?.ready ? query.data.clips : null;
}

/**
 * The clean library footage over the video, following it: the video underneath stays the clock and the sound (so the
 * voice recorder, notes and mute keep working on it), and the clip editor's player shows the same moment of the shots,
 * which have no words in them.
 */
export function LiveFootage({ cut, clips, videoRef, onToggle }: { cut: ReelCutView; clips: EditorClip[]; videoRef: React.RefObject<HTMLVideoElement | null>; onToggle: () => void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const srcOf = useCallback((file: string) => footageUrl(cut, file), [cut.ref]);
  const player = useClipPlayer(clips, srcOf);
  const latest = useRef(player);
  latest.current = player;
  const total = useMemo(() => totalSeconds(clips), [clips]);

  useEffect(() => {
    let frame = 0;
    let running = false;
    const tick = () => {
      const video = videoRef.current;
      const p = latest.current;
      if (video) {
        const t = Math.min(video.currentTime, total);
        const run = !video.paused && !video.ended && t < total - 0.1;
        if (run !== running) {
          running = run;
          p.seek(t);
          if (run) p.toggle();
          else p.pause();
        } else if (Math.abs(p.time - t) > (run ? 0.25 : 0.02)) p.seek(t);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [videoRef, total]);

  return (
    <div className="absolute inset-0 cursor-pointer overflow-hidden rounded-md bg-black" onClick={onToggle} role="presentation">
      <video ref={player.videoA} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover" />
      <video ref={player.videoB} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover opacity-0" />
    </div>
  );
}

/** Play, pause and position for the video while the footage covers its own controls. */
export function LiveControls({ videoRef, time, duration }: { videoRef: React.RefObject<HTMLVideoElement | null>; time: number; duration: number }) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const read = () => setPlaying(!video.paused);
    read();
    video.addEventListener("play", read);
    video.addEventListener("pause", read);
    return () => { video.removeEventListener("play", read); video.removeEventListener("pause", read); };
  }, [videoRef]);
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => togglePlay(videoRef.current)} aria-label={playing ? "Pause" : "Play"}>
        {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
      </Button>
      <input type="range" min={0} max={Math.max(duration, 0.1)} step={0.05} value={Math.min(time, duration)} aria-label="Position in the video" className="min-w-0 flex-1"
        onChange={(e) => { const v = videoRef.current; if (v) { v.pause(); v.currentTime = Number(e.target.value); } }} />
      <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">{clock(time)} / {clock(duration)}</span>
    </div>
  );
}

export function togglePlay(video: HTMLVideoElement | null): void {
  if (!video) return;
  if (video.paused) void video.play().catch(() => undefined);
  else video.pause();
}
