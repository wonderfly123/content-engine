"use client";

import { useEffect, useRef } from "react";
import { clipAt, type EditorClip } from "@/lib/reels/clips";
import type { ClipPlayer } from "./use-clip-player";

/** The bed goes this far down while a shot's own sound plays (workers/render/src/plan.ts DUCK_DB = 8 dB). */
const OWN_SOUND_BED_GAIN = 10 ** (-8 / 20);
/** The render's compressor pushes the bed well under a voice-over; one steady level stands in for it. */
const UNDER_VOICE_BED_GAIN = 0.3;
/** A shot keeps its own sound only between these speeds (the render corrects the tempo within them). */
const OWN_SOUND_SPEEDS = [0.5, 2] as const;
/** How far an audio file may drift from the clock while playing before it is moved back. */
const DRIFT_SECONDS = 0.25;

export interface ClipSoundSources {
  /** Link to the bed (or the uploaded video's audio) the render plays from 0; null for none. */
  audioSrc: string | null;
  /** Link to the voice-over; null for none. */
  voiceSrc: string | null;
  /** The cut has a bed: shots marked with their own sound play it on top, as the render mixes it. */
  bed: boolean;
  /** Silence the music and the shots' own sound (a voice-over is about to replace them). */
  muted?: boolean;
}

/**
 * The sound of a clip player: the bed (or the uploaded video's audio) and the voice-over play from 0 on the player's
 * clock in hidden <audio> elements, so a trim moves the pictures but not the music, as in the render. Shots that keep
 * their own sound are unmuted when there is a bed (without one the audio file already holds that sound). The bed is lowered
 * under such a shot and under the voice-over. Playing and pausing follow the player; a scrub moves both files at once.
 * This is a close stand-in for the render's mix, not the mix itself (no loudness normalising, a single ducking level).
 */
export function useClipSound(player: ClipPlayer, clips: EditorClip[], sources: ClipSoundSources) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceRef = useRef<HTMLAudioElement | null>(null);
  const { audioSrc, voiceSrc, bed, muted = false } = sources;
  const { time, playing, videoA, videoB } = player;

  useEffect(() => {
    const hit = clipAt(clips, time);
    const shot = hit ? clips[hit.index] : null;
    const own = Boolean(shot?.sound) && shot!.speed >= OWN_SOUND_SPEEDS[0] && shot!.speed <= OWN_SOUND_SPEEDS[1];
    // The picture's own sound only where it is not already inside the audio file.
    const ownAudible = own && bed && !muted;
    for (const v of [videoA.current, videoB.current]) if (v && v.muted === ownAudible) v.muted = !ownAudible;
    const audio = audioRef.current;
    if (audio) audio.volume = muted ? 0 : (voiceSrc ? UNDER_VOICE_BED_GAIN : 1) * (own && bed ? OWN_SOUND_BED_GAIN : 1);
    for (const el of [audio, voiceRef.current]) {
      if (!el) continue;
      if (playing) {
        if (el.paused) { el.currentTime = time; void el.play().catch(() => undefined); }
        else if (!el.seeking && Math.abs(el.currentTime - time) > DRIFT_SECONDS) el.currentTime = time;
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - time) > 0.05) el.currentTime = time;
      }
    }
  }, [time, playing, clips, bed, muted, voiceSrc, videoA, videoB]);

  // Nothing keeps playing once the player goes away.
  useEffect(() => {
    const els = [audioRef.current, voiceRef.current];
    return () => els.forEach((el) => el?.pause());
  }, [audioSrc, voiceSrc]);

  return { audioRef, voiceRef, audioSrc, voiceSrc };
}

/** The hidden elements `useClipSound` drives. */
export function ClipSoundTags({ sound }: { sound: ReturnType<typeof useClipSound> }) {
  return (
    <>
      {sound.audioSrc && <audio ref={sound.audioRef} src={sound.audioSrc} preload="auto" hidden />}
      {sound.voiceSrc && <audio ref={sound.voiceRef} src={sound.voiceSrc} preload="auto" hidden />}
    </>
  );
}
