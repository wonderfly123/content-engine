"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import { pendingKeys, tagReducer, TAG_POLL_INTERVAL_MS, type TagTracks, type TagTrackState } from "@/lib/assets/tagging-poll";

const AT_ONCE = 4;

/**
 * Follows the tagging of files just added: every few seconds asks the server (GET /api/assets/[id]) how each pending
 * one is doing, for up to three minutes, then stops. Polling stops on its own when nothing is pending and when the
 * component using it unmounts (the panel closes). `onSettled` runs once per file when it stops being pending.
 */
export function useTaggingPoll(onSettled: (key: string, state: TagTrackState) => void): { tracks: TagTracks; track: (key: string, assetId: string) => void } {
  const [tracks, dispatch] = useReducer(tagReducer, {} as TagTracks);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const told = useRef(new Set<string>());

  const track = useCallback((key: string, assetId: string) => dispatch({ type: "track", key, assetId, now: Date.now() }), []);

  // Tell the owner once per settled file (the grid then picks up the title and thumbnail).
  useEffect(() => {
    for (const [key, t] of Object.entries(tracks)) {
      if (t.state !== "pending" && !told.current.has(key)) {
        told.current.add(key);
        settledRef.current(key, t.state);
      }
    }
  }, [tracks]);

  const waiting = pendingKeys(tracks).length > 0;
  useEffect(() => {
    if (!waiting) return;
    const ctrl = new AbortController();
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        dispatch({ type: "expire", now: Date.now() });
        const keys = pendingKeys(tracksRef.current);
        for (let i = 0; i < keys.length && !ctrl.signal.aborted; i += AT_ONCE) {
          await Promise.all(
            keys.slice(i, i + AT_ONCE).map(async (key) => {
              const t = tracksRef.current[key];
              if (!t) return;
              try {
                const res = await fetch(`/api/assets/${t.assetId}`, { signal: ctrl.signal, cache: "no-store" });
                if (res.status === 404) return dispatch({ type: "result", key, describeStatus: null, now: Date.now() });
                if (!res.ok) return; // a hiccup: try again next time
                const body = (await res.json()) as { asset?: { describeStatus?: string | null } };
                dispatch({ type: "result", key, describeStatus: body.asset?.describeStatus ?? null, now: Date.now() });
              } catch {
                /* offline or aborted: try again next time */
              }
            }),
          );
        }
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), TAG_POLL_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      ctrl.abort();
    };
  }, [waiting]);

  return { tracks, track };
}
