"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, RotateCw, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useAssetEvents } from "@/components/assets/event-types";
import { BatchFormFields } from "@/components/assets/upload/batch-form";
import { QueueList, type QueueItem } from "@/components/assets/upload/queue-list";
import { useTaggingPoll } from "@/components/assets/upload/use-tagging-poll";
import { useNameCheck } from "@/components/assets/upload/use-name-check";
import { readPhoto, readVideoPictures, putPicture, type PhotoPictures, type VideoPictures } from "@/lib/assets/browser-media";
import { emptyForm, eventChanges, findEvent, needsNameCheck, startFields, type BatchForm } from "@/lib/assets/batch-form";
import { applyLookup, HASH_FIRST_MAX_BYTES, heldLine, release, resolveHeld, summarise, toStart } from "@/lib/assets/upload-queue";
import { md5OfBlob } from "@/lib/assets/md5";
import { hashAndLookup } from "@/components/assets/upload/duplicate-check";
import { hasStillPictures, isTaggedKind, resolveKind, type LandedFacts } from "@/lib/assets/upload-rules";
import type { AssetKind } from "@/lib/db/enums";
import { abortClip, UploadCancelled, uploadClip } from "@/lib/media/upload-client";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";

interface Props {
  brandId: string;
  /** Called with the asset id as each file lands in the library. */
  onUploaded?: (assetId: string) => void;
}

type TypeChoice = "auto" | "logo" | "graphic" | "finished";
const TYPE_CHOICES: ReadonlyArray<{ value: TypeChoice; label: string; hint: string }> = [
  { value: "auto", label: "Photos and videos", hint: "Photos and videos by their type" },
  { value: "logo", label: "Logo", hint: "Brand logos: filed without AI tagging" },
  { value: "graphic", label: "Graphic", hint: "Designed pieces such as decks or business cards" },
  { value: "finished", label: "Finished video", hint: "An edited video: filed as Finished, without AI tagging" },
];

interface Item extends QueueItem {
  file: File;
  kind: AssetKind;
  /** The batch form's start fields, fixed when Upload is pressed. */
  fields?: ReturnType<typeof startFields>;
  mediaId?: string;
  /** Uploaded as a finished video (the upload type), not raw footage. */
  finished?: boolean;
}

interface Refused {
  name: string;
  size: number;
  message: string;
}

/**
 * Upload into the brand's library on the private R2 bucket. The batch form (event, client, type, date, source, tags) is set
 * once for the whole batch. Files are staged, then "Upload" runs the checks (new event name, no-event nudge), saves any
 * edit of an existing event, and sends them up in parts. Each file is filed and tagged by the AI like an imported file; the
 * grid shows "Tagging…" until that finishes. Files that never become assets are reported once per batch (error email).
 */
export function UploadZone({ brandId, onUploaded }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const events = useAssetEvents(brandId);
  const eventList = events.data ?? [];
  const [dragOver, setDragOver] = useState(false);
  const [typeChoice, setTypeChoice] = useState<TypeChoice>("auto");
  const [form, setForm] = useState<BatchForm>(emptyForm());
  const [items, setItems] = useState<Item[]>([]);
  const [refused, setRefused] = useState<Refused[]>([]);
  const [nudge, setNudge] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const controllers = useRef(new Map<string, AbortController>());
  const started = useRef(new Set<string>());
  const reported = useRef(false);
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  // After a file is added, follow its tagging so the row and the header stop saying "tagging" once it is done.
  const tagPoll = useTaggingPoll(useCallback(() => void queryClient.invalidateQueries({ queryKey: ["assets"] }), [queryClient]));
  const names = useNameCheck({ brandId, form, setForm, events: eventList });

  const patch = useCallback((id: string, change: Partial<Item>) => setItems((all) => all.map((i) => (i.id === id ? { ...i, ...change } : i))), []);

  const add = useCallback(
    (files: FileList | File[]) => {
      const accepted: Item[] = [];
      const bad: Refused[] = [];
      for (const file of Array.from(files)) {
        const resolved = resolveKind(file.name, typeChoice === "auto" || typeChoice === "finished" ? null : typeChoice);
        // A video or audio file ignores a Logo/Graphic choice; only a type the library does not take is refused.
        const final = "error" in resolved ? resolveKind(file.name, null) : resolved;
        if ("error" in final) bad.push({ name: file.name, size: file.size, message: final.error });
        else accepted.push({ id: crypto.randomUUID(), file, name: file.name, size: file.size, kind: final.kind, status: "staged", uploaded: 0, finished: typeChoice === "finished" });
      }
      setRefused(bad);
      if (accepted.length) {
        reported.current = false;
        setItems((all) => [...all, ...accepted]);
      }
    },
    [typeChoice],
  );

  const run = useCallback(
    async (item: Item) => {
      const ctrl = new AbortController();
      controllers.current.set(item.id, ctrl);
      let pics: (PhotoPictures | VideoPictures) | null = null;
      let pictureUrls: { thumbUrl?: string; sheetUrl?: string } | undefined;
      let sideUploads: Promise<unknown> = Promise.resolve();
      // Fingerprint (lib/assets/md5.ts): known already for files checked before upload; for bigger files it is read here, in step with the upload, and sent with complete.
      let md5: string | null = item.md5 ?? null;
      const hashing: Promise<void> = item.md5 ? Promise.resolve() : md5OfBlob(item.file, { signal: ctrl.signal }).then((h) => void (md5 = h), () => undefined);
      // What the browser can tell about the file (and its pictures), read while the bytes go up.
      const facts: Promise<void> =
        item.kind === "video" ? readVideoPictures(item.file).then((v) => void (pics = v)) : hasStillPictures(item.kind) ? readPhoto(item.file, isTaggedKind(item.kind)).then((p) => void (pics = p)) : Promise.resolve();
      try {
        await uploadClip({
          conversationId: `library-${brandId}`,
          base: "/api/assets/uploads",
          file: item.file,
          signal: ctrl.signal,
          resume: null, // a retry opens a fresh upload (the picture links come with the start answer)
          onStarted: (mediaId) => patch(item.id, { mediaId }),
          onProgress: (uploaded) => patch(item.id, { uploaded }),
          startBody: { brandId, kind: item.kind === "image" || item.kind === "video" || item.kind === "audio" ? undefined : item.kind, ...(item.finished ? { finished: true } : {}), ...(item.md5 ? { md5: item.md5 } : {}), ...item.fields },
          onStartResponse: (r) => {
            pictureUrls = r.pictures as typeof pictureUrls;
            sideUploads = facts.then(async () => {
              const p = pics as { thumb: Blob | null; view: Blob | null } | null;
              if (!p || !pictureUrls) return;
              await Promise.all([pictureUrls.thumbUrl && p.thumb ? putPicture(pictureUrls.thumbUrl, p.thumb) : null, pictureUrls.sheetUrl && p.view ? putPicture(pictureUrls.sheetUrl, p.view) : null]);
            });
          },
          beforeComplete: async () => {
            await facts;
            await sideUploads;
            await hashing;
          },
          completeBody: () => {
            const f: LandedFacts = (pics as LandedFacts | null) ?? {};
            return { width: f.width ?? undefined, height: f.height ?? undefined, durationSec: f.durationSec ?? undefined, md5: md5 ?? undefined };
          },
          onComplete: (r) => {
            const { asset, tagging } = r as { asset: { id: string; describeError?: string | null }; tagging?: Item["tagging"] };
            patch(item.id, { status: "done", uploaded: item.size, tagging, tagError: asset.describeError ?? undefined });
            if (tagging === "pending") tagPoll.track(item.id, asset.id);
            onUploaded?.(asset.id);
          },
        });
        void queryClient.invalidateQueries({ queryKey: ["assets"] });
      } catch (err) {
        patch(item.id, { status: "error", error: err instanceof UploadCancelled ? "Cancelled." : (err as Error).message || "The upload failed." });
        const id = itemsRef.current.find((i) => i.id === item.id)?.mediaId;
        if (id) void abortClip(`library-${brandId}`, id, "/api/assets/uploads");
      } finally {
        controllers.current.delete(item.id);
      }
    },
    [brandId, onUploaded, patch, queryClient, tagPoll.track],
  );

  // Start queued files, two at a time.
  useEffect(() => {
    for (const id of toStart(items)) {
      if (started.current.has(id)) continue;
      started.current.add(id);
      patch(id, { status: "uploading", uploaded: 0, error: undefined });
      void run(items.find((i) => i.id === id)!);
    }
  }, [items, patch, run]);

  // The rows as they are now: a tracked file shows what the last poll found.
  const shown = items.map((i) => (tagPoll.tracks[i.id] ? { ...i, tagging: tagPoll.tracks[i.id].state } : i));
  const summary = summarise(shown);

  // After the batch: files that never became assets go to the owner in one email.
  useEffect(() => {
    const failed = items.filter((i) => i.status === "error");
    if (reported.current || !summary.finished || (failed.length === 0 && refused.length === 0)) return;
    reported.current = true;
    const files = [
      ...refused.map((r) => ({ name: r.name, size: r.size, stage: "type" as const, message: r.message })),
      ...failed.map((i) => ({ name: i.name, size: i.size, stage: (i.uploaded >= i.size ? "complete" : "upload") as "complete" | "upload", message: i.error ?? "The upload failed." })),
    ].slice(0, 100);
    void fetch("/api/assets/uploads/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, files }) }).catch(() => undefined);
  }, [items, refused, summary.finished, brandId]);

  /** Upload pressed: name check, no-event nudge, save an existing event's edits, then queue everything staged. */
  const begin = useCallback(
    async (skipNudge = false) => {
      setSaveError(null);
      if (needsNameCheck(form, eventList, names.check) && !(await names.run())) return;
      // Logos and graphics belong to the brand, not to an event: no nudge for them.
      if (!form.eventName.trim() && !skipNudge && typeChoice === "auto") {
        setNudge(true);
        return;
      }
      setNudge(false);
      const existing = findEvent(eventList, form.eventName);
      if (existing) {
        const changes = eventChanges(existing, form);
        if (Object.keys(changes).length > 0) {
          const res = await fetch(`/api/assets/events/${existing.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(changes) }).catch(() => null);
          if (!res?.ok) {
            setSaveError("The event's changes could not be saved. Fix them or clear the fields, then upload again.");
            return;
          }
          void queryClient.invalidateQueries({ queryKey: ["assets"] });
        }
      }
      const fields = startFields(form, Boolean(existing));
      // Small files are fingerprinted and looked up first (a duplicate is flagged before anything is uploaded); big ones go straight up.
      const toCheck = itemsRef.current.filter((i) => i.status === "staged" && i.size <= HASH_FIRST_MAX_BYTES).map((i) => ({ id: i.id, file: i.file }));
      setItems((all) => release(all, { fields }));
      if (toCheck.length > 0) {
        void hashAndLookup(brandId, toCheck).then(({ hashed, lookup }) => setItems((all) => applyLookup(all, hashed, lookup)));
      }
    },
    [brandId, eventList, form, names, queryClient, typeChoice],
  );

  const retry = (id: string) => {
    started.current.delete(id);
    reported.current = false;
    patch(id, { status: "queued", uploaded: 0, error: undefined, mediaId: undefined });
  };
  const staged = items.filter((i) => i.status === "staged").length;
  const busy = items.some((i) => i.status === "uploading" || i.status === "queued" || i.status === "checking");
  const held = heldLine(items);

  return (
    <div className="space-y-3">
      <BatchFormFields
        brandId={brandId}
        form={form}
        onChange={(f) => {
          setForm(f);
          setNudge(false);
          if (f.eventName.trim() !== form.eventName.trim()) names.reset();
        }}
        events={eventList}
        check={names.check}
        onCheckName={() => void names.run()}
        onUseExisting={names.useExisting}
        onKeepDuplicate={names.keepDuplicate}
        onUseSuggestion={names.useSuggestion}
        onKeepMine={names.keepMine}
        disabled={busy}
      />

      <div className="space-y-1.5">
        <Label id="upload-type-label">What are you uploading?</Label>
        <div role="group" aria-labelledby="upload-type-label" className="flex flex-wrap gap-2">
          {TYPE_CHOICES.map((c) => (
            <HoverTip content={c.hint}><Button key={c.value} type="button" size="sm" variant={typeChoice === c.value ? "default" : "outline"} aria-pressed={typeChoice === c.value} onClick={() => setTypeChoice(c.value)}>
              {c.label}
            </Button></HoverTip>
          ))}
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) add(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        className={cn("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-10 text-sm transition-colors", dragOver ? "border-primary bg-accent/40" : "border-muted-foreground/30 hover:border-muted-foreground/60")}
      >
        <UploadCloud className="h-8 w-8 text-muted-foreground" />
        <div className="text-center">
          <p className="font-medium">Drop files here or click to browse</p>
          <p className="text-muted-foreground text-xs">Photos, videos (up to 10 GB), logos and graphics. They are tagged automatically.</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) add(e.target.files);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            inputRef.current?.click();
          }}
        >
          Choose files
        </Button>
      </div>

      {refused.length > 0 && (
        <p role="alert" className="text-sm text-destructive">
          {refused.slice(0, 3).map((r) => r.message).join(" ")}
          {refused.length > 3 ? ` (+${refused.length - 3} more)` : ""}
        </p>
      )}
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}

      {nudge && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          <span>No event picked: these will be harder to find.</span>
          <Button type="button" size="sm" onClick={() => void begin(true)}>
            Upload anyway
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setNudge(false);
              document.getElementById("upload-event")?.focus();
            }}
          >
            Pick an event
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNudge(false)}>
            Dismiss
          </Button>
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-live="polite">
            <span className="font-medium">{staged > 0 ? `${staged} ${staged === 1 ? "file" : "files"} ready` : summary.line}</span>
            <span className="flex gap-2">
              {staged > 0 && (
                <Button type="button" size="sm" onClick={() => void begin()} disabled={names.check.state === "checking"}>
                  Upload {staged} {staged === 1 ? "file" : "files"}
                </Button>
              )}
              {summary.failed > 0 && (
                <Button type="button" size="sm" variant="outline" onClick={() => items.filter((i) => i.status === "error").forEach((i) => retry(i.id))}>
                  <RotateCw className="h-3 w-3" /> Retry failed
                </Button>
              )}
              {(summary.done > 0 || summary.skipped > 0) && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setItems((all) => all.filter((i) => i.status !== "done" && i.status !== "skipped"))}>
                  Clear finished
                </Button>
              )}
            </span>
          </div>
          {held && (
            <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>{held}</span>
              <Button type="button" size="sm" onClick={() => setItems((all) => resolveHeld(all, "skip"))}>
                Skip all
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setItems((all) => resolveHeld(all, "upload"))}>
                Upload all anyway
              </Button>
            </div>
          )}
          <QueueList items={shown} onSkip={(id) => setItems((all) => resolveHeld(all, "skip", [id]))} onUploadAnyway={(id) => setItems((all) => resolveHeld(all, "upload", [id]))} onRetry={retry} onCancel={(id) => controllers.current.get(id)?.abort()} onRemove={(id) => setItems((all) => all.filter((i) => i.id !== id))} />
        </div>
      )}
    </div>
  );
}
