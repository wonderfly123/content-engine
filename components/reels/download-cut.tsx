"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { isPicture } from "./picture-logic";
import { cutIds, downloadUrl } from "./shared";

const WAIT_MS = 500;
/** How often the page checks on a video being made for Download, and for how long at most (a render counts as failed after 30 minutes). */
const CHECK_MS = 4000;
const GIVE_UP_MS = 31 * 60 * 1000;
const PREPARING_TIP = "Putting your opening text, captions and sound into the video. This takes a minute or two, then the download starts by itself.";

/** The reviewer's choices on the page, as Accept sends them (POST /api/reels/download checks and clamps them). */
export interface DownloadSettings {
  voice: boolean;
  hook: string;
  placement: { seconds: number; x: number; y: number } | null;
  style: { size: number; color: string; width?: number } | null;
}

type Answer = { state: "file" } | { state: "ready"; fingerprint: string } | { state: "rendering" } | { state: "failed"; error: string };

/** Starts the browser's download of `href` without leaving the page. */
function save(href: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function ask(cut: ReelCutView, settings: DownloadSettings, start: boolean): Promise<Answer> {
  const res = await fetch("/api/reels/download", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cutIds(cut), ...settings, start }) });
  const body = (await res.json().catch(() => ({}))) as Answer & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "The download could not be made. Try again.");
  return body;
}

/**
 * A video cut's Download button. Without `settings` it is a plain link to the media route's download form. With them
 * (Review and edit, Edit clips) a press first saves what is still only on the page (`settings` does that and returns
 * the choices), then asks the server: the cut's own video when it already is what the player shows, otherwise a video
 * made with those choices, exactly as Accept would make it. While it is being made the button says Preparing; the
 * download starts by itself when it is in, and a failure is said under the button.
 */
export function DownloadCut({ cut, file, disabledReason, settings, className }: { cut: ReelCutView; file: string; disabledReason?: string; settings?: () => Promise<DownloadSettings>; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  // Set on every mount: in development React mounts, unmounts and mounts again, and a ref left false would stop the checks.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const icon = <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />;
  if (disabledReason || busy) {
    return (
      <HoverTip content={disabledReason ?? PREPARING_TIP}>
        <span className="w-fit">
          <Button variant="outline" size="sm" disabled className={cn("w-fit", className)}>{icon}{busy ? "Preparing…" : "Download"}</Button>
        </span>
      </HoverTip>
    );
  }
  if (!settings) {
    return (
      <Button asChild variant="outline" size="sm" className={cn("w-fit", className)}>
        <a href={downloadUrl(cut, file)} download>{icon}Download</a>
      </Button>
    );
  }

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const chosen = await settings();
      let answer = await ask(cut, chosen, true);
      const until = Date.now() + GIVE_UP_MS;
      while (answer.state === "rendering" && alive.current && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
        answer = await ask(cut, chosen, false);
      }
      if (!alive.current) return;
      if (answer.state === "file") save(downloadUrl(cut, file));
      else if (answer.state === "ready") save(`/api/reels/download?${new URLSearchParams({ ...cutIds(cut), fp: answer.fingerprint }).toString()}`);
      else if (answer.state === "failed") setError(`${answer.error} Press Download to try again.`);
      else setError("The download is taking too long. Press Download to try again.");
    } catch (e) {
      if (alive.current) setError(`${(e as Error).message} Press Download to try again.`);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <>
      <Button variant="outline" size="sm" onClick={run} className={cn("w-fit", className)}>{icon}Download</Button>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </>
  );
}

/** A picture piece's Download button: saves every slide in order, one at a time (browsers drop pictures started together). */
export function DownloadPictures({ cut, className }: { cut: ReelCutView; className?: string }) {
  const [busy, setBusy] = useState(false);
  if (!isPicture(cut) || cut.slides.length === 0) return null;
  const run = async () => {
    setBusy(true);
    try {
      for (const file of cut.slides) {
        save(downloadUrl(cut, file));
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" size="sm" disabled={busy} onClick={run} className={cn("w-fit", className)}>
      <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
      {busy ? "Downloading…" : cut.slides.length === 1 ? "Download picture" : `Download pictures (${cut.slides.length})`}
    </Button>
  );
}
