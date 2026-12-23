"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isPictureStory, STORY_ONE_PICTURE } from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useCan } from "@/lib/stores/brand-store";
import { cutIds, send } from "./shared";
import { pictureType, splitPictures } from "./slide-picture-logic";

const MAX_SLIDES = 10;

/** Where a new picture goes: added (at a place, or the end) or in place of a slide. */
export type PictureTarget = { action: "add"; at?: number } | { action: "replace"; file: string };

/** A picture waiting for its framing step: a file from the computer or a library picture. */
export interface FramingItem {
  key: string;
  /** What the browser can show of it (a local copy, or the library's thumbnail); null when nothing. */
  url: string | null;
  name: string;
  target: PictureTarget;
  source: { file: File } | { asset: string };
}

/** A new picture the browser is still sending (before the server knows it): its local copy and where it goes. */
export interface SendingTile {
  key: string;
  url: string | null;
  target: PictureTarget;
}

export interface SlidePictures {
  /** Pictures can be added, replaced and removed (an editor, in Review and edit, nothing being put on the pictures). */
  enabled: boolean;
  /** How many more pictures fit. */
  room: number;
  /** The picture whose framing step is showing, or null. */
  framing: FramingItem | null;
  /** New pictures still being sent from this browser. */
  sending: SendingTile[];
  /** The browser's copy of each new picture the server is making, by its id. */
  previews: Record<string, string>;
  /** Slides removed a moment ago (hidden while the undo is offered). */
  hidden: string[];
  addFiles(files: readonly File[], at?: number): void;
  replaceWithFile(file: string, picture: File): void;
  pickAsset(asset: { id: string; url: string | null; label: string }, target: PictureTarget): void;
  confirm(focus: { x: number; y: number }): void;
  cancel(): void;
  remove(file: string): void;
  /** Sends every removal still waiting on its undo (before Accept). */
  flush(): Promise<void>;
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, json(body));
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out;
}

/**
 * Adding, replacing and removing a carousel's pictures on Review and edit. A file from the computer goes straight to
 * storage with a link from the app, then the app asks the render service to make the clean slide; a library picture
 * goes by its id. Each new picture has a framing step first (drag to choose what stays in the frame). A removal waits a
 * few seconds for its undo. Nothing here is trusted: the server checks everything again.
 */
export function useSlidePictures(cut: ReelCutView): SlidePictures {
  const canEdit = useCan("edit");
  const qc = useQueryClient();
  const enabled = canEdit && (cut.kind === "carousel" || cut.kind === "image") && (cut.stage === "cut_review" || cut.stage === "voiceover") && !cut.rendering;
  const [queue, setQueue] = useState<FramingItem[]>([]);
  const [sending, setSending] = useState<SendingTile[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const removals = useRef(new Map<string, () => Promise<void>>());
  const counter = useRef(0);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ["reels"] }), [qc]);

  const preparing = cut.preparing ?? [];
  const adds = (t: { target: PictureTarget }) => t.target.action === "add";
  // A photo Story is exactly one picture: it can be replaced, never added to.
  const story = isPictureStory(cut);
  const room = story ? 0 : MAX_SLIDES - cut.slides.length - preparing.filter((p) => p.action === "add").length - sending.filter(adds).length - queue.filter(adds).length;

  // A local copy is let go once its picture has landed (or failed): the slide then shows the stored one.
  const seen = useRef(new Set<string>());
  const preparingIds = preparing.map((p) => p.id).join("|");
  useEffect(() => {
    const live = new Set(preparingIds ? preparingIds.split("|") : []);
    for (const id of live) seen.current.add(id);
    setPreviews((now) => {
      const gone = Object.keys(now).filter((id) => seen.current.has(id) && !live.has(id));
      if (!gone.length) return now;
      const next = { ...now };
      for (const id of gone) {
        if (next[id].startsWith("blob:")) URL.revokeObjectURL(next[id]);
        delete next[id];
      }
      return next;
    });
  }, [preparingIds]);

  const nextKey = () => `local-${++counter.current}`;
  const queueItems = (items: FramingItem[]) => setQueue((q) => [...q, ...items]);

  const addFiles = (files: readonly File[], at?: number) => {
    if (story) return void toast.error(STORY_ONE_PICTURE);
    const { send: ok, problems } = splitPictures(files, room);
    for (const p of problems) toast.error(p);
    queueItems(ok.map((f, i) => ({ key: nextKey(), url: URL.createObjectURL(f), name: f.name, target: { action: "add", ...(at === undefined ? {} : { at: at + i }) }, source: { file: f } })));
  };
  const replaceWithFile = (file: string, picture: File) => {
    const { send: ok, problems } = splitPictures([picture], 1);
    for (const p of problems) toast.error(p);
    if (ok[0]) queueItems([{ key: nextKey(), url: URL.createObjectURL(ok[0]), name: ok[0].name, target: { action: "replace", file }, source: { file: ok[0] } }]);
  };
  const pickAsset = (asset: { id: string; url: string | null; label: string }, target: PictureTarget) => {
    if (target.action === "add" && room <= 0) return void toast.error("A carousel has at most 10 pictures.");
    queueItems([{ key: nextKey(), url: asset.url, name: asset.label, target, source: { asset: asset.id } }]);
  };

  const sendOne = async (item: FramingItem, focus: { x: number; y: number }) => {
    setSending((s) => [...s, { key: item.key, url: item.url, target: item.target }]);
    try {
      let source: { upload: string } | { asset: string };
      if ("file" in item.source) {
        const file = item.source.file;
        const link = await post<{ uploadId: string; uploadUrl: string; uploadHeaders: Record<string, string> }>("/api/reels/slide-pictures/upload", { ...cutIds(cut), contentType: pictureType(file), sizeBytes: file.size });
        const put = await fetch(link.uploadUrl, { method: "PUT", headers: link.uploadHeaders, body: file });
        if (!put.ok) throw new Error(`${item.name} could not be uploaded. Try again.`);
        source = { upload: link.uploadId };
      } else source = item.source;
      const body = item.target.action === "add"
        ? { action: "add", ...(item.target.at === undefined ? {} : { at: item.target.at }), source, focus }
        : { action: "replace", file: item.target.file, source, focus };
      const { id } = await post<{ id: string }>("/api/reels/slide-pictures", { ...cutIds(cut), ...body });
      if (item.url) setPreviews((p) => ({ ...p, [id]: item.url! }));
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
      if (item.url?.startsWith("blob:")) URL.revokeObjectURL(item.url);
    } finally {
      setSending((s) => s.filter((t) => t.key !== item.key));
    }
  };

  const confirm = (focus: { x: number; y: number }) => {
    const [item, ...rest] = queue;
    setQueue(rest);
    if (item) void sendOne(item, focus);
  };
  const cancel = () => {
    const [item, ...rest] = queue;
    if (item?.url?.startsWith("blob:")) URL.revokeObjectURL(item.url);
    setQueue(rest);
  };

  const remove = (file: string) => {
    if (cut.slides.filter((f) => !hidden.includes(f)).length <= 1) return void toast.error("A post needs at least one picture.");
    setHidden((h) => [...h, file]);
    let settled = false;
    const commit = async () => {
      if (settled) return;
      settled = true;
      removals.current.delete(file);
      try {
        await send("/api/reels/slide-pictures", json({ ...cutIds(cut), action: "remove", file }));
        await refresh();
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setHidden((h) => h.filter((f) => f !== file));
      }
    };
    const undo = () => {
      settled = true;
      removals.current.delete(file);
      setHidden((h) => h.filter((f) => f !== file));
    };
    removals.current.set(file, commit);
    toast("Picture removed.", { duration: 5000, action: { label: "Undo", onClick: undo }, onAutoClose: () => void commit(), onDismiss: () => void commit() });
  };

  const flush = useCallback(async () => {
    await Promise.all([...removals.current.values()].map((c) => c()));
  }, []);
  // Leaving the screen sends what is still waiting on its undo.
  useEffect(() => () => void flush(), [flush]);

  return { enabled, room, framing: queue[0] ?? null, sending, previews, hidden, addFiles, replaceWithFile, pickAsset, confirm, cancel, remove, flush };
}
