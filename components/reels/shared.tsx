"use client";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** One tile per cut: every cut is one row, named by its `ref`. */
export const keyOf = (cut: ReelCutView) => cut.ref;

/** How a request names the cut: always its row id. */
export const cutIds = (cut: ReelCutView): Record<string, string> => ({ ref: cut.ref });

/**
 * `file` is "preview" or "final"; the server streams the local file when it has it, otherwise redirects to a short link.
 * `v` (the cut's version, ignored by the server) gives each new video its own address, so a player picks it up.
 */
export const mediaUrl = (cut: ReelCutView, file: string) => `/api/reels/media?${new URLSearchParams({ ...cutIds(cut), file, v: String(cut.version) }).toString()}`;

/** A clip's source footage (clip editor): the local file where the cut's local files are, or a library video's web copy (`file` = asset id). */
export const footageUrl = (cut: ReelCutView, file: string) => `/api/reels/media?${new URLSearchParams({ ...cutIds(cut), footage: "1", file }).toString()}`;

/** One frame of a clip's source footage, for the clip timeline (a library video's own thumbnail for cloud clips). */
export const thumbUrl = (cut: ReelCutView, file: string, t: number) => `/api/reels/thumb?${new URLSearchParams({ ...cutIds(cut), file, t: t.toFixed(1) }).toString()}`;

export async function send(url: string, init: RequestInit): Promise<void> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
}

export const patch = (cut: ReelCutView, body: Record<string, unknown>) =>
  send("/api/reels", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cutIds(cut), ...body }) });

/** Video on the left, everything else on the right; stacks on a narrow screen. */
export function Split({ video, children }: { video: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
      {/* The video stays in view while the right side scrolls, so a clip picked further down can still be watched. */}
      <div className="flex min-w-0 flex-col gap-3 md:sticky md:top-0 md:self-start">{video}</div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </div>
  );
}

/** `children` are drawn over the video (the opening text), scaled with the frame via container query units. */
export function Player({ cut, file, videoRef, children }: { cut: ReelCutView; file: string; videoRef?: React.RefObject<HTMLVideoElement | null>; children?: React.ReactNode }) {
  return (
    <div className="relative w-full" style={{ containerType: "inline-size" }}>
      <video
        ref={videoRef}
        src={mediaUrl(cut, file)}
        controls
        playsInline
        preload="metadata"
        className="aspect-[9/16] w-full rounded-md bg-black object-contain"
      />
      {children}
    </div>
  );
}

/** Opening on-screen text: one of the editor's drafts, the reviewer's own words, or none. */
export function HookPicker({ options, value, onChange, save }: {
  options: string[]; value: string; onChange: (hook: string) => void;
  /** Keeps the text without accepting: the button shows while the text differs from the saved one. */
  save?: { dirty: boolean; pending: boolean; onSave: () => void };
}) {
  return (
    <>
      <div className="flex flex-col gap-1" role="radiogroup" aria-label="Opening text">
        {["", ...options].map((o, i) => (
          <button key={o || "none"} type="button" role="radio" aria-checked={value.trim() === o} onClick={() => onChange(o)}
            className={`whitespace-pre-line rounded-md border px-3 py-1.5 text-left text-sm ${value.trim() === o ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted"}`}>
            {o ? <><span className="mr-2 text-muted-foreground">{i}</span>{o}</> : <span className="text-muted-foreground">No opening text</span>}
          </button>
        ))}
      </div>
      {/* A text box, not a one-line field: a line break in the text shows as a new line here (a one-line field drops it). */}
      <Textarea value={value} onChange={(e) => onChange(e.target.value)} maxLength={120} rows={Math.min(4, Math.max(1, value.split("\n").length))} placeholder="Or write your own"
        aria-label="Write your own opening text" className="min-h-9 resize-none py-1.5" />
      {save?.dirty && (
        <Button size="sm" variant="outline" className="w-fit" onClick={save.onSave} disabled={save.pending}>
          {save.pending ? "Saving…" : "Save text"}
        </Button>
      )}
    </>
  );
}
