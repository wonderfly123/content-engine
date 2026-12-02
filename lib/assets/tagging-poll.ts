/**
 * What the upload panel knows about each added file's tagging, as a pure reducer (no React, no network).
 * A file whose tagging was "pending" when it landed is tracked; each poll of its asset moves it to done, failed or
 * none (not tagged), or to "slow" once it has waited past TAG_POLL_MAX_MS. Anything but "pending" is settled.
 */
export const TAG_POLL_INTERVAL_MS = 4_000;
export const TAG_POLL_MAX_MS = 3 * 60_000;

export type TagTrackState = "pending" | "done" | "failed" | "none" | "slow";

export interface TagTrack {
  assetId: string;
  startedAt: number;
  state: TagTrackState;
}

export type TagTracks = Readonly<Record<string, TagTrack>>;

export type TagAction =
  | { type: "track"; key: string; assetId: string; now: number }
  /** An asset's describeStatus from the server; `null` = the asset is not tagged (or is gone). */
  | { type: "result"; key: string; describeStatus: string | null; now: number }
  /** Still-pending files that have waited too long give up. */
  | { type: "expire"; now: number }
  | { type: "untrack"; key: string }
  | { type: "reset" };

export const isSettled = (s: TagTrackState): boolean => s !== "pending";

export function tagReducer(tracks: TagTracks, action: TagAction): TagTracks {
  switch (action.type) {
    case "track":
      return tracks[action.key] ? tracks : { ...tracks, [action.key]: { assetId: action.assetId, startedAt: action.now, state: "pending" } };
    case "result": {
      const t = tracks[action.key];
      if (!t || t.state !== "pending") return tracks;
      const s = action.describeStatus;
      const state: TagTrackState = s === "done" ? "done" : s === "failed" ? "failed" : s === "pending" ? (action.now - t.startedAt >= TAG_POLL_MAX_MS ? "slow" : "pending") : "none";
      return state === "pending" ? tracks : { ...tracks, [action.key]: { ...t, state } };
    }
    case "expire": {
      let changed = false;
      const next: Record<string, TagTrack> = {};
      for (const [k, t] of Object.entries(tracks)) {
        const late = t.state === "pending" && action.now - t.startedAt >= TAG_POLL_MAX_MS;
        if (late) changed = true;
        next[k] = late ? { ...t, state: "slow" } : t;
      }
      return changed ? next : tracks;
    }
    case "untrack": {
      if (!tracks[action.key]) return tracks;
      const { [action.key]: _gone, ...rest } = tracks;
      return rest;
    }
    case "reset":
      return Object.keys(tracks).length ? {} : tracks;
  }
}

/** Keys still waiting on the AI. */
export const pendingKeys = (tracks: TagTracks): string[] => Object.entries(tracks).filter(([, t]) => t.state === "pending").map(([k]) => k);
